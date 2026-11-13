import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { CurrentRegionDefinition } from '../src/localData/types.ts'
import { selectSupremeScope, type SupremeScope } from './supremeLinesService.ts'

const STATE_VERSION = 1
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000
const MAX_STATE_BYTES = 8 * 1024 * 1024
const MAX_GEOMETRIES = 100_000
const VALID_SIZES = new Set([1, 4, 8, 16, 32])
const fileLocks = new Map<string, Promise<void>>()

export type SupremeTierRegion = SupremeScope & { sequenceKey: string }

export interface SupremeTierSnapshot {
  regions: SupremeTierRegion[]
  expandedKeys: ReadonlySet<string>
}

interface Geometry {
  sequenceKey: string
  bid: number
  eid: number
  mergeSize: number
}

interface PersistedState {
  version: typeof STATE_VERSION
  baseline: Geometry[]
  seenGeometryKeys: string[]
  expansionMonths: Record<string, string>
}

/** Stable identity for a physical scope; display names, ids, and source ids are excluded. */
export function supremeTierKey(region: Pick<SupremeTierRegion, 'sequenceKey' | 'bid' | 'eid' | 'mergeSize'>): string {
  return JSON.stringify([region.sequenceKey, region.bid, region.eid, region.mergeSize])
}

function monthInShanghai(now: Date): string {
  return new Date(now.getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 7)
}

function validGeometry(value: unknown): value is Geometry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  return typeof row.sequenceKey === 'string' && row.sequenceKey.length > 0
    && Number.isSafeInteger(row.bid) && Number(row.bid) > 0
    && Number.isSafeInteger(row.eid) && Number(row.eid) >= Number(row.bid)
    && Number.isSafeInteger(row.mergeSize) && VALID_SIZES.has(Number(row.mergeSize))
    && Number(row.eid) - Number(row.bid) + 1 === Number(row.mergeSize)
}

function geometryFromKey(key: string): Geometry | null {
  try {
    const value: unknown = JSON.parse(key)
    if (!Array.isArray(value) || value.length !== 4) return null
    const [sequenceKey, bid, eid, mergeSize] = value
    const geometry = { sequenceKey, bid, eid, mergeSize }
    return validGeometry(geometry) && supremeTierKey(geometry) === key ? geometry : null
  } catch {
    return null
  }
}

function compareGeometry(left: Geometry, right: Geometry): number {
  return supremeTierKey(left).localeCompare(supremeTierKey(right))
}

function parsePersistedState(value: unknown): PersistedState {
  const fail = (): never => { throw new Error('Malformed supreme tier state') }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail()
  const row = value as Record<string, unknown>
  if (row.version !== STATE_VERSION || !Array.isArray(row.baseline) || !row.baseline.length
    || row.baseline.length > MAX_GEOMETRIES || !Array.isArray(row.seenGeometryKeys)
    || !row.seenGeometryKeys.length || row.seenGeometryKeys.length > MAX_GEOMETRIES
    || !row.expansionMonths || typeof row.expansionMonths !== 'object' || Array.isArray(row.expansionMonths)) return fail()

  const baseline: Geometry[] = []
  const baselineKeys = new Set<string>()
  for (const item of row.baseline) {
    if (!validGeometry(item)) return fail()
    const geometry: Geometry = { sequenceKey: item.sequenceKey, bid: item.bid, eid: item.eid, mergeSize: item.mergeSize }
    const key = supremeTierKey(geometry)
    if (baselineKeys.has(key)) return fail()
    baselineKeys.add(key)
    baseline.push(geometry)
  }

  const seenGeometryKeys = new Set<string>()
  for (const key of row.seenGeometryKeys) {
    if (typeof key !== 'string' || !geometryFromKey(key) || seenGeometryKeys.has(key)) return fail()
    seenGeometryKeys.add(key)
  }
  if ([...baselineKeys].some(key => !seenGeometryKeys.has(key))) return fail()

  const expansionMonths: Record<string, string> = Object.create(null) as Record<string, string>
  for (const [key, month] of Object.entries(row.expansionMonths as Record<string, unknown>)) {
    if (!seenGeometryKeys.has(key) || typeof month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return fail()
    expansionMonths[key] = month
  }
  baseline.sort(compareGeometry)
  return { version: STATE_VERSION, baseline, seenGeometryKeys: [...seenGeometryKeys].sort(), expansionMonths }
}

async function readState(file: string): Promise<PersistedState | null> {
  let bytes: Buffer
  try {
    bytes = await fs.readFile(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  if (bytes.byteLength > MAX_STATE_BYTES) throw new Error('Supreme tier state is too large')
  let value: unknown
  try {
    value = JSON.parse(bytes.toString('utf8'))
  } catch {
    throw new Error('Malformed supreme tier state JSON')
  }
  return parsePersistedState(value)
}

async function writeStateAtomic(file: string, value: PersistedState): Promise<void> {
  const directory = path.dirname(file)
  await fs.mkdir(directory, { recursive: true })
  const temporary = path.join(directory, `${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`)
  try {
    await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(temporary, file)
        break
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code || ''
        if (attempt >= 5 || !['EACCES', 'EPERM', 'EBUSY'].includes(code)) throw error
        await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)))
      }
    }
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
  }
}

