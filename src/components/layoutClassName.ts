export function getMainClassName(pathname: string) {
  if (pathname === '/') return 'main main-home'
  if (pathname === '/rankings') return 'main main-rankings'
  if (pathname === '/search') return 'main main-search'
  if (pathname.startsWith('/cross-servers')) return 'main main-cross-servers'
  if (pathname.startsWith('/jiuyou')) return 'main main-jiuyou'
  if (pathname.startsWith('/admin')) return 'main main-admin'
  if (pathname.startsWith('/guild/')) return 'main main-guild'
  return 'main'
}
