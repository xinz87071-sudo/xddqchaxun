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
