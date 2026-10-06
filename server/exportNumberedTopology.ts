import type {
  CurrentRegionCatalog,
  CurrentRegionDefinition,
  MergeTier,
  ReferenceUnionIndex,
  ReferenceUnionRegion,
  RegionRow,
} from '../src/localData/types.ts'

/**
 * The numbered export marker is deliberately derived from the checked-in
 * reference sequence, not from the current catalog's (possibly synthetic)
 * ids or from game-server bounds.
 */
const MERGE_TIERS: readonly MergeTier[] = [1, 4, 8, 16, 32]

interface MountainOrder {
  min: number | null
  max: number | null
}

interface ReferenceSegment {
  key: string
  start: number
  unit: MergeTier
  entries: ReferenceEntry[]
}

interface ReferenceEntry {
  id: number
  unit: MergeTier
  segment: ReferenceSegment
  position: number
  mountain: MountainOrder
}

interface PhysicalBounds {
  bid: number
  eid: number
}

type BoundsStatus =
  | { kind: 'none' }
  | { kind: 'invalid' }
  | { kind: 'valid'; bounds: PhysicalBounds }

function integer(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function positiveInteger(value: unknown): number | null {
  const parsed = integer(value)
  return parsed != null && parsed > 0 ? parsed : null
}

function mergeTier(value: unknown): MergeTier | null {
  const parsed = integer(value)
  return parsed != null && MERGE_TIERS.includes(parsed as MergeTier)
    ? parsed as MergeTier
    : null
}

function bandTier(value: unknown): MergeTier | null {
  const label = value == null ? '' : String(value).trim()
  if (label === '不合区') return 1
  const match = label.match(/^(4|8|16|32)合区$/)
  return match ? Number(match[1]) as MergeTier : null
}

/**
 * Prefer an explicit size, but accept the canonical band label when the
 * source/reference artifact only carries that declaration.  A conflicting
 * explicit size and label is not a trustworthy declaration.
 */
function declaredTier(size: unknown, bandLabel: unknown): MergeTier | null {
  const hasSize = size !== undefined && size !== null
  const hasLabel = bandLabel !== undefined && bandLabel !== null
    && String(bandLabel).trim() !== ''
  const fromSize = hasSize ? mergeTier(size) : null
  const fromLabel = hasLabel ? bandTier(bandLabel) : null
  if (hasSize && fromSize == null) return null
  if (hasLabel && fromLabel == null) return null
  if (fromSize != null && fromLabel != null && fromSize !== fromLabel) return null
  return fromSize ?? fromLabel
}

function referenceTier(region: ReferenceUnionRegion): MergeTier | null {
  return declaredTier(region.size, region.bandLabel)
}

function sourceTier(region: RegionRow): MergeTier | null {
  return declaredTier(region.size, region.band_label)
}

function mountainOrder(region: ReferenceUnionRegion): MountainOrder | null {
  const hasMin = region.min_sid !== undefined && region.min_sid !== null
  const hasMax = region.max_sid !== undefined && region.max_sid !== null
  // Reference fixtures from older captures do not always include mountain
  // bounds.  Missing both is therefore neutral; a partial declaration is not.
  if (!hasMin && !hasMax) return { min: null, max: null }
  if (!hasMin || !hasMax) return null
  const min = positiveInteger(region.min_sid)
  const max = positiveInteger(region.max_sid)
  if (min == null || max == null || min > max) return null
  return { min, max }
}

function mountainOrderRecedes(previous: MountainOrder | null, current: MountainOrder): boolean {
  if (!previous) return false
  if (previous.min != null && current.min != null && current.min < previous.min) return true
  if (previous.max != null && current.max != null && current.max < previous.max) return true
  return false
}

function validPhysicalBounds(value: unknown, other: unknown, expectedSize: MergeTier): PhysicalBounds | null {
  const bid = integer(value)
  const eid = integer(other)
  if (
    bid == null || eid == null || bid < 100_000 || eid < bid || eid > 9_999_999
    || String(bid).length !== String(eid).length || eid - bid + 1 !== expectedSize
  ) return null
  return { bid, eid }
}

function sourceBounds(region: RegionRow, expectedSize: MergeTier): BoundsStatus {
  const hasBid = region.bid !== undefined && region.bid !== null
  const hasEid = region.eid !== undefined && region.eid !== null
  if (!hasBid && !hasEid) return { kind: 'none' }
  if (!hasBid || !hasEid) return { kind: 'invalid' }
  const bounds = validPhysicalBounds(region.bid, region.eid, expectedSize)
  return bounds == null ? { kind: 'invalid' } : { kind: 'valid', bounds }
}

function currentBounds(region: CurrentRegionDefinition): BoundsStatus {
  const hasBid = region.bid !== undefined && region.bid !== null
  const hasEid = region.eid !== undefined && region.eid !== null
  if (!hasBid && !hasEid) return { kind: 'none' }
  if (!hasBid || !hasEid) return { kind: 'invalid' }
  const size = mergeTier(region.size)
  if (size == null) return { kind: 'invalid' }
  const bounds = validPhysicalBounds(region.bid, region.eid, size)
  return bounds == null ? { kind: 'invalid' } : { kind: 'valid', bounds }
}

function completePhysicalUnion(statuses: readonly BoundsStatus[]): PhysicalBounds | null {
  if (statuses.length === 0 || statuses.some((status) => status.kind !== 'valid')) return null
  const bounds = statuses
    .map((status) => (status.kind === 'valid' ? status.bounds : null))
    .filter((value): value is PhysicalBounds => value != null)
    .sort((left, right) => left.bid - right.bid)
  for (let index = 1; index < bounds.length; index += 1) {
    if (bounds[index].bid !== bounds[index - 1].eid + 1) return null
  }
  return { bid: bounds[0].bid, eid: bounds.at(-1)!.eid }
}

function sameBounds(left: PhysicalBounds, right: PhysicalBounds): boolean {
  return left.bid === right.bid && left.eid === right.eid
}

function referenceEntries(reference: ReferenceUnionIndex): Map<number, ReferenceEntry> {
  const rows = reference.regions ?? []
  const occurrenceCounts = new Map<number, number>()
  const parsed = rows.map((row) => {
    const id = positiveInteger(row.id)
    if (id != null) occurrenceCounts.set(id, (occurrenceCounts.get(id) ?? 0) + 1)
    return {
      row,
      id,
      unit: referenceTier(row),
      mountain: mountainOrder(row),
    }
  })

  const entries = new Map<number, ReferenceEntry>()
  let segment: ReferenceSegment | null = null
  let previous: ReferenceEntry | null = null
  let previousMountain: MountainOrder | null = null

  for (const item of parsed) {
    if (
      item.id == null
      || item.unit == null
      || item.mountain == null
      || occurrenceCounts.get(item.id) !== 1
    ) {
      segment = null
      previous = null
      previousMountain = null
      continue
    }

    const id = item.id
    const unit = item.unit
    const mountain = item.mountain

    const breaks = previous != null && (
      unit !== previous.unit
      || id <= previous.id
      || mountainOrderRecedes(previousMountain, mountain)
    )
    if (segment == null || breaks) {
      segment = {
        key: `reference-cross:${id}:${unit}`,
        start: id,
        unit,
        entries: [],
      }
    }

    const entry: ReferenceEntry = {
      id,
      unit,
      segment,
      position: segment.entries.length,
      mountain,
    }
    segment.entries.push(entry)
    entries.set(entry.id, entry)
    previous = entry
    if (mountain.min != null || mountain.max != null) previousMountain = mountain
  }
  return entries
}

function sourceRowsById(sourceRegions: readonly RegionRow[]): Map<number, RegionRow | null> {
  const rows = new Map<number, RegionRow | null>()
  for (const row of sourceRegions) {
    const id = positiveInteger(row.id)
    if (id == null) continue
    if (rows.has(id)) rows.set(id, null)
    else rows.set(id, row)
  }
  return rows
}

function isGeneratedCurrentId(region: CurrentRegionDefinition): boolean {
  const id = positiveInteger(region.id)
  const bid = positiveInteger(region.bid)
  const size = mergeTier(region.size)
  if (id == null || bid == null || size == null) return false
  const generated = bid * 100 + size
  return Number.isSafeInteger(generated) && id === generated
}

function sourceIdsAreUniqueAndOwned(
  regions: readonly CurrentRegionDefinition[],
): Map<number, number> {
  const owners = new Map<number, number>()
  for (const region of regions) {
    for (const id of region.sourceRegionIds) {
      const parsed = positiveInteger(id)
      if (parsed != null) owners.set(parsed, (owners.get(parsed) ?? 0) + 1)
    }
  }
  return owners
}

function numberingForRegion(
  region: CurrentRegionDefinition,
  entries: ReadonlyMap<number, ReferenceEntry>,
  sourceRows: ReadonlyMap<number, RegionRow | null>,
  owners: ReadonlyMap<number, number>,
): CurrentRegionDefinition['exportNumbering'] {
  if (isGeneratedCurrentId(region)) return undefined
  const currentId = positiveInteger(region.id)
  const sourceIds = region.sourceRegionIds.map((id) => positiveInteger(id))
  if (
    currentId == null
    || sourceIds.length === 0
    || sourceIds.some((id): id is null => id == null)
    || new Set(sourceIds).size !== sourceIds.length
    || sourceIds[0] !== currentId
    || sourceIds.some((id) => (owners.get(id!) ?? 0) !== 1)
  ) return undefined

  const references = sourceIds.map((id) => entries.get(id!))
  if (references.some((entry): entry is undefined => entry == null)) return undefined
  const first = references[0]!
  for (let index = 1; index < references.length; index += 1) {
    const previous = references[index - 1]!
    const current = references[index]!
    if (
      current.segment !== first.segment
      || current.unit !== first.unit
      || current.position !== previous.position + 1
      || current.id !== previous.id + 1
    ) return undefined
  }

  const physicalRows = sourceIds.map((id) => sourceRows.get(id!))
  if (physicalRows.some((row): row is null | undefined => row == null)) return undefined
  const declaredSizes = physicalRows.map((row) => sourceTier(row!))
  if (declaredSizes.some((size) => size == null || size !== first.unit)) return undefined
  const currentSize = mergeTier(region.size)
  if (currentSize == null || currentSize !== sourceIds.length * first.unit) return undefined

  const bounds = currentBounds(region)
  if (bounds.kind === 'invalid') return undefined
  if (bounds.kind === 'valid') {
    const physical = completePhysicalUnion(physicalRows.map((row) => sourceBounds(row!, first.unit)))
    if (physical == null || !sameBounds(bounds.bounds, physical)) return undefined
  }

  return {
    sequenceKey: first.segment.key,
    start: sourceIds[0]!,
    end: sourceIds.at(-1)!,
    unitSize: first.unit,
  }
}

function cloneDefinition(region: CurrentRegionDefinition): CurrentRegionDefinition {
  const clone: CurrentRegionDefinition = {
    ...region,
    sourceRegionIds: [...region.sourceRegionIds],
    ...(region.unionIds ? { unionIds: [...region.unionIds] } : {}),
  }
  // Existing markers are intentionally never trusted.  The helper computes a
  // fresh one below and leaves no stale metadata on rejected definitions.
  delete clone.exportNumbering
  return clone
}

function synchroniseSourceMap(
  sourceMap: ReadonlyMap<number, CurrentRegionDefinition>,
  originals: ReadonlyMap<CurrentRegionDefinition, CurrentRegionDefinition>,
  byId: ReadonlyMap<number, CurrentRegionDefinition | null>,
): Map<number, CurrentRegionDefinition> {
  const result = new Map<number, CurrentRegionDefinition>()
  for (const [key, value] of sourceMap) {
    const clone = originals.get(value) ?? byId.get(value.id) ?? value
    result.set(key, clone ?? value)
  }
  return result
}

function synchroniseUnionMap(
  unionMap: ReadonlyMap<string, CurrentRegionDefinition>,
  originals: ReadonlyMap<CurrentRegionDefinition, CurrentRegionDefinition>,
  byId: ReadonlyMap<number, CurrentRegionDefinition | null>,
): Map<string, CurrentRegionDefinition> {
  const result = new Map<string, CurrentRegionDefinition>()
  for (const [key, value] of unionMap) {
    const clone = originals.get(value) ?? byId.get(value.id) ?? value
    result.set(key, clone ?? value)
  }
  return result
}

/**
 * Attach trusted reference-number metadata to a current catalog.
 *
 * This is a pure projection: state, diagnostics, and all existing facts are
 * retained, while region objects and map values are replaced by clones.  No
 * server bounds or generated current ids are created by this helper.
 */
export function annotateNumberedExportTopology(
  catalog: CurrentRegionCatalog,
  reference: ReferenceUnionIndex,
  sourceRegions: readonly RegionRow[],
): CurrentRegionCatalog {
  const entries = referenceEntries(reference)
  const sourceRows = sourceRowsById(sourceRegions)
  const owners = sourceIdsAreUniqueAndOwned(catalog.regions)
  const originals = new Map<CurrentRegionDefinition, CurrentRegionDefinition>()
  const regions = catalog.regions.map((region) => {
    const clone = cloneDefinition(region)
    originals.set(region, clone)
    const marker = numberingForRegion(region, entries, sourceRows, owners)
    if (marker) clone.exportNumbering = marker
    return clone
  })

  const byId = new Map<number, CurrentRegionDefinition | null>()
  for (const region of regions) {
    if (byId.has(region.id)) byId.set(region.id, null)
    else byId.set(region.id, region)
  }

  const currentBySourceId = synchroniseSourceMap(
    catalog.currentBySourceId, originals, byId,
  )
  const result: CurrentRegionCatalog = {
    ...catalog,
    regions,
    currentBySourceId,
  }
  if (catalog.currentByUnionId) {
    result.currentByUnionId = synchroniseUnionMap(
      catalog.currentByUnionId, originals, byId,
    )
  }
  return result
}
