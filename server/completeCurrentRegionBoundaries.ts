import type {
  CurrentRegionCatalog, CurrentRegionDefinition, ReferenceUnionIndex,
  RegionMemberEvidenceRow, RegionMergeObservedRegion, RegionRow,
} from '../src/localData/types.ts'
import { annotateExportServerSequence } from './exportServerSequence.ts'

export interface CompleteCurrentRegionBoundariesOptions {
  reference: ReferenceUnionIndex
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>
  sourceRegions: readonly RegionRow[]
  members: readonly RegionMemberEvidenceRow[]
}

interface Boundary {
  bid: number
  eid: number
  prefix: string
  start: number
  end: number
  kind: 'member_span' | 'reference_range'
}
interface Mountain {
  sid: number
  name: string
  bid: number
  eid: number
  start: number
  end: number
}
const tiers = new Set([1, 4, 8, 16, 32])
function integer(value: unknown): number | null {
  if (value == null || (typeof value === 'string' && !/^\d+$/.test(value))) return null
  const n = Number(value)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}
function server(value: unknown): { raw: number; prefix: string; ordinal: number } | null {
  const n = integer(value)
  if (n == null || !/^[1-9]\d{5,6}$/.test(String(n))) return null
  const ordinal = Number(String(n).slice(2))
  return ordinal > 0 ? { raw: n, prefix: String(n).slice(0, 2), ordinal } : null
}
function home(unionId: string): number | null {
  if (!/^\d{10,11}$/.test(unionId)) return null
  return integer(unionId.slice(0, unionId.length >= 11 ? 7 : 6))
}
function bounds(bid: unknown, eid: unknown, size: number, kind: Boundary['kind']): Boundary | null {
  const first = server(bid), last = server(eid)
  return first && last && first.prefix === last.prefix && last.raw >= first.raw
    && last.ordinal - first.ordinal + 1 === size
    ? { bid: first.raw, eid: last.raw, prefix: first.prefix, start: first.ordinal, end: last.ordinal, kind } : null
}
function inside(value: unknown, range: Boundary): boolean {
  const id = server(value)
  return !!id && id.prefix === range.prefix && id.ordinal >= range.start && id.ordinal <= range.end
}
function ownerCounts<T>(rows: readonly CurrentRegionDefinition[], values: (row: CurrentRegionDefinition) => T[]): Map<T, number> {
  const counts = new Map<T, number>()
  for (const row of rows) for (const id of new Set(values(row))) counts.set(id, (counts.get(id) ?? 0) + 1)
  return counts
}
function uniqueRows<T>(rows: readonly T[], id: (row: T) => number | null): Map<number, T | null> {
  const result = new Map<number, T | null>()
  for (const row of rows) {
    const key = id(row)
    if (key != null) result.set(key, result.has(key) ? null : row)
  }
  return result
}
function escapeRegex(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }
function endpoint(text: string, mountain: Mountain): number | null {
  // A mixed-width mountain does not reveal the exact raw-ID transition slot.
  // Unlike direct member IDs, its ordinal label cannot reconstruct that slot.
  if (String(mountain.bid).length !== String(mountain.eid).length) return null
  const match = text.match(new RegExp(`^${escapeRegex(mountain.name)}(\\d+)(?:服)?$`))
  const n = match ? integer(match[1]) : null
  return n != null && n <= mountain.end - mountain.start + 1 ? mountain.start + n - 1 : null
}
function rawServer(mountain: Mountain, ordinal: number): number {
  return Number(String(mountain.bid).slice(0, 2) + String(ordinal).padStart(String(mountain.bid).length - 2, '0'))
}
function sameBoundary(a: Boundary, b: Boundary): boolean {
  return a.prefix === b.prefix && a.start === b.start && a.end === b.end
}
function overlaps(a: Boundary, b: Boundary): boolean {
  return a.prefix === b.prefix && a.start <= b.end && b.start <= a.end
}

/**
 * Complete only missing current-range endpoints in the published projection.
 * Exact reference labels are definitions, not member samples. Member-only
 * recovery requires one current guild's complete, independently proven span.
 * No source rows, persistent inference state, identity or display order change.
 */
