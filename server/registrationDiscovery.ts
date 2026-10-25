import type { PhysicalServer } from '../src/localData/physicalServerIndex.ts'

export interface RegistrationRegionRange {
  id: number
  name: string
  display_name?: string
  bid?: number
  eid?: number
  sort_order?: number
  source_kind?: 'physical-server'
}

export function normalizeRegistrationUnionId(value: unknown): string | null {
  const normalized = String(value ?? '').trim().replace(/^#/, '')
  return /^\d{8,20}$/.test(normalized) ? normalized : null
}

export function hasResolvedRegistrationAllianceName(value: unknown, unionId: unknown): boolean {
  const name = String(value ?? '').trim()
  if (!name) return false
  const normalizedUnionId = normalizeRegistrationUnionId(unionId)
  if (!normalizedUnionId) return true
  const compact = name.replace(/\s+/g, '')
  return compact !== `妖盟#${normalizedUnionId}` && compact !== `妖盟${normalizedUnionId}`
}

export function selectResolvedRegistrationAllianceName(
  unionId: unknown,
  candidates: readonly unknown[],
): string {
  for (const candidate of candidates) {
    const name = String(candidate ?? '').trim()
    if (hasResolvedRegistrationAllianceName(name, unionId)) return name
  }
  return ''
}

export interface ManagedAllianceDiscoveryCandidate {
  unionId: string
  allianceName: string
}

export function managedAllianceNeedsDiscovery(
  alliance: ManagedAllianceDiscoveryCandidate | null | undefined,
  hasCurrentMembers: boolean,
): boolean {
  return !alliance
    || !hasResolvedRegistrationAllianceName(alliance.allianceName, alliance.unionId)
    || !hasCurrentMembers
}

export function serverPrefixLength(unionId: string): 6 | 7 {
  return unionId.length >= 11 ? 7 : 6
}

export function serverIdFromUnionId(unionId: string): number | null {
  const normalized = normalizeRegistrationUnionId(unionId)
  if (!normalized || normalized.length < 6) return null
  const serverId = Number(normalized.slice(0, serverPrefixLength(normalized)))
  return Number.isSafeInteger(serverId) && serverId > 0 ? serverId : null
}

export function findRegistrationRegionForServer(
  regions: readonly RegistrationRegionRange[],
  serverId: number,
): RegistrationRegionRange | null {
  const matches = regions.filter((region) => (
    Number.isFinite(region.bid)
    && Number.isFinite(region.eid)
    && serverId >= Number(region.bid)
    && serverId <= Number(region.eid)
  ))
  return matches.sort((left, right) => (
    (Number(left.eid) - Number(left.bid)) - (Number(right.eid) - Number(right.bid))
    || (left.sort_order ?? left.id) - (right.sort_order ?? right.id)
  ))[0] || null
}

export function findRegistrationServerForEntityId(
  regions: readonly RegistrationRegionRange[],
  value: unknown,
): { serverId: number; region: RegistrationRegionRange } | null {
  const normalized = String(value ?? '').trim().replace(/^#/, '')
  if (!/^\d{6,20}$/.test(normalized)) return null
  for (const length of [7, 6]) {
    if (normalized.length < length) continue
    const serverId = Number(normalized.slice(0, length))
    if (!Number.isSafeInteger(serverId)) continue
    const region = findRegistrationRegionForServer(regions, serverId)
    if (region) return { serverId, region }
  }
  return null
}

export function resolveRegistrationEntityTarget(
  regions: readonly RegistrationRegionRange[],
  value: unknown,
  physicalServers?: ReadonlyMap<number, PhysicalServer>,
): { serverId: number; region: RegistrationRegionRange } | null {
  const inferred = findRegistrationServerForEntityId(regions, value)
  if (inferred) return inferred
  const normalized = String(value ?? '').trim().replace(/^#/, '')
  if (!/^\d{6,20}$/.test(normalized)) return null
  for (const length of [7, 6]) {
    if (normalized.length < length) continue
    const serverId = Number(normalized.slice(0, length))
    const physical = physicalServers?.get(serverId)
    if (!physical) continue
    return {
      serverId,
      region: {
        id: serverId,
        name: `${physical.label}（源服）`,
        display_name: `${physical.label}（源服）`,
        bid: serverId,
        eid: serverId,
        source_kind: 'physical-server',
      },
    }
  }
  return null
}

export function findRegistrationServerForUnionId(
  regions: readonly RegistrationRegionRange[],
  value: unknown,
): { serverId: number; region: RegistrationRegionRange } | null {
  const normalized = normalizeRegistrationUnionId(value)
  if (!normalized) return null
  const serverId = serverIdFromUnionId(normalized)
  if (serverId == null) return null
  const region = findRegistrationRegionForServer(regions, serverId)
  return region ? { serverId, region } : null
}

/**
 * Resolve a game entity against the maintained catalog.
 *
 * Prefer the maintained server range. A submitted/known region can be stale
 * (discovery rows from older imports may have been assigned to the wrong
 * current region), while the union-id home-server prefix still identifies the
 * source range for these registration records.
 */
export function resolveRegistrationTarget(
  regions: readonly RegistrationRegionRange[],
  unionId: unknown,
  knownRegion: RegistrationRegionRange | null = null,
  physicalServers?: ReadonlyMap<number, PhysicalServer>,
): { serverId: number; region: RegistrationRegionRange } | null {
  const inferred = findRegistrationServerForUnionId(regions, unionId)
  if (inferred) return inferred
  const fallbackServerId = serverIdFromUnionId(String(unionId ?? ''))
  if (knownRegion && fallbackServerId != null) return { serverId: fallbackServerId, region: knownRegion }
  const physical = fallbackServerId == null ? null : physicalServers?.get(fallbackServerId)
  if (!physical) return null
  // Raw server IDs occupy the source namespace, not the ordinary mountain SID
  // or current cross-region namespace. A one-server source claims no merge.
  return {
    serverId: physical.id,
    region: {
      id: physical.id,
      name: `${physical.label}（源服）`,
      display_name: `${physical.label}（源服）`,
      bid: physical.id,
      eid: physical.id,
      source_kind: 'physical-server',
    },
  }
}

export function shanghaiDateKey(value: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value)
  const valueByPart = new Map(parts.map((part) => [part.type, part.value]))
  return `${valueByPart.get('year')}-${valueByPart.get('month')}-${valueByPart.get('day')}`
}

export function registrationCatalogNeedsRefresh(modifiedAt: Date | null, now = new Date()): boolean {
  return !modifiedAt || shanghaiDateKey(modifiedAt) !== shanghaiDateKey(now)
}

/** The former reference-site catalog provider is retired until a replacement is installed. */
export function registrationCatalogAutoRefreshEnabled(): boolean {
  return false
}

export interface RegistrationUnionSource {
  union_id?: string | number
  server_id?: string | number
  alliance_id?: string | number
  alliance_name?: string
  source_alliance_name?: string
  total_power?: string | number
  total_power_raw?: string | number
  source_total_power?: string | number
  source_alliance_id?: string | number
  source_region_id?: string | number
  source_region_label?: string
  region_id?: string | number
  region_label?: string
  member_count?: string | number
  status?: string
}

/**
 * Keeps a broken/empty public catalog from hiding the last known full-union set.
 * Existing reference/discovered rows remain authoritative; full-union rows only
 * fill missing IDs when the reference catalog has no unions.
 */
export function mergeRegistrationUnionSources(
  reference: readonly RegistrationUnionSource[],
  discovered: readonly RegistrationUnionSource[],
  fullResults: readonly RegistrationUnionSource[],
): RegistrationUnionSource[] {
  const byUnionId = new Map<string, RegistrationUnionSource>()
  for (const row of reference) {
    const unionId = String(row.union_id ?? '').trim()
    if (unionId) byUnionId.set(unionId, row)
  }
  for (const row of discovered) {
    const unionId = String(row.union_id ?? '').trim()
    if (unionId) byUnionId.set(unionId, row)
  }
  if (reference.length === 0) {
    for (const row of fullResults) {
      const unionId = String(row.union_id ?? '').trim()
      const regionId = String(row.source_region_id ?? row.region_id ?? '').trim()
      if (!unionId || !regionId || byUnionId.has(unionId)) continue
      byUnionId.set(unionId, {
        union_id: unionId,
        server_id: row.server_id,
        alliance_id: row.source_alliance_id ?? row.alliance_id,
        alliance_name: row.source_alliance_name ?? row.alliance_name,
        total_power: row.source_total_power ?? row.total_power_raw ?? row.total_power,
        region_id: row.source_region_id ?? row.region_id,
        region_label: row.source_region_label ?? row.region_label,
        member_count: row.member_count,
      })
    }
  }
  return [...byUnionId.values()]
}
