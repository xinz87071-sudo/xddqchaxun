import { describe, expect, it } from 'vitest'
import { getMainClassName } from './layoutClassName'

describe('getMainClassName', () => {
  it('uses a dedicated wide canvas for the home route', () => {
    expect(getMainClassName('/')).toBe('main main-home')
    expect(getMainClassName('/cross-servers')).toBe('main main-cross-servers')
  })

  it('uses dedicated wide canvases for rankings and search', () => {
    expect(getMainClassName('/rankings')).toBe('main main-rankings')
    expect(getMainClassName('/search')).toBe('main main-search')
    expect(getMainClassName('/jiuyou')).toBe('main main-jiuyou')
  })

  it('keeps a dedicated wide canvas for guild detail routes', () => {
    expect(getMainClassName('/guild/cross/371/3100040043')).toBe('main main-guild')
    expect(getMainClassName('/guild/local')).toBe('main main-guild')
    expect(getMainClassName('/cross-servers')).toBe('main main-cross-servers')
    expect(getMainClassName('/admin')).toBe('main main-admin')
  })
})