export function completeCurrentRegionBoundaries(
  catalog: CurrentRegionCatalog,
  options: CompleteCurrentRegionBoundariesOptions,
): CurrentRegionCatalog {
  const { reference, mountainReference, sourceRegions, members } = options
  if (!catalog.regions.length) return catalog
  const firstMountain = mountainReference.mountains?.find(row => Number(row.sid) === 1)
  // Reuse the canonical index validator, including duplicate/backward/gap rules.
  const probe = { ...catalog.regions[0], size: 1 as const, bid: Number(firstMountain?.bid), eid: Number(firstMountain?.bid) }
  const checked = annotateExportServerSequence({ ...catalog, regions: [probe], currentBySourceId: new Map(), currentByUnionId: new Map() }, mountainReference)
  const origin = checked.regions[0].exportServerSequence
  if (!origin) return catalog
  const mountains = (mountainReference.mountains ?? []).flatMap(row => {
    const sid = integer(row.sid), bid = server(row.bid), eid = server(row.eid)
    return sid && bid && eid && bid.prefix === origin.prefix && eid.prefix === origin.prefix
      ? [{ sid, name: String(row.name ?? ''), bid: bid.raw, eid: eid.raw, start: bid.ordinal, end: eid.ordinal }] : []
  })
  const bySid = new Map(mountains.map(row => [row.sid, row]))
  const refs = uniqueRows(reference.regions ?? [], row => integer(row.id))
  const sources = uniqueRows(sourceRegions, row => integer(row.id))
  const sourceOwners = ownerCounts(catalog.regions, row => row.sourceRegionIds)
  const unionOwners = ownerCounts(catalog.regions, row => row.unionIds ?? [])
  const byUnion = new Map<string, RegionMemberEvidenceRow[]>()
  const bySource = new Map<number, RegionMemberEvidenceRow[]>()
  for (const member of members) {
    const rows = byUnion.get(member.unionId) ?? []
    rows.push(member)
    byUnion.set(member.unionId, rows)
    const sourceRows = bySource.get(member.regionId) ?? []
    sourceRows.push(member)
    bySource.set(member.regionId, sourceRows)
  }
  const observed = Object.values(catalog.state.observedRegions ?? {})
  const indexed = (row: CurrentRegionDefinition, range: Boundary): boolean => {
    const clone = { ...row, bid: range.bid, eid: range.eid }
    return !!annotateExportServerSequence({ ...catalog, regions: [clone], currentBySourceId: new Map(), currentByUnionId: new Map() }, mountainReference).regions[0].exportServerSequence
  }
  const compatible = (row: CurrentRegionDefinition, range: Boundary): boolean => (
    range.prefix === origin.prefix
    && row.unionIds?.every(id => inside(home(id), range)) !== false
    && (row.unionIds ?? []).every(id => (byUnion.get(id) ?? []).every(member => inside(member.serverId, range)))
    && row.sourceRegionIds.every(id => (bySource.get(id) ?? []).every(member => inside(member.serverId, range)))
    && indexed(row, range)
  )
  function fromReference(row: CurrentRegionDefinition): Boundary | null {
    const pieces: Boundary[] = []
    for (const id of row.sourceRegionIds) {
      const ref = refs.get(id), source = sources.get(id)
      const size = ref ? integer(ref.size) : null
      if (!ref || !source || size == null || !tiers.has(size)
        || (ref.bandLabel != null && ref.bandLabel !== (size === 1 ? '不合区' : `${size}合区`))
        || (source.size != null && Number(source.size) !== size)
        || (source.band_label != null && source.band_label !== (size === 1 ? '不合区' : `${size}合区`))) return null
      const first = bySid.get(Number(ref.min_sid)), last = bySid.get(Number(ref.max_sid))
      if (!first || !last || first.sid > last.sid || !first.name || !last.name
        || (source.min_sid != null && Number(source.min_sid) !== first.sid)
        || (source.max_sid != null && Number(source.max_sid) !== last.sid)) return null
      const parts = String(ref.label ?? '').split('-').map(part => part.trim())
      if (parts.length < 2 || parts.some(part => !part)) return null
      const start = endpoint(parts[0], first), end = endpoint(parts.at(-1)!, last)
      if (start == null || end == null || end - start + 1 !== size) return null
      if (parts.length > 2 && (parts.length !== last.sid - first.sid + 1
        || parts.slice(1, -1).some((part, offset) => part !== bySid.get(first.sid + offset + 1)?.name))) return null
      const range = bounds(rawServer(first, start), rawServer(last, end), size, 'reference_range')
      if (!range) return null
      pieces.push(range)
    }
    pieces.sort((a, b) => a.start - b.start)
    if (!pieces.length || pieces.some((part, i) => i > 0 && (part.prefix !== pieces[0].prefix || part.start !== pieces[i - 1].end + 1))) return null
    return bounds(pieces[0].bid, pieces.at(-1)!.eid, row.size, 'reference_range')
  }
  function fromObservation(row: CurrentRegionDefinition, observation: RegionMergeObservedRegion): Boundary | null {
    if (observation.boundaryEvidence !== 'member_span' || observation.size !== row.size
      || !row.unionIds?.length || !row.sourceRegionIds.every(id => observation.sourceRegionIds.includes(id))
      || !row.unionIds.every(id => observation.unionIds.includes(id))
      || observation.unionIds.some(id => (unionOwners.get(id) ?? 0) > 0 && !row.unionIds!.includes(id))) return null
    const range = bounds(observation.bid, observation.eid, row.size, 'member_span')
    if (!range || !compatible(row, range)) return null
    const completeGuild = row.unionIds.some(id => {
      const rows = (byUnion.get(id) ?? []).filter(member => row.sourceRegionIds.includes(member.regionId))
      const ids = new Set(rows.map(member => server(member.serverId)?.ordinal))
      return rows.length > 0 && rows.every(member => inside(member.serverId, range)) && ids.size === row.size
    })
    return completeGuild ? range : null
  }
  const proposals = new Map<CurrentRegionDefinition, Boundary>()
  for (const row of catalog.regions) {
    if (row.bid != null || row.eid != null || !tiers.has(row.size) || row.size === 1
      || !row.sourceRegionIds.length || new Set(row.sourceRegionIds).size !== row.sourceRegionIds.length
      || row.sourceRegionIds.some(id => !integer(id) || sourceOwners.get(id) !== 1)
      || (row.unionIds ?? []).some(id => unionOwners.get(id) !== 1)) continue
    const exact = observed.flatMap(observation => {
      const range = fromObservation(row, observation)
      return range ? [range] : []
    })
    const explicit = fromReference(row)
    if (explicit && compatible(row, explicit)) exact.push(explicit)
    if (!exact.length || exact.some(range => !sameBoundary(range, exact[0]))) continue
    proposals.set(row, exact.find(range => range.kind === 'member_span') ?? exact[0])
  }
  // Never hide overlapping current definitions, one-sided endpoints, or two
  // individually valid proposals which claim the same physical servers.
  const rejected = new Set<CurrentRegionDefinition>()
  for (const [row, range] of proposals) {
    const conflict = catalog.regions.some(peer => {
      if (peer === row) return false
      const proposal = proposals.get(peer)
      if (proposal) return overlaps(range, proposal)
      const bid = server(peer.bid), eid = server(peer.eid)
      if (!bid && !eid) return false
      const prefix = bid?.prefix ?? eid!.prefix
      if (prefix !== range.prefix || (bid && eid && bid.prefix !== eid.prefix)) return false
      const start = bid?.ordinal ?? eid!.ordinal - Math.max(1, peer.size) + 1
      const end = eid?.ordinal ?? bid!.ordinal + Math.max(1, peer.size) - 1
      return Math.min(start, end) <= range.end && Math.max(start, end) >= range.start
    })
    if (conflict) rejected.add(row)
  }
  for (const row of rejected) proposals.delete(row)
  if (!proposals.size) return catalog
  const clones = new Map<CurrentRegionDefinition, CurrentRegionDefinition>()
  const clone = (row: CurrentRegionDefinition): CurrentRegionDefinition => {
    let value = clones.get(row)
    if (value) return value
    const completion = proposals.get(row)
    value = { ...row, sourceRegionIds: [...row.sourceRegionIds], ...(row.unionIds ? { unionIds: [...row.unionIds] } : {}),
      ...(completion ? { bid: completion.bid, eid: completion.eid, exportBoundarySource: completion.kind } : {}) }
    // Re-derive both coordinate annotations after completion; do not retain a
    // numbered fallback derived from the old null-bound source projection.
    if (completion) { delete value.exportNumbering; delete value.exportServerSequence }
    clones.set(row, value)
    return value
  }
  return { ...catalog, regions: catalog.regions.map(clone),
    currentBySourceId: new Map([...catalog.currentBySourceId].map(([id, row]) => [id, clone(row)])),
    ...(catalog.currentByUnionId ? { currentByUnionId: new Map([...catalog.currentByUnionId].map(([id, row]) => [id, clone(row)])) } : {}),
  }
}
