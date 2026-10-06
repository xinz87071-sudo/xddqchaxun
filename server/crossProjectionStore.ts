import fs from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { deserialize, serialize } from 'node:v8'
import type { CrossProjectionDisplaySnapshot, CrossProjectionSnapshot } from './crossProjectionEngine.ts'
import { crossProjectionVersion, type CrossProjectionVersion } from './crossProjectionVersion.ts'

const FORMAT_VERSION = 1

export interface StoredCrossProjection {
  generationId: string
  version: CrossProjectionVersion
  display: CrossProjectionDisplaySnapshot
}

export interface CrossProjectionPublication {
  version: CrossProjectionVersion
  snapshot: CrossProjectionSnapshot
}

const digest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex')

export function crossProjectionDisplay(snapshot: CrossProjectionDisplaySnapshot): CrossProjectionDisplaySnapshot {
  return {
    rows: snapshot.rows,
    mountains: snapshot.mountains,
    ...(snapshot.mergeRegions ? { mergeRegions: snapshot.mergeRegions } : {}),
    builtAt: snapshot.builtAt,
  }
}

function validMergeRegion(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  const keys = Object.keys(row)
  if (keys.length !== 3 || !keys.every((key) => key === 'size' || key === 'minSid' || key === 'maxSid')) return false
  return ['size', 'minSid', 'maxSid'].every((key) => {
    const field = row[key]
    return field == null || (typeof field === 'number' && Number.isSafeInteger(field))
  })
}

function validDisplay(value: unknown): value is CrossProjectionDisplaySnapshot {
  if (!value || typeof value !== 'object') return false
  const row = value as CrossProjectionDisplaySnapshot
  return typeof row.builtAt === 'string' && Array.isArray(row.rows)
    && row.rows.every((card) => card && Array.isArray(card.alliances))
    && Boolean(row.mountains && Array.isArray(row.mountains.names))
    && (row.mergeRegions == null || (
      Array.isArray(row.mergeRegions) && row.mergeRegions.every(validMergeRegion)
    ))
}

function validSnapshot(value: unknown): value is CrossProjectionSnapshot {
  if (!validDisplay(value)) return false
  const snapshot = value as CrossProjectionSnapshot
  return Array.isArray(snapshot.members) && Array.isArray(snapshot.snapshots)
    && Boolean(snapshot.catalog && Array.isArray(snapshot.catalog.regions)
      && snapshot.catalog.currentBySourceId instanceof Map
      && (snapshot.catalog.currentByUnionId == null || snapshot.catalog.currentByUnionId instanceof Map)
      && snapshot.catalog.state && snapshot.catalog.diagnostics)
}

function parseVersion(text: string): CrossProjectionVersion {
  const parsed = JSON.parse(text) as CrossProjectionVersion
  if (!parsed.parts || Object.values(parsed.parts).some((part) => typeof part !== 'string')) {
    throw new Error('cross_projection_store_invalid')
  }
  const canonical = crossProjectionVersion(parsed.parts)
  if (canonical.key !== parsed.key || canonical.topologyKey !== parsed.topologyKey) {
    throw new Error('cross_projection_store_invalid')
  }
  return canonical
}

/** Only small display data is read at startup; members and history stay lazy. */
export function readStoredCrossProjection(file: string): StoredCrossProjection | null {
  if (!existsSync(file)) return null
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const row = db.prepare(`select g.id, g.format_version, g.version_json, g.display_json, g.display_hash
      from projection_current c join projection_generations g on g.id=c.generation_id
      where c.id=1`).get() as Record<string, unknown> | undefined
    if (!row || row.format_version !== FORMAT_VERSION) return null
    const json = String(row.display_json)
    if (digest(json) !== row.display_hash) throw new Error('cross_projection_store_invalid')
    const display: unknown = JSON.parse(json)
    if (!validDisplay(display)) throw new Error('cross_projection_store_invalid')
    return { generationId: String(row.id), version: parseVersion(String(row.version_json)), display }
  } finally { db.close() }
}

export function readStoredCrossProjectionSnapshot(file: string, generationId: string): CrossProjectionSnapshot | null {
  if (!existsSync(file)) return null
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const row = db.prepare(`select format_version, snapshot_blob, snapshot_hash, display_json, display_hash
      from projection_generations where id=?`).get(generationId) as Record<string, unknown> | undefined
    if (!row || row.format_version !== FORMAT_VERSION) return null
    const bytes = row.snapshot_blob as Uint8Array
    if (!(bytes instanceof Uint8Array) || digest(bytes) !== row.snapshot_hash) throw new Error('cross_projection_store_invalid')
    const snapshot: unknown = deserialize(Buffer.from(bytes))
    const displayJson = String(row.display_json)
    if (!validSnapshot(snapshot) || digest(displayJson) !== row.display_hash
      || JSON.stringify(crossProjectionDisplay(snapshot)) !== displayJson) throw new Error('cross_projection_store_invalid')
    return snapshot
  } finally { db.close() }
}

/** The complete payload and its active pointer commit in the same transaction. */
export async function publishStoredCrossProjection(
  file: string,
  publication: CrossProjectionPublication,
  isCurrent: () => Promise<boolean> = async () => true,
): Promise<string | null> {
  if (!validSnapshot(publication.snapshot)) throw new Error('cross_projection_store_invalid')
  const version = parseVersion(JSON.stringify(publication.version))
  const displayJson = JSON.stringify(crossProjectionDisplay(publication.snapshot))
  const blob = serialize(publication.snapshot)
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(file)
  try {
    db.exec(`pragma busy_timeout=2000; pragma journal_mode=WAL;
      create table if not exists projection_generations (
        id text primary key, format_version integer not null, version_json text not null,
        built_at text not null, display_json text not null, display_hash text not null,
        snapshot_blob blob not null, snapshot_hash text not null);
      create table if not exists projection_current (id integer primary key check(id=1), generation_id text not null);`)
    db.exec('BEGIN IMMEDIATE')
    try {
      const id = randomUUID()
      db.prepare('insert into projection_generations values (?,?,?,?,?,?,?,?)').run(
        id, FORMAT_VERSION, JSON.stringify(version), publication.snapshot.builtAt,
        displayJson, digest(displayJson), blob, digest(blob),
      )
      if (!await isCurrent()) { db.exec('ROLLBACK'); return null }
      db.prepare(`insert into projection_current values (1,?)
        on conflict(id) do update set generation_id=excluded.generation_id`).run(id)
      // Keep a previous success for diagnostics; partial/failed generations are never active.
      db.exec(`delete from projection_generations where id not in (
        select id from projection_generations order by rowid desc limit 2)`)
      db.exec('COMMIT')
      return id
    } catch (error) { db.exec('ROLLBACK'); throw error }
  } finally { db.close() }
}
