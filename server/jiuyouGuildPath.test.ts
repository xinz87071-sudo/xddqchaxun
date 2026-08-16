import { describe, expect, it } from 'vitest'
import { createJiuyouGuildPathResolver } from './jiuyouGuildPath.ts'

describe('Jiuyou guild paths', () => {
  const regions = [{
    id: 10,
    name: '目标跨服',
    bid: 311400,
    eid: 311500,
  }]

  it('uses the full cross detail only when the local snapshot contains the alliance', () => {
    const resolvePath = createJiuyouGuildPathResolver(regions, [{
      regionId: 10,
      output: {
        topUnions: [{ unionId: '3114326072' }],
      },
    }])

    expect(resolvePath('3114326072')).toBe('/guild/cross/10/3114326072')
    expect(resolvePath('3114999000')).toBe('/jiuyou/guild/3114999000')
  })

  it('uses a Jiuyou snapshot detail when the catalog region has no local snapshot', () => {
    const resolvePath = createJiuyouGuildPathResolver(regions, [])

    expect(resolvePath('3114326072')).toBe('/jiuyou/guild/3114326072')
  })

  it('uses a Jiuyou snapshot detail even when the registration catalog has no match', () => {
    const resolvePath = createJiuyouGuildPathResolver([], [])

    expect(resolvePath('3114326072')).toBe('/jiuyou/guild/3114326072')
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
