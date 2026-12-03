import { describe, expect, it } from 'vitest'
import { findActiveJiuyouGroupIndex, sortJiuyouGroups } from './jiuyouGroupNavigation'

describe('sortJiuyouGroups', () => {
  it('lists all weekly divine groups before the elite groups without changing the source', () => {
    const groups = [
      { tier: 'elite', label: '精锐B' },
      { tier: 'divine', label: '神威C' },
      { tier: 'divine', label: '神威A' },
      { tier: 'elite', label: '精锐A' },
      { tier: 'divine', label: '神威B' },
    ] as const
    const sorted = sortJiuyouGroups(groups)

    expect(sorted).toEqual([groups[2], groups[4], groups[1], groups[3], groups[0]])
    expect(groups.map((group) => group.label)).toEqual(['精锐B', '神威C', '神威A', '精锐A', '神威B'])
  })

  it('lists the final peak group before all published elite finals', () => {
    const groups = [
      { tier: 'elite', label: '群英D' },
      { tier: 'elite', label: '群英B' },
      { tier: 'divine', label: '巅峰对决' },
      { tier: 'elite', label: '群英A' },
      { tier: 'elite', label: '群英C' },
    ] as const

    expect(sortJiuyouGroups(groups).map((group) => group.label)).toEqual([
      '巅峰对决', '群英A', '群英B', '群英C', '群英D',
    ])
  })

  it('orders numeric group suffixes naturally and retains their payloads', () => {
    const groups = [
      { tier: 'elite', label: '精锐10', key: 'ten' },
      { tier: 'elite', label: '精锐2', key: 'two' },
    ] as const

    expect(sortJiuyouGroups(groups).map((group) => group.key)).toEqual(['two', 'ten'])
  })
})

describe('findActiveJiuyouGroupIndex', () => {
  it.each([
    { tops: [], activationLine: 100, atBottom: true, expected: -1 },
    { tops: [120, 300, 500], activationLine: 100, atBottom: false, expected: 0 },
    { tops: [-200, 100, 400], activationLine: 100, atBottom: false, expected: 1 },
    { tops: [-400, -100, 50], activationLine: 100, atBottom: false, expected: 2 },
    { tops: [-400, 150, 260], activationLine: 100, atBottom: true, expected: 2 },
  ])('returns $expected for section tops $tops (atBottom=$atBottom)', ({ tops, activationLine, atBottom, expected }) => {
    expect(findActiveJiuyouGroupIndex(tops, activationLine, atBottom)).toBe(expected)
  })
})
