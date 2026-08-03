export function hasPremiumAccess(role: 'user' | 'member' | 'admin' | null | undefined): boolean {
  return role === 'member' || role === 'admin'
}

export function ownGuildPath(user: {
  region_id?: number | null
  union_id?: string | null
} | null | undefined): string {
  const regionId = Number(user?.region_id)
  const unionId = String(user?.union_id || '').trim()
  if (!Number.isInteger(regionId) || regionId <= 0 || !unionId) return '/me'
  return `/guild/cross/${regionId}/${encodeURIComponent(unionId)}`
}
