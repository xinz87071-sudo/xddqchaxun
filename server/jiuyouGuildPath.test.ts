import { describe, expect, it } from 'vitest'
import { createJiuyouGuildPathResolver } from './jiuyouGuildPath.ts'

describe('Jiuyou guild paths', () => {
  const regions = [{
    id: 10,
    name: '目标跨服',
    bid: 311400,
    eid: 311500,
  }]

  it('links only alliances present in a local cross snapshot', () => {
    const resolvePath = createJiuyouGuildPathResolver(regions, [{
      regionId: 10,
      output: {
        topUnions: [{ unionId: '3114326072' }],
      },
    }])

    expect(resolvePath('3114326072')).toBe('/guild/cross/10/3114326072')
    expect(resolvePath('3114999000')).toBeNull()
  })

  it('does not link a catalog match when its region has no local snapshot', () => {
    const resolvePath = createJiuyouGuildPathResolver(regions, [])

    expect(resolvePath('3114326072')).toBeNull()
  })

  it('does not link an alliance excluded from local public data', () => {
    const resolvePath = createJiuyouGuildPathResolver(regions, [{
      regionId: 10,
      output: {
        topUnions: [{ unionId: '3114326072' }],
      },
    }], new Set(['3114326072']))

    expect(resolvePath('3114326072')).toBeNull()
  })
})
