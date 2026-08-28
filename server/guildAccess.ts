export interface GuildAccessUser {
  role: 'admin' | 'member' | 'user'
  region_id: number
  union_id: string
}

export function isOwnGuild(
  user: GuildAccessUser | null | undefined,
  regionId: number,
  unionId: string | number,
) {
  if (!user || !Number.isFinite(regionId)) return false
  return user.region_id === regionId && user.union_id.trim() === String(unionId).trim()
}

export function canConfigureGuildRatingAccount(
  user: GuildAccessUser | null | undefined,
  regionId: number,
  unionId: string | number,
) {
  if (!user) return false
  if (user.role === 'admin') return true
  return user.role === 'member' && isOwnGuild(user, regionId, unionId)
}

/** Members are limited to their own guild; administrators can inspect any guild. */
export function canReadGuildTrends(
  user: GuildAccessUser | null | undefined,
  regionId: number,
  unionId: string | number,
) {
  if (!user) return false
  return user.role === 'admin' || isOwnGuild(user, regionId, unionId)
}

export type GuildTrendTarget =
  | { ok: true; regionId: number; unionId: string; selectedByAdmin: boolean }
  | { ok: false; status: 400 | 403; error: 'admin_required' | 'invalid_guild_target' | 'guild_target_required'; message: string }

/** Resolve a target from session state, with a target override reserved for administrators. */
export function resolveGuildTrendTarget(
  user: GuildAccessUser,
  requested: { regionId?: string; unionId?: string },
): GuildTrendTarget {
  const requestedRegionId = String(requested.regionId || '').trim()
  const requestedUnionId = String(requested.unionId || '').trim()
  const hasRequestedGuild = Boolean(requestedRegionId || requestedUnionId)
  if (user.role !== 'admin' && hasRequestedGuild) {
    return {
      ok: false,
      status: 403,
      error: 'admin_required',
      message: '仅管理员可指定其他妖盟趋势',
    }
  }
  if (hasRequestedGuild && (!requestedRegionId || !requestedUnionId)) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_guild_target',
      message: '请同时提供区服和妖盟',
    }
  }
  const selectedByAdmin = user.role === 'admin' && hasRequestedGuild
  const regionId = selectedByAdmin ? Number(requestedRegionId) : Number(user.region_id)
  const unionId = selectedByAdmin ? requestedUnionId : String(user.union_id || '').trim()
  if (!Number.isInteger(regionId) || regionId <= 0 || !unionId) {
    return {
      ok: false,
      status: 403,
      error: 'guild_target_required',
      message: '请从妖盟详情进入趋势页面',
    }
  }
  return { ok: true, regionId, unionId, selectedByAdmin }
}

export function canExportGuildMembers(
  user: GuildAccessUser | null | undefined,
  regionId: number,
  unionId: string | number,
) {
  if (!user) return false
  return user.role === 'admin' || (user.role === 'member' && isOwnGuild(user, regionId, unionId))
}

export function canReadLegacyLocalGuild(
  user: Pick<GuildAccessUser, 'role'> | null | undefined,
) {
  return user?.role === 'admin'
}