async function withFileLock<T>(file: string, operation: () => Promise<T>): Promise<T> {
  const previous = fileLocks.get(file) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const current = previous.catch(() => undefined).then(() => gate)
  fileLocks.set(file, current)
  await previous.catch(() => undefined)
  try {
    return await operation()
  } finally {
    release()
    if (fileLocks.get(file) === current) fileLocks.delete(file)
  }
}

function selectRegions(regions: readonly CurrentRegionDefinition[]): SupremeTierRegion[] {
  const selected: SupremeTierRegion[] = []
  for (const region of regions) {
    try {
      // This selector is the authoritative physical-boundary gate for this state tracker.
      const scope = selectSupremeScope(region)
      if (!scope || typeof region.sequenceKey !== 'string' || !region.sequenceKey) continue
      selected.push({ ...scope, sequenceKey: region.sequenceKey })
    } catch {
      // A malformed or non-physical definition is not allowed to alter the durable baseline.
    }
  }
  return selected
}

function geometryOf(region: SupremeTierRegion): Geometry {
  return { sequenceKey: region.sequenceKey, bid: region.bid, eid: region.eid, mergeSize: region.mergeSize }
}

function normalizedGeometry(regions: readonly SupremeTierRegion[]): Geometry[] {
  const unique = new Map<string, Geometry>()
  for (const region of regions) {
    const geometry = geometryOf(region)
    unique.set(supremeTierKey(geometry), geometry)
  }
  return [...unique.values()].sort(compareGeometry)
}

function strictContains(outer: Geometry, inner: Geometry): boolean {
  return outer.sequenceKey === inner.sequenceKey && outer.bid <= inner.bid && outer.eid >= inner.eid
    && (outer.bid < inner.bid || outer.eid > inner.eid) && outer.mergeSize > inner.mergeSize
}

function overlaps(left: Geometry, right: Geometry): boolean {
  return left.sequenceKey === right.sequenceKey && left.bid <= right.eid && right.bid <= left.eid
}

function detectExpansions(
  current: readonly Geometry[],
  previous: readonly Geometry[],
  seenGeometryKeys: ReadonlySet<string>,
  ambiguousCurrentKeys: ReadonlySet<string>,
): Set<string> {
  const result = new Set<string>()
  for (const candidate of current) {
    const key = supremeTierKey(candidate)
    // A previously-seen geometry is not a newly observed widening, even if it returned after an intervening layout.
    if (seenGeometryKeys.has(key) || ambiguousCurrentKeys.has(key)) continue
    const oldSameSequence = previous.filter(item => item.sequenceKey === candidate.sequenceKey)
    if (!oldSameSequence.some(item => strictContains(candidate, item))) continue
    // Widening evidence is ambiguous if the old or current topology has a crossing/overlapping scope.
    const hasCrossingPrevious = oldSameSequence.some(item => overlaps(candidate, item) && !strictContains(candidate, item))
    if (hasCrossingPrevious) continue
    const currentSameSequence = current.filter(item => item.sequenceKey === candidate.sequenceKey && supremeTierKey(item) !== key)
    if (currentSameSequence.some(item => overlaps(candidate, item))) continue
    result.add(key)
  }
  return result
}

