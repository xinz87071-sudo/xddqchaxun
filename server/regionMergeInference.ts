import type {
  CurrentRegionCatalog,
  CurrentRegionDefinition,
  MergeBandLabel,
  MergeTier,
  RegionMergeDiagnostics,
  RegionMergeEvidence,
  RegionMergeState,
  RegionRow,
} from '../src/localData/types.ts'

export interface RegionMemberEvidenceRow {
  regionId: number
  unionId: string
  serverId: number
  lastSeenAt: string
}

export interface RegionMergeInferenceInput {
  sourceRegions: RegionRow[]
  members: RegionMemberEvidenceRow[]
  previousState: RegionMergeState
  observedAt: string
}

export interface RegionMergeInferenceResult extends CurrentRegionCatalog {
  nextState: RegionMergeState
}

interface SourceRegionInfo {
  row: RegionRow
  declaredTier: MergeTier
  effectiveTier: MergeTier
  trustedBounds: { bid: number; eid: number } | null
}

const MERGE_TIERS: readonly MergeTier[] = [1, 4, 8, 16, 32]

function finiteInteger(value: unknown): number | null {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function text(value: unknown): string {
  return value == null ? '' : String(value).trim()
}

function tierLabel(tier: MergeTier): MergeBandLabel {
  return tier === 1 ? '不合区' : `${tier}合区`
}

function isMergeTier(value: unknown): value is MergeTier {
  return MERGE_TIERS.includes(Number(value) as MergeTier)
}

function maxTier(...tiers: MergeTier[]): MergeTier {
  return Math.max(...tiers) as MergeTier
}

function declaredTier(region: RegionRow): MergeTier {
  const size = finiteInteger(region.size)
  if (isMergeTier(size)) return size
  const label = text(region.band_label)
  if (label === '不合区') return 1
  const match = label.match(/^(4|8|16|32)合区$/)
  if (match) return Number(match[1]) as MergeTier
  const bid = finiteInteger(region.bid)
  const eid = finiteInteger(region.eid)
  const span = bid != null && eid != null && eid >= bid ? eid - bid + 1 : null
  return isMergeTier(span) ? span : 1
}

function trustedBounds(region: RegionRow, tier: MergeTier) {
  const bid = finiteInteger(region.bid)
  const eid = finiteInteger(region.eid)
  if (bid == null || eid == null || bid < 100_000 || eid < bid || eid > 9_999_999) return null
  if (String(bid).length !== String(eid).length) return null
  if (eid - bid + 1 !== tier) return null
  return { bid, eid }
}

export function unionHomeServerId(value: string): number | null {
  const unionId = text(value)
  if (!/^\d{6,}$/.test(unionId)) return null
  const prefixLength = unionId.length >= 11 ? 7 : 6
  return finiteInteger(unionId.slice(0, prefixLength))
}

export function mergeTierForObservedCount(count: number): MergeTier {
  if (count > 16) return 32
  if (count > 8) return 16
  if (count > 4) return 8
  if (count > 1) return 4
  return 1
}

export function bestServerWindowCount(
  homeServerId: number,
  serverIds: number[],
): { count: number; excluded: number } {
  const unique = [...new Set(serverIds.filter(Number.isSafeInteger))]
  let best = 0
  for (let start = homeServerId - 31; start <= homeServerId; start += 1) {
    const end = start + 31
    let count = 0
    for (const serverId of unique) {
      if (serverId >= start && serverId <= end) count += 1
    }
    if (count > best) best = count
  }
  return { count: best, excluded: Math.max(0, unique.length - best) }
}

function newestTimestamp(rows: RegionMemberEvidenceRow[], fallback: string): string {
  return rows.map((row) => text(row.lastSeenAt)).filter(Boolean).sort().at(-1) || fallback
}

function directEvidenceByRegion(
  infos: SourceRegionInfo[],
  rows: RegionMemberEvidenceRow[],
  observedAt: string,
  diagnostics: RegionMergeDiagnostics,
): Map<number, RegionMergeEvidence> {
  const infoById = new Map(infos.map((info) => [info.row.id, info]))
  // A guild can span multiple stored source-region rows. Group by guild only
  // so the observed cross-server footprint is measured across the whole
  // alliance rather than reset for every stale directory row.
  const rowsByGuild = new Map<string, RegionMemberEvidenceRow[]>()
  for (const row of rows) {
    const regionId = finiteInteger(row.regionId)
    const unionId = text(row.unionId)
    const serverId = finiteInteger(row.serverId)
    if (regionId == null || !unionId || serverId == null || !infoById.has(regionId)) continue
    const key = unionId
    const guildRows = rowsByGuild.get(key) || []
    guildRows.push({ ...row, regionId, unionId, serverId })
    rowsByGuild.set(key, guildRows)
  }

  const direct = new Map<number, RegionMergeEvidence>()
  for (const guildRows of rowsByGuild.values()) {
    const unionId = guildRows[0].unionId
    const homeServerId = unionHomeServerId(unionId)
    if (homeServerId == null) continue

    const expectedWidth = String(homeServerId).length
    const sameWidth = guildRows
      .map((row) => row.serverId)
      .filter((serverId) => {
        const accepted = String(serverId).length === expectedWidth
        if (!accepted) diagnostics.serverIdsRejectedByWidth += 1
        return accepted
      })
    const window = bestServerWindowCount(homeServerId, sameWidth)
    diagnostics.remoteServerIdsExcluded += window.excluded
    diagnostics.guildEvidenceAccepted += 1
    const minimumSize = mergeTierForObservedCount(window.count)
    if (minimumSize === 1) continue
    const candidate: RegionMergeEvidence = {
      minimumSize,
      unionId,
      homeServerId,
      observedServerCount: window.count,
      observedAt: newestTimestamp(guildRows, observedAt),
    }
    // Apply one guild-wide footprint to every source row where that guild
    // was observed. This is the rule used by the live cross-region data:
    // >=9 servers means at least a 16-server merge, independent of the
    // stale directory's old source-region boundaries.
    for (const regionId of new Set(guildRows.map((row) => row.regionId))) {
      const current = direct.get(regionId)
      if (
        !current
        || candidate.minimumSize > current.minimumSize
        || (candidate.minimumSize === current.minimumSize
          && candidate.observedServerCount > current.observedServerCount)
        || (candidate.minimumSize === current.minimumSize
          && candidate.observedServerCount === current.observedServerCount
          && candidate.observedAt > current.observedAt)
      ) direct.set(regionId, candidate)
    }
  }
  return direct
}

function validPersistedEvidence(value: RegionMergeEvidence | undefined): value is RegionMergeEvidence {
  return Boolean(
    value
    && isMergeTier(value.minimumSize)
    && text(value.unionId)
    && finiteInteger(value.homeServerId) != null
    && finiteInteger(value.observedServerCount) != null,
  )
}

function mergedEvidence(
  infos: SourceRegionInfo[],
  direct: Map<number, RegionMergeEvidence>,
  previousState: RegionMergeState,
  observedAt: string,
  diagnostics: RegionMergeDiagnostics,
): RegionMergeState {
  const regions: RegionMergeState['regions'] = {}
  for (const info of infos) {
    const key = String(info.row.id)
    const previous = previousState.version === 1 && validPersistedEvidence(previousState.regions?.[key])
      ? previousState.regions[key]
      : null
    const candidate = direct.get(info.row.id) || null
    let selected: RegionMergeEvidence | null = null
    if (previous && candidate) {
      selected = candidate.minimumSize > previous.minimumSize ? candidate : previous
    } else {
      selected = previous || candidate
    }
    if (selected) regions[key] = { ...selected }
    if (candidate && candidate.minimumSize > info.declaredTier) diagnostics.directlyRaisedRegions += 1
  }
  return {
    version: 1,
    updatedAt: observedAt,
    regions,
  }
}

function currentName(rows: SourceRegionInfo[]): string {
  const segments = rows.flatMap(({ row }) => {
    const label = text(row.display_name) || text(row.name) || `跨服#${row.id}`
    return label.split('-').map((part) => part.trim()).filter(Boolean)
  })
  if (!segments.length) return `跨服#${rows[0].row.id}`

  const mountainNames: string[] = []
  for (const segment of segments) {
    const mountainName = segment.replace(/\d+(?:服)?$/, '').trim() || segment
    if (mountainNames.at(-1) !== mountainName) mountainNames.push(mountainName)
  }
  const first = segments[0]
  const last = segments.at(-1)!
  if (mountainNames.length === 1) return first === last ? first : `${first}-${last}`
  return [first, ...mountainNames.slice(1, -1), last].join('-')
}

function canJoin(previous: SourceRegionInfo, next: SourceRegionInfo): boolean {
  if (!previous.trustedBounds || !next.trustedBounds) return true
  return previous.trustedBounds.eid + 1 === next.trustedBounds.bid
}

function makeDefinition(rows: SourceRegionInfo[], size: MergeTier): CurrentRegionDefinition {
  const first = rows[0]
  const last = rows.at(-1)!
  const allTrusted = rows.every((info) => info.trustedBounds != null)
  const name = currentName(rows)
  const minSids = rows.map((info) => finiteInteger(info.row.min_sid)).filter((value): value is number => value != null)
  const maxSids = rows.map((info) => finiteInteger(info.row.max_sid)).filter((value): value is number => value != null)
  return {
    id: first.row.id,
    sourceRegionIds: rows.map((info) => info.row.id),
    name,
    displayName: name,
    sortOrder: finiteInteger(first.row.sort_order) ?? first.row.id,
    bid: allTrusted ? first.trustedBounds!.bid : null,
    eid: allTrusted ? last.trustedBounds!.eid : null,
    minSid: minSids.length ? Math.min(...minSids) : null,
    maxSid: maxSids.length ? Math.max(...maxSids) : null,
    size,
    bandLabel: tierLabel(size),
  }
}

function foldCurrentRegions(
  infos: SourceRegionInfo[],
  diagnostics: RegionMergeDiagnostics,
): CurrentRegionDefinition[] {
  const definitions: CurrentRegionDefinition[] = []
  let index = 0
  while (index < infos.length) {
    const first = infos[index]
    const target = first.effectiveTier
    if (target < first.declaredTier) {
      // A complete live guild observation can correct a stale directory
      // overstatement. Keep this source as one current card instead of
      // folding by the directory's obsolete 32-server span.
      definitions.push(makeDefinition([{ ...first, trustedBounds: null }], target))
      index += 1
      continue
    }
    let total = first.declaredTier
    const selected = [first]
    let cursor = index + 1
    let rejected = false
    while (total < target && cursor < infos.length) {
      const next = infos[cursor]
      if (!canJoin(selected.at(-1)!, next) || total + next.declaredTier > target) {
        rejected = true
        break
      }
      selected.push(next)
      total += next.declaredTier
      cursor += 1
    }
    if (total === target) {
      definitions.push(makeDefinition(selected, target))
      index = cursor
      continue
    }
    if (target > first.declaredTier || rejected) diagnostics.mergeBoundariesRejected += 1
    definitions.push(makeDefinition([first], first.declaredTier))
    index += 1
  }
  return definitions
}

export function inferCurrentRegionCatalog(
  input: RegionMergeInferenceInput,
): RegionMergeInferenceResult {
  const sourceRegions = [...input.sourceRegions]
    .filter((region) => Number.isSafeInteger(region.id))
    .sort((left, right) => (
      (finiteInteger(left.sort_order) ?? left.id) - (finiteInteger(right.sort_order) ?? right.id)
      || left.id - right.id
    ))
  const diagnostics: RegionMergeDiagnostics = {
    sourceRegionCount: sourceRegions.length,
    currentRegionCount: 0,
    tierCounts: { 1: 0, 4: 0, 8: 0, 16: 0, 32: 0 },
    guildEvidenceAccepted: 0,
    guildsRejectedBySourceRange: 0,
    serverIdsRejectedByWidth: 0,
    remoteServerIdsExcluded: 0,
    directlyRaisedRegions: 0,
    propagatedRaisedRegions: 0,
    mergeBoundariesRejected: 0,
  }
  const infos: SourceRegionInfo[] = sourceRegions.map((row) => {
    const tier = declaredTier(row)
    return {
      row,
      declaredTier: tier,
      effectiveTier: tier,
      trustedBounds: trustedBounds(row, tier),
    }
  })
  const direct = directEvidenceByRegion(infos, input.members, input.observedAt, diagnostics)
  const nextState = mergedEvidence(infos, direct, input.previousState, input.observedAt, diagnostics)

  let running: MergeTier = 1
  for (let index = infos.length - 1; index >= 0; index -= 1) {
    const info = infos[index]
    const evidence = nextState.regions[String(info.row.id)]?.minimumSize
    // Live guild evidence is authoritative. The directory tier is only a
    // fallback for source rows with no usable observation; it must not pin a
    // stale 32-server directory row above a measured 16-server footprint.
    const local = evidence ?? info.declaredTier
    running = maxTier(running, local)
    info.effectiveTier = running
    if (running > local) diagnostics.propagatedRaisedRegions += 1
  }

  const regions = foldCurrentRegions(infos, diagnostics)
  const currentBySourceId = new Map<number, CurrentRegionDefinition>()
  for (const region of regions) {
    diagnostics.tierCounts[region.size] += 1
    for (const sourceRegionId of region.sourceRegionIds) currentBySourceId.set(sourceRegionId, region)
  }
  diagnostics.currentRegionCount = regions.length
  const state = nextState
  return { regions, currentBySourceId, state, nextState, diagnostics }
}
