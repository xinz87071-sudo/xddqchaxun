export function hasPremiumAccess(role: 'user' | 'member' | 'admin' | null | undefined): boolean {
  return role === 'member' || role === 'admin'
}