function snapshotFor(regions: SupremeTierRegion[], expansionMonths: Readonly<Record<string, string>>, month: string): SupremeTierSnapshot {
  const currentKeys = new Set(regions.map(supremeTierKey))
  const expandedKeys = new Set<string>()
  for (const key of currentKeys) if (expansionMonths[key] === month) expandedKeys.add(key)
  return { regions, expandedKeys }
}

export function createSupremeTierTracker(options: { file: string }) {
  const file = path.resolve(options.file)

  return {
    async update(regions: readonly CurrentRegionDefinition[], now: Date): Promise<SupremeTierSnapshot> {
      if (!Array.isArray(regions)) throw new TypeError('Supreme tier regions must be an array')
      if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new TypeError('Supreme tier update requires a valid date')
      const month = monthInShanghai(now)
      return withFileLock(file, async () => {
        const selected = selectRegions(regions)
        const current = normalizedGeometry(selected)
        const existing = await readState(file)
        if (!current.length) return snapshotFor(selected, {}, month)

        if (!existing) {
          const initial: PersistedState = {
            version: STATE_VERSION,
            baseline: current,
            seenGeometryKeys: current.map(supremeTierKey).sort(),
            expansionMonths: Object.create(null) as Record<string, string>,
          }
          await writeStateAtomic(file, initial)
          return snapshotFor(selected, initial.expansionMonths, month)
        }

        const currentKeys = current.map(supremeTierKey)
        const baselineKeys = existing.baseline.map(supremeTierKey)
        const geometryChanged = currentKeys.length !== baselineKeys.length
          || currentKeys.some((key, index) => key !== baselineKeys[index])
        if (!geometryChanged) return snapshotFor(selected, existing.expansionMonths, month)

        const seen = new Set(existing.seenGeometryKeys)
        const currentCounts = new Map<string, number>()
        for (const region of selected) {
          const key = supremeTierKey(region)
          currentCounts.set(key, (currentCounts.get(key) ?? 0) + 1)
        }
        const ambiguousCurrentKeys = new Set([...currentCounts]
          .filter(([, count]) => count > 1)
          .map(([key]) => key))
        const newlyExpanded = detectExpansions(current, existing.baseline, seen, ambiguousCurrentKeys)
        const currentKeySet = new Set(currentKeys)
        const expansionMonths: Record<string, string> = Object.create(null) as Record<string, string>
        for (const [key, expandedMonth] of Object.entries(existing.expansionMonths)) {
          if (currentKeySet.has(key)) expansionMonths[key] = expandedMonth
        }
        for (const key of newlyExpanded) expansionMonths[key] = month

        const next: PersistedState = {
          version: STATE_VERSION,
          baseline: current,
          seenGeometryKeys: [...new Set([...existing.seenGeometryKeys, ...currentKeys])].sort(),
          expansionMonths,
        }
        await writeStateAtomic(file, next)
        return snapshotFor(selected, next.expansionMonths, month)
      })
    },
  }
}

/** Ordered compatible physical peers, with all overlap/duplicate ambiguities excluded. */
export function precedingSupremePeers(snapshot: SupremeTierSnapshot, target: SupremeTierRegion): SupremeTierRegion[] {
  const targetKey = supremeTierKey(target)
  const targetMatches = snapshot.regions.filter(region => supremeTierKey(region) === targetKey)
  if (targetMatches.length !== 1) return []

  const targetGeometry = geometryOf(targetMatches[0])
  const sameSequence = snapshot.regions.filter(region => region.sequenceKey === target.sequenceKey)
  const allGeometry = sameSequence.map(geometryOf)
  if (allGeometry.some(item => supremeTierKey(item) !== targetKey && overlaps(targetGeometry, item))) return []

  return sameSequence
    .filter(region => region.mergeSize === target.mergeSize && region.eid < target.bid
      && !snapshot.expandedKeys.has(supremeTierKey(region)))
    .filter(region => {
      const candidateKey = supremeTierKey(region)
      const candidateGeometry = geometryOf(region)
      const identical = sameSequence.filter(item => supremeTierKey(item) === candidateKey)
      if (identical.length !== 1) return false
      return !allGeometry.some(item => supremeTierKey(item) !== candidateKey && overlaps(candidateGeometry, item))
    })
    .sort((left, right) => right.eid - left.eid || supremeTierKey(left).localeCompare(supremeTierKey(right)))
}
