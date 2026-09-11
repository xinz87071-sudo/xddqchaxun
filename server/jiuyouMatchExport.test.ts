import { describe, expect, it } from 'vitest'
import { buildJiuyouMatchExportPayload } from './jiuyouMatchExport.ts'
import type { JiuyouCapture } from './jiuyou.ts'

const capture = (half: 'upper' | 'lower' | 'final', zone = 1): JiuyouCapture => ({
  id: `${half}-capture`,
  eventMonth: '2026-08',
  weekIndex: 2,
  resultWeekIndex: 0,
  createdAt: '2026-08-12T00:00:00Z',
  publishedAt: null,
  reviewedAt: null,
  status: 'pending_review' as const,
  zone,
  half,
  detectedZone: zone,
  detectedHalf: half,
  primaryGameType: half === 'final' ? 4 : 2,
  primaryGroupId: half === 'upper' ? 100001 : 200001,
  hasSettledScores: false,
  groups: [{
    gameType: half === 'final' ? 4 : 2,
    groupId: half === 'upper' ? 100001 : 200001,
    groupLabel: '神威A',
    tier: 'divine' as const,
    alliances: [{
      seedRank: 1,
      unionId: '3111907704',
      name: '无极',
      leaderName: '盟主',
      power: '123000000000000',
      score: 88,
      overallRank: 1,
    }],
  }],
})

describe('buildJiuyouMatchExportPayload', () => {
  it('selects one requested half without exposing technical identifiers', () => {
    const payload = buildJiuyouMatchExportPayload([capture('upper'), capture('lower')], {
      eventMonth: '2026-08',
      weekIndex: 2,
      zone: 1,
      scope: 'upper',
    })
    expect(payload.halves).toHaveLength(1)
    expect(payload.halves[0].half).toBe('upper')
    expect(JSON.stringify(payload)).not.toContain('3111907704')
    expect(JSON.stringify(payload)).not.toContain('100001')
  })

  it('requires both halves for a zone export and rejects mixed scopes', () => {
    expect(() => buildJiuyouMatchExportPayload([capture('upper')], {
      eventMonth: '2026-08', weekIndex: 2, zone: 1, scope: 'zone',
    })).toThrow('缺少下半区')

    expect(() => buildJiuyouMatchExportPayload([capture('upper'), capture('lower', 2)], {
      eventMonth: '2026-08', weekIndex: 2, zone: 1, scope: 'zone',
    })).toThrow('缺少下半区')
  })

  it('exports a final without requiring either half', () => {
    const payload = buildJiuyouMatchExportPayload([capture('final')], {
      eventMonth: '2026-08', weekIndex: 2, zone: 1, scope: 'final',
    })
    expect(payload.halves).toHaveLength(1)
    expect(payload.halves[0]?.half).toBe('final')
  })

  it('normalizes missing first-week scores to zero for export', () => {
    const firstWeek = capture('upper')
    firstWeek.weekIndex = 1
    firstWeek.groups[0]!.alliances[0]!.score = null

    const payload = buildJiuyouMatchExportPayload([firstWeek], {
      eventMonth: '2026-08', weekIndex: 1, zone: 1, scope: 'upper',
    })

    expect(payload.halves[0]?.groups[0]?.alliances[0]?.score).toBe(0)
  })

  it('rejects missing scores after the first week', () => {
    const laterWeek = capture('upper')
    laterWeek.groups[0]!.alliances[0]!.score = null

    expect(() => buildJiuyouMatchExportPayload([laterWeek], {
      eventMonth: '2026-08', weekIndex: 2, zone: 1, scope: 'upper',
    })).toThrow('存在缺失积分')
  })

  it('reuses the latest valid power when a newer partial capture is missing it', () => {
    const older = capture('upper')
    older.createdAt = '2026-08-12T00:00:00Z'
    const newer = capture('upper')
    newer.id = 'upper-partial-capture'
    newer.createdAt = '2026-08-12T01:00:00Z'
    newer.groups[0]!.alliances[0]!.power = null

    const payload = buildJiuyouMatchExportPayload([older, newer], {
      eventMonth: '2026-08', weekIndex: 2, zone: 1, scope: 'upper',
    })

    expect(payload.halves[0]?.groups[0]?.alliances[0]?.power).toBe('123000000000000')
  })
})
