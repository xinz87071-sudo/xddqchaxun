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
  it('recognizes only a complete unique 1-12 final ranking as settled', () => {
    expect(isAdminJiuyouGroupSettled(groupFixture({ groupId: 100001, settled: true }))).toBe(true)
    expect(isAdminJiuyouGroupSettled(groupFixture({ groupId: 100002, settled: true, size: 11 }))).toBe(false)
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
    const partial = groupFixture({ groupId: 100003, size: 11, settled: true })
    const capture = captureFixture({
      id: 'mixed',
      eventMonth: '2026-08',
      weekIndex: 2,
      zone: 1,
      groups: [settled, pending, partial],
    })

    const filtered = filterAdminJiuyouCaptures([capture], {
      eventMonth: '2026-08',
      weekIndex: 2,
      zone: null,
      settlement: 'unsettled',
    })

    expect(filtered).toHaveLength(1)
    expect(filtered[0].groups.map((group) => group.groupId)).toEqual([100002, 100003])
  })
})
