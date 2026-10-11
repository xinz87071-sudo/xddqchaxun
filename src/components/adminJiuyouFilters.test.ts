import { describe, expect, it } from 'vitest'
import type { JiuyouCapture, JiuyouGroupCapture } from '../localData/types'
import { filterAdminJiuyouCaptures, isAdminJiuyouGroupSettled } from './adminJiuyouFilters'

function groupFixture(options: { groupId: number; settled?: boolean; size?: number } = { groupId: 100001 }): JiuyouGroupCapture {
  const size = options.size ?? 12
  return {
    gameType: 2,
    groupId: options.groupId,
    groupLabel: `神威${options.groupId}`,
    tier: 'divine',
    alliances: Array.from({ length: size }, (_, index) => ({
      seedRank: index + 1,
      unionId: `union-${options.groupId}-${index + 1}`,
      name: `妖盟${index + 1}`,
      leaderName: `盟主${index + 1}`,
      power: String(1000 - index),
      score: null,
      overallRank: null,
      finalRank: options.settled ? index + 1 : null,
      weeklyPoints: options.settled ? 12 - index : null,
    })),
  }
}

function captureFixture(options: {
  id: string
  eventMonth: string
  weekIndex: number
  zone: number
  groups: JiuyouGroupCapture[]
}): JiuyouCapture {
  return {
    id: options.id,
    eventMonth: options.eventMonth,
    weekIndex: options.weekIndex,
    resultWeekIndex: 0,
    createdAt: '2026-08-09T01:00:00.000Z',
    publishedAt: null,
    reviewedAt: null,
    status: 'pending_review',
    zone: options.zone,
    half: 'upper',
    detectedZone: options.zone,
    detectedHalf: 'upper',
    primaryGameType: 2,
    primaryGroupId: options.groups[0]?.groupId || 100001,
    hasSettledScores: false,
    groups: options.groups,
  }
}

describe('admin Jiuyou capture filters', () => {
  it.each([1, 8, 11, 12])('recognizes all %i saved alliances with unique valid results as settled', (size) => {
    expect(isAdminJiuyouGroupSettled(groupFixture({ groupId: 100001, settled: true, size }))).toBe(true)
  })

  it('does not require final ranks to cover all twelve places', () => {
    const group = groupFixture({ groupId: 100001, settled: true, size: 3 })
    group.alliances.forEach((alliance, index) => { alliance.finalRank = [2, 4, 9][index] })
    expect(isAdminJiuyouGroupSettled(group)).toBe(true)
  })

  it('does not settle an empty group or a group missing one result', () => {
    expect(isAdminJiuyouGroupSettled(groupFixture({ groupId: 100001, settled: true, size: 0 }))).toBe(false)
    const group = groupFixture({ groupId: 100001, settled: true, size: 11 })
    group.alliances[10].finalRank = null
    expect(isAdminJiuyouGroupSettled(group)).toBe(false)
  })

  it.each([0, 13, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects invalid final rank %s', (rank) => {
    const group = groupFixture({ groupId: 100001, settled: true, size: 3 })
    group.alliances[2].finalRank = rank
    expect(isAdminJiuyouGroupSettled(group)).toBe(false)
  })

  it('rejects duplicate final ranks and missing or duplicate alliance identities', () => {
    const duplicateRank = groupFixture({ groupId: 100001, settled: true, size: 3 })
    duplicateRank.alliances[2].finalRank = duplicateRank.alliances[0].finalRank
    expect(isAdminJiuyouGroupSettled(duplicateRank)).toBe(false)
    const missingUnion = groupFixture({ groupId: 100001, settled: true, size: 3 })
    missingUnion.alliances[2].unionId = '  '
    expect(isAdminJiuyouGroupSettled(missingUnion)).toBe(false)
    const duplicateUnion = groupFixture({ groupId: 100001, settled: true, size: 3 })
    duplicateUnion.alliances[2].unionId = duplicateUnion.alliances[0].unionId
    expect(isAdminJiuyouGroupSettled(duplicateUnion)).toBe(false)
  })

  it('filters capture records by month, week and zone', () => {
    const captures = [
      captureFixture({ id: 'current-zone-1', eventMonth: '2026-08', weekIndex: 2, zone: 1, groups: [groupFixture({ groupId: 100001 })] }),
      captureFixture({ id: 'current-zone-2', eventMonth: '2026-08', weekIndex: 2, zone: 2, groups: [groupFixture({ groupId: 300001 })] }),
      captureFixture({ id: 'prior-week', eventMonth: '2026-08', weekIndex: 1, zone: 1, groups: [groupFixture({ groupId: 100002 })] }),
      captureFixture({ id: 'prior-month', eventMonth: '2026-07', weekIndex: 2, zone: 1, groups: [groupFixture({ groupId: 100003 })] }),
    ]

    const filtered = filterAdminJiuyouCaptures(captures, {
      eventMonth: '2026-08',
      weekIndex: 2,
      zone: 1,
      settlement: 'all',
    })

    expect(filtered.map(({ capture }) => capture.id)).toEqual(['current-zone-1'])
  })

  it('keeps only unautomatically-settled groups for local package follow-up', () => {
    const settled = groupFixture({ groupId: 100001, settled: true })
    const pending = groupFixture({ groupId: 100002 })
    const shortSettled = groupFixture({ groupId: 100003, size: 11, settled: true })
    const partial = groupFixture({ groupId: 100004, size: 11, settled: true })
    partial.alliances[10].finalRank = null
    const capture = captureFixture({
      id: 'mixed',
      eventMonth: '2026-08',
      weekIndex: 2,
      zone: 1,
      groups: [settled, pending, shortSettled, partial],
    })

    const filtered = filterAdminJiuyouCaptures([capture], {
      eventMonth: '2026-08',
      weekIndex: 2,
      zone: null,
      settlement: 'unsettled',
    })

    expect(filtered).toHaveLength(1)
    expect(filtered[0].groups.map((group) => group.groupId)).toEqual([100002, 100004])
  })
})
