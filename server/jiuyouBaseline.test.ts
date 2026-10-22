import { describe, expect, it } from 'vitest'
import { buildJiuyouPublicCapture, normalizeJiuyouCaptureStore, type JiuyouCapture } from './jiuyou.ts'

function capture(id: string, week: number, scores: number[], groupId = 100001): JiuyouCapture {
  return {
    id, eventMonth: '2026-10', weekIndex: week, resultWeekIndex: week,
    createdAt: `2026-10-${String(week * 7 - 5).padStart(2, '0')}T16:15:00Z`,
    publishedAt: '2026-10-17T00:00:00Z', reviewedAt: null, status: 'confirmed',
    zone: 1, half: 'upper', detectedZone: 1, detectedHalf: 'upper',
    primaryGameType: 2, primaryGroupId: groupId, hasSettledScores: true,
    groups: [{ gameType: 2, groupId, groupLabel: '神威A', tier: 'divine',
      alliances: scores.map((score, index) => ({ unionId: String(3100010001 + index),
        seedRank: index + 1, name: `测试盟${index}`, leaderName: '', power: '1000', score, overallRank: index + 1 })) }],
  }
}

function settled(captures: JiuyouCapture[]) {
  const store = normalizeJiuyouCaptureStore({ version: 1, captures })
  return { store, rows: store.captures.find((item) => item.id === 'target')!.groups[0].alliances }
}

const points = Array.from({ length: 12 }, (_, index) => index + 1)

describe('Jiuyou baseline period and provenance', () => {
  it('reproduces and repairs the third-week two-empty-one-wrong-rank regression', () => {
    const previous = capture('previous', 2, [18, 13, 16, 16, 16, 14, 1, 8, 6, 0, 0, 0], 100009)
    const target = capture('target', 3, [27, 25, 27, 26, 17, 16, 6, 11, 12, 4, 7, 8], 100008)
    const stale = [18, null, 16, 16, 16, 14, 0, 8, 0, 0, 0, 0]
    target.groups[0].alliances.forEach((row, index) => {
      if (stale[index] != null) row.settlementBaselineScore = stale[index]!
    })
    const { rows } = settled([previous, target])
    expect(rows.map((row) => row.weeklyPoints)).toEqual([9, 12, 11, 10, 1, 2, 5, 3, 6, 4, 7, 8])
    expect(rows.map((row) => row.finalRank).sort((a, b) => a! - b!)).toEqual(points)
  })

  it('prefers the previous result period across regrouping over an older identical group id', () => {
    const old = capture('old', 1, Array(12).fill(0))
    const previous = capture('previous', 2, Array(12).fill(20), 100009)
    const target = capture('target', 3, points.map((value) => 20 + value))
    const { rows } = settled([old, previous, target])
    expect(rows.map((row) => row.weeklyPoints)).toEqual(points)
    expect(rows.every((row) => row.settlementBaselineSource?.captureId === 'previous')).toBe(true)
  })

  it('revalidates legacy frozen zero baselines against the preceding result snapshot', () => {
    const previous = capture('previous', 2, Array(12).fill(20))
    const target = capture('target', 3, points.map((value) => 20 + value))
    target.groups[0].alliances.forEach((row) => { row.settlementBaselineScore = 0 })
    const { rows, store } = settled([previous, target])
    expect(rows.map((row) => row.weeklyPoints)).toEqual(points)
    expect(rows.every((row) => row.settlementBaselineScore === 20)).toBe(true)
    expect(normalizeJiuyouCaptureStore(structuredClone(store))).toEqual(store)
    expect(JSON.stringify(buildJiuyouPublicCapture(store.captures, {
      eventMonth: '2026-10', weekIndex: 3, zone: 1, half: 'upper',
    }))).not.toContain('settlementBaseline')
  })

  it('preserves a provenance-bound genuine pre-match zero rather than overriding every zero', () => {
    const previous = capture('previous', 2, Array(12).fill(20))
    const target = capture('target', 3, points)
    target.groups[0].alliances.forEach((row) => {
      row.settlementBaselineScore = 0
      row.settlementBaselineSource = { kind: 'pre_match', captureId: 'target', resultWeekIndex: 2 }
    })
    expect(settled([previous, target]).rows.map((row) => row.weeklyPoints)).toEqual(points)
  })

  it('does not trust a pre-match provenance tag bound to a different capture', () => {
    const previous = capture('previous', 2, Array(12).fill(20))
    const target = capture('target', 3, points.map((value) => 20 + value))
    target.groups[0].alliances.forEach((row) => {
      row.settlementBaselineScore = 0
      row.settlementBaselineSource = { kind: 'pre_match', captureId: 'other', resultWeekIndex: 2 }
    })
    expect(settled([previous, target]).rows.map((row) => row.weeklyPoints)).toEqual(points)
  })

  it('does not turn a two-week cumulative delta into a weekly score when the previous result is missing', () => {
    const old = capture('old', 1, Array(12).fill(20))
    const target = capture('target', 3, points.map((value) => 20 + value))
    expect(settled([old, target]).rows.every((row) => row.finalRank == null)).toBe(true)
  })

  it('fails closed for a duplicate union in a source snapshot rather than choosing a group arbitrarily', () => {
    const previous = capture('previous', 2, Array(12).fill(20))
    previous.groups.push({ ...previous.groups[0], groupId: 100002,
      alliances: [{ ...previous.groups[0].alliances[0], score: 0 }] })
    const target = capture('target', 3, points.map((value) => 20 + value))
    target.groups[0].alliances[0].settlementBaselineScore = 0
    expect(settled([previous, target]).rows[0].finalRank).toBeNull()
  })

  it('does not use a future snapshot as pre-match evidence', () => {
    const previous = capture('previous', 2, Array(12).fill(20))
    previous.createdAt = '2026-10-30T00:00:00Z'
    const target = capture('target', 3, points.map((value) => 20 + value))
    expect(settled([previous, target]).rows.every((row) => row.finalRank == null)).toBe(true)
  })

  it('does not certify an unsettled donor as a previous result snapshot', () => {
    const previous = capture('previous', 2, Array(12).fill(20))
    previous.hasSettledScores = false
    const target = capture('target', 3, points.map((value) => 20 + value))
    expect(settled([previous, target]).rows.every((row) => row.finalRank == null)).toBe(true)
  })
})
