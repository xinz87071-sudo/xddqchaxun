export interface RegistrationRegionRange {
  id: number
  name: string
  display_name?: string
  bid?: number
  eid?: number
  sort_order?: number
}

export function normalizeRegistrationUnionId(value: unknown): string | null {
  const normalized = String(value ?? '').trim().replace(/^#/, '')
  return /^\d{8,20}$/.test(normalized) ? normalized : null
}

export function serverIdFromUnionId(unionId: string): number | null {
  const normalized = normalizeRegistrationUnionId(unionId)
  if (!normalized || normalized.length < 6) return null
  const serverId = Number(normalized.slice(0, 6))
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
