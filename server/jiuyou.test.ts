import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  applyJiuyouClassification,
  applyJiuyouFactions,
  buildJiuyouAccountOptions,
  buildJiuyouPublicCapture,
  buildJiuyouGroupLabels,
  buildJiuyouPublicNavigation,
  buildJiuyouPublicView,
  buildJiuyouMonthlyBoard,
  buildJiuyouZonePowerBoard,
  classifyJiuyouGameType,
  classifyJiuyouGroupId,
  confirmJiuyouCapture,
  currentJiuyouPeriod,
  importJiuyouLocalPackage,
  isJiuyouGroupSettled,
  normalizeJiuyouCaptureStore,
  publishJiuyouCapture,
  revokeJiuyouPublication,
  resolveJiuyouServerRange,
  type JiuyouCapture,
} from './jiuyou.ts'

const applicationSource = fs.readFileSync(fileURLToPath(new URL('./application.ts', import.meta.url)), 'utf8')

function extractApplicationFunctionSource(name: string) {
  const marker = `async function ${name}`
  const start = applicationSource.indexOf(marker)
  if (start < 0) throw new Error(`application.ts is missing ${marker}`)
  const next = applicationSource.indexOf('\nasync function ', start + marker.length)
  return applicationSource.slice(start, next < 0 ? applicationSource.length : next)
}

function captureFixture(): JiuyouCapture {
  return {
    id: 'capture-1',
    eventMonth: '2026-08',
    weekIndex: 2,
    resultWeekIndex: 1,
    createdAt: '2026-08-08T00:00:00Z',
    reviewedAt: null,
    status: 'pending_review',
    zone: 1,
    half: 'upper',
    detectedZone: 1,
    detectedHalf: 'upper',
    primaryGameType: 2,
    primaryGroupId: 100001,
    hasSettledScores: true,
    groups: [],
  }
}

function localImportFixture(options: {
  scores?: number[]
  resultWeekIndex?: number
  weekIndex?: number
  createdAt?: string
} = {}) {
  const scores = options.scores || Array.from({ length: 12 }, () => 0)
  const resultWeekIndex = options.resultWeekIndex ?? 0
  const weekIndex = options.weekIndex ?? 1
  const createdAt = options.createdAt ?? '2026-08-01T04:30:00Z'
  return {
    format: 'wendingtai-jiuyou-import',
    version: 1,
    exportedAt: createdAt,
    capture: {
      eventMonth: '2026-08',
      weekIndex,
      resultWeekIndex,
      createdAt,
      zone: 1,
      half: 'upper',
      detectedZone: 1,
      detectedHalf: 'upper',
      primaryGameType: 2,
      primaryGroupId: 100001,
      hasSettledScores: resultWeekIndex > 0,
      groups: [{
        gameType: 2,
        groupId: 100001,
        groupLabel: '不信任的显示名',
        tier: 'divine',
        alliances: Array.from({ length: 12 }, (_, index) => ({
          seedRank: index + 1,
          unionId: `310001${String(index + 1).padStart(4, '0')}`,
          name: `导入妖盟${index + 1}`,
          leaderName: `盟主${index + 1}`,
          power: String(1000 - index),
          score: scores[index],
          overallRank: index + 1,
        })),
      }],
    },
  }
}

describe('jiuyou game type mapping', () => {
  it('uses gameType only for activity type and groupId for zone/half', () => {
    expect(classifyJiuyouGameType(1)).toEqual({ tier: 'elite', label: '精锐' })
    expect(classifyJiuyouGameType(2)).toEqual({ tier: 'divine', label: '神威' })
    expect(classifyJiuyouGameType(3)).toEqual({ tier: 'elite', label: '群英对决' })
    expect(classifyJiuyouGameType(4)).toEqual({ tier: 'divine', label: '巅峰对决' })
    expect(classifyJiuyouGameType(5)).toBeNull()
    expect(classifyJiuyouGameType(0)).toBeNull()
    expect(classifyJiuyouGroupId(100001)).toEqual({ zone: 1, half: 'upper' })
    expect(classifyJiuyouGroupId(200099)).toEqual({ zone: 1, half: 'lower' })
    expect(classifyJiuyouGroupId(300001)).toEqual({ zone: 2, half: 'upper' })
    expect(classifyJiuyouGroupId(400001)).toEqual({ zone: 2, half: 'lower' })
    expect(classifyJiuyouGroupId(1100001)).toEqual({ zone: 6, half: 'upper' })
    expect(classifyJiuyouGroupId(99999)).toBeNull()
  })

  it('maps weekly and final group ranges across twenty zones', () => {
    expect(classifyJiuyouGroupId(3900001, 1)).toEqual({ zone: 20, half: 'upper' })
    expect(classifyJiuyouGroupId(4000001, 2)).toEqual({ zone: 20, half: 'lower' })
    expect(classifyJiuyouGroupId(1600001, 3)).toEqual({ zone: 1, half: 'lower' })
    expect(classifyJiuyouGroupId(1700001, 4)).toEqual({ zone: 2, half: 'upper' })
    expect(classifyJiuyouGroupId(2400001, 3)).toEqual({ zone: 9, half: 'lower' })
    expect(classifyJiuyouGroupId(3500001, 4)).toEqual({ zone: 20, half: 'upper' })
    expect(classifyJiuyouGroupId(3600001, 3)).toBeNull()
  })

  it('labels sorted groups independently inside each game type', () => {
    const labels = buildJiuyouGroupLabels([
      { gameType: 2, groupId: 100002 },
      { gameType: 1, groupId: 100004 },
      { gameType: 2, groupId: 100001 },
      { gameType: 1, groupId: 100003 },
      { gameType: 3, groupId: 100001 },
      { gameType: 4, groupId: 100001 },
      { gameType: 2, groupId: 300001 },
    ])
    expect(labels.get('2:100001')).toBe('神威A')
    expect(labels.get('2:100002')).toBe('神威B')
    expect(labels.get('1:100003')).toBe('精锐A')
    expect(labels.get('1:100004')).toBe('精锐B')
    expect(labels.get('3:100001')).toBe('群英对决A')
    expect(labels.get('4:100001')).toBe('巅峰对决')
    expect(labels.get('2:300001')).toBe('神威A')
  })

  it('keeps the fourth week split and uses its Sunday as the no-half final', () => {
    const fourthWeek = captureFixture()
    fourthWeek.weekIndex = 4
    fourthWeek.createdAt = '2026-08-22T04:00:00Z'
    fourthWeek.half = 'lower'
    fourthWeek.detectedHalf = 'lower'
    fourthWeek.primaryGroupId = 200001

    const final = { ...fourthWeek, id: 'final-sunday', createdAt: '2026-08-23T04:00:00Z' }
    const [normalWeek, finalWeek] = normalizeJiuyouCaptureStore({ captures: [fourthWeek, final] }).captures
    expect(normalWeek).toMatchObject({ weekIndex: 4, half: 'lower', detectedHalf: 'lower' })
    expect(finalWeek).toMatchObject({ weekIndex: 4, half: 'final', detectedHalf: 'lower' })
  })
})

describe('Jiuyou current period', () => {
  it('uses China time and caps the weekly cycle at the fourth Saturday', () => {
    expect(currentJiuyouPeriod(new Date('2026-08-09T15:59:00.000Z'))).toEqual({ eventMonth: '2026-08', weekIndex: 2 })
    expect(currentJiuyouPeriod(new Date('2026-08-30T15:59:00.000Z'))).toEqual({ eventMonth: '2026-08', weekIndex: 4 })
  })
})

describe('jiuyou review transitions', () => {
  it('migrates legacy automatic zone/half values from the primary groupId', () => {
    const legacy = {
      ...captureFixture(),
      zone: 1,
      half: 'upper' as const,
      detectedZone: 1,
      detectedHalf: 'upper' as const,
      primaryGameType: 2,
      primaryGroupId: 300001,
    }
    const migrated = normalizeJiuyouCaptureStore({ captures: [legacy] }).captures[0]
    expect(migrated).toMatchObject({ zone: 2, half: 'upper', detectedZone: 2, detectedHalf: 'upper' })
  })

  it('keeps an explicit manual zone/half override while refreshing auto detection', () => {
    const manual = {
      ...captureFixture(),
      zone: 9,
      half: 'lower' as const,
      detectedZone: 1,
      detectedHalf: 'upper' as const,
      primaryGameType: 2,
      primaryGroupId: 300001,
    }
    const normalized = normalizeJiuyouCaptureStore({ captures: [manual] }).captures[0]
    expect(normalized).toMatchObject({ zone: 9, half: 'lower', detectedZone: 2, detectedHalf: 'upper' })
  })

  it('refreshes an automatic final zone from the new final group range', () => {
    const automatic = {
      ...captureFixture(),
      zone: 8,
      half: 'final' as const,
      detectedZone: 8,
      detectedHalf: 'lower' as const,
      primaryGameType: 3,
      primaryGroupId: 1600001,
    }
    expect(normalizeJiuyouCaptureStore({ captures: [automatic] }).captures[0])
      .toMatchObject({ zone: 1, half: 'final', detectedZone: 1, detectedHalf: 'lower' })
  })

  it('keeps an explicitly overridden final zone while refreshing its detection', () => {
    const manual = {
      ...captureFixture(),
      zone: 9,
      half: 'final' as const,
      detectedZone: 8,
      detectedHalf: 'lower' as const,
      primaryGameType: 3,
      primaryGroupId: 1600001,
    }
    expect(normalizeJiuyouCaptureStore({ captures: [manual] }).captures[0])
      .toMatchObject({ zone: 9, half: 'final', detectedZone: 1, detectedHalf: 'lower' })
  })

  it('returns a capture to pending review after a manual classification change', () => {
    const changed = applyJiuyouClassification(
      { ...captureFixture(), status: 'confirmed', reviewedAt: '2026-08-05T01:00:00Z' },
      { zone: 2, half: 'lower' },
    )
    expect(changed.zone).toBe(2)
    expect(changed.half).toBe('lower')
    expect(changed.status).toBe('pending_review')
    expect(changed.reviewedAt).toBeNull()
  })

  it('marks a reviewed capture as confirmed', () => {
    const confirmed = confirmJiuyouCapture(captureFixture(), '2026-08-05T02:00:00Z')
    expect(confirmed.status).toBe('confirmed')
    expect(confirmed.reviewedAt).toBe('2026-08-05T02:00:00Z')
  })

  it('publishes only an already-confirmed capture', () => {
    expect(() => publishJiuyouCapture(captureFixture(), '2026-08-05T03:00:00Z')).toThrow('必须先完成审核')
    const confirmed = publishJiuyouCapture(
      { ...captureFixture(), status: 'confirmed' },
      '2026-08-05T03:00:00Z',
    )
    expect(confirmed.publishedAt).toBe('2026-08-05T03:00:00Z')
  })

  it('supports several exclusive factions and returns faction edits to review', () => {
    const capture = {
      ...captureFixture(),
      status: 'confirmed' as const,
      publishedAt: '2026-08-07T00:00:00Z',
      groups: [{
        gameType: 2,
        groupId: 100001,
        groupLabel: '神威A',
        tier: 'divine' as const,
        alliances: [
          { seedRank: 1, unionId: 'u-1', name: '妖盟1', leaderName: '盟主1', power: '1', score: null, overallRank: null },
          { seedRank: 2, unionId: 'u-2', name: '妖盟2', leaderName: '盟主2', power: '2', score: null, overallRank: null },
          { seedRank: 3, unionId: 'u-3', name: '妖盟3', leaderName: '盟主3', power: '3', score: null, overallRank: null },
        ],
      }],
    }
    const updated = applyJiuyouFactions(capture, {
      gameType: 2,
      groupId: 100001,
      factions: [
        { label: '青龙阵营', unionIds: ['u-1', 'u-2'] },
        { label: '中立观察', unionIds: ['u-3'], neutral: true },
      ],
    })

    expect(updated.groups[0].factions).toEqual([
      { label: '青龙阵营', unionIds: ['u-1', 'u-2'], neutral: false },
      { label: '中立观察', unionIds: ['u-3'], neutral: true },
    ])
    expect(updated).toMatchObject({ status: 'pending_review', reviewedAt: null, publishedAt: null })
    expect(() => applyJiuyouFactions(capture, {
      gameType: 2,
      groupId: 100001,
      factions: [{ label: '重复归属', unionIds: ['u-1'] }, { label: '另一阵营', unionIds: ['u-1'] }],
    })).toThrow('只能归属一个阵营')
    expect(() => applyJiuyouFactions(capture, {
      gameType: 2,
      groupId: 100001,
      factions: [
        { label: '中立一', unionIds: ['u-1'], neutral: true },
        { label: '中立二', unionIds: ['u-2'], neutral: true },
      ],
    })).toThrow('只能设置一个中立阵营')
  })
})

describe('local Jiuyou import packages', () => {
  it('creates a credential-free pending review capture and canonicalizes display fields', () => {
    const imported = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      localImportFixture(),
      { id: 'local-import-1' },
    )

    expect(imported.status).toBe('created')
    expect(imported.capture).toMatchObject({
      id: 'local-import-1',
      accountId: undefined,
      status: 'pending_review',
      publishedAt: null,
    })
    expect(imported.capture.groups[0].groupLabel).toBe('神威A')
    expect(JSON.stringify(imported.store)).not.toMatch(/accountId|password|token|app_pst/i)
  })

  it('backfills missing power when a complete duplicate capture is imported later', () => {
    const partial = localImportFixture() as {
      capture: { groups: Array<{ alliances: Array<{ power: string | null }> }> }
    }
    partial.capture.groups[0].alliances.forEach((alliance) => { alliance.power = null })
    const first = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      partial,
      { id: 'local-import-partial-power' },
    )

    const imported = importJiuyouLocalPackage(
      first.store,
      localImportFixture({ createdAt: '2026-08-01T05:30:00Z' }),
      { id: 'local-import-complete-power' },
    )

    expect(imported.status).toBe('updated')
    expect(imported.capture.groups[0].alliances[0].power).toBe('1000')
  })

  it('accepts an authoritative underfilled group without marking it settled', () => {
    const packageWithElevenAlliances = localImportFixture() as {
      capture: { groups: Array<{ alliances: unknown[] }> }
    }
    packageWithElevenAlliances.capture.groups[0].alliances.pop()

    const imported = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      packageWithElevenAlliances,
      { id: 'local-import-eleven' },
    )

    expect(imported.status).toBe('created')
    expect(imported.capture.groups[0].alliances).toHaveLength(11)
    expect(imported.settledGroupCount).toBe(0)
    expect(imported.capture.groups[0].alliances.every((row) => row.finalRank == null)).toBe(true)
  })

  it('does not treat an ordinary-week overall leaderboard as group placement', () => {
    const imported = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      localImportFixture({
        weekIndex: 2,
        resultWeekIndex: 2,
        createdAt: '2026-08-08T04:30:00Z',
        scores: Array.from({ length: 12 }, (_, index) => 100 + index),
      }),
      { id: 'local-import-settled-directly' },
    )

    expect(imported.status).toBe('created')
    expect(imported.settledGroupCount).toBe(0)
    expect(imported.capture.groups[0].alliances.map((row) => row.overallRank)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    )
    expect(imported.capture.groups[0].alliances.every((row) => row.finalRank == null)).toBe(true)
    expect(imported.capture.groups[0].alliances.every((row) => row.weeklyPoints == null)).toBe(true)
  })

  it('settles a final from its unique end ranks without requiring weekly points', () => {
    const finalImport = localImportFixture({
      weekIndex: 4,
      resultWeekIndex: 0,
      createdAt: '2026-08-23T13:30:00Z',
    }) as {
      capture: {
        primaryGameType: number
        hasSettledScores: boolean
        groups: Array<{
          gameType: number
          alliances: Array<{ score: number | null }>
        }>
      }
    }
    finalImport.capture.primaryGameType = 4
    finalImport.capture.hasSettledScores = false
    finalImport.capture.groups[0].gameType = 4
    finalImport.capture.groups[0].alliances.forEach((alliance) => {
      alliance.score = null
    })

    const imported = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      finalImport,
      { id: 'local-import-final-result' },
    )
    const published = publishJiuyouCapture(
      confirmJiuyouCapture(imported.capture, '2026-08-23T13:35:00Z'),
      '2026-08-23T13:40:00Z',
    )
    const result = buildJiuyouPublicCapture([published], {
      eventMonth: '2026-08',
      weekIndex: 4,
      zone: 1,
      half: 'final',
    })

    expect(imported.settledGroupCount).toBe(1)
    expect(imported.capture).toMatchObject({ half: 'final' })
    expect(imported.capture.groups[0].alliances[0]).toMatchObject({
      score: null,
      finalRank: 1,
      weeklyPoints: null,
    })
    expect(result?.groups[0]).toMatchObject({ label: '巅峰对决', settled: true })
    expect(result?.groups[0]?.alliances[0]).toMatchObject({ finalRank: 1 })
    expect(result?.groups[0]?.alliances[0]).not.toHaveProperty('weeklyPoints')
  })

  it('settles and displays all returned alliances in a short final group', () => {
    const partialFinal = localImportFixture({
      weekIndex: 4,
      resultWeekIndex: 0,
      createdAt: '2026-08-24T01:00:00Z',
    }) as {
      capture: {
        half: string
        detectedHalf: string
        primaryGameType: number
        primaryGroupId: number
        groups: Array<{
          gameType: number
          groupId: number
          tier: 'elite' | 'divine'
          alliances: Array<{ overallRank: number | null }>
        }>
      }
    }
    partialFinal.capture.half = 'final'
    partialFinal.capture.detectedHalf = 'lower'
    partialFinal.capture.primaryGameType = 3
    partialFinal.capture.primaryGroupId = 1600001
    partialFinal.capture.groups[0].gameType = 3
    partialFinal.capture.groups[0].groupId = 1600001
    partialFinal.capture.groups[0].tier = 'elite'
    const expectedRanks = [2, 5, 9, 12]
    partialFinal.capture.groups[0].alliances = partialFinal.capture.groups[0].alliances
      .slice(0, expectedRanks.length)
      .map((alliance, index) => ({ ...alliance, overallRank: expectedRanks[index] }))

    const imported = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      partialFinal,
      { id: 'short-final-group' },
    )
    const published = publishJiuyouCapture(
      confirmJiuyouCapture(imported.capture, '2026-08-24T01:05:00Z'),
      '2026-08-24T01:10:00Z',
    )
    const result = buildJiuyouPublicCapture([published], {
      eventMonth: '2026-08', weekIndex: 4, zone: 1, half: 'final',
    })

    expect(imported.settledGroupCount).toBe(1)
    expect(imported.capture.groups[0].alliances.map((row) => row.finalRank)).toEqual(expectedRanks)
    expect(result?.groups[0].alliances).toHaveLength(expectedRanks.length)
    expect(result?.groups[0].settled).toBe(true)
  })

  it('settles final ranks collected after the fourth Sunday while still in the event month', () => {
    const partialFinal = localImportFixture({
      weekIndex: 4,
      resultWeekIndex: 0,
      createdAt: '2026-08-23T13:30:00Z',
    })
    partialFinal.capture.half = 'final'
    partialFinal.capture.detectedHalf = 'lower'
    partialFinal.capture.primaryGameType = 3
    partialFinal.capture.primaryGroupId = 1600001
    partialFinal.capture.groups[0].gameType = 3
    partialFinal.capture.groups[0].groupId = 1600001
    partialFinal.capture.groups[0].tier = 'elite'
    partialFinal.capture.groups[0].alliances.splice(11, 1)

    const first = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      partialFinal,
      { id: 'local-import-manual-final-zone' },
    )
    first.store.captures[0].zone = 13
    first.store.captures[0].status = 'confirmed'
    first.store.captures[0].reviewedAt = '2026-08-23T14:00:00Z'
    first.store.captures[0].publishedAt = '2026-08-23T14:05:00Z'
    first.store.captures[0].groups[0].alliances.forEach((row, index) => {
      Object.assign(row, { finalRank: 12 - index })
    })

    const lateFinal = localImportFixture({
      weekIndex: 4,
      resultWeekIndex: 0,
      createdAt: '2026-08-24T04:30:00Z',
    })
    lateFinal.capture.half = 'final'
    lateFinal.capture.detectedHalf = 'lower'
    lateFinal.capture.primaryGameType = 3
    lateFinal.capture.primaryGroupId = 1600001
    lateFinal.capture.groups[0].gameType = 3
    lateFinal.capture.groups[0].groupId = 1600001
    lateFinal.capture.groups[0].tier = 'elite'
    const imported = importJiuyouLocalPackage(
      first.store,
      lateFinal,
      { id: 'local-import-final-after-cutoff' },
    )

    expect(imported.status).toBe('updated')
    expect(imported.capture).toMatchObject({
      zone: 13,
      status: 'confirmed',
      reviewedAt: '2026-08-23T14:00:00Z',
      publishedAt: '2026-08-23T14:05:00Z',
    })
    expect(imported.capture.groups[0].alliances).toHaveLength(12)
    expect(imported.settledGroupCount).toBe(1)
    expect(imported.capture.groups[0].alliances.map((row) => row.finalRank)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    )
  })

  it('does not settle final seed ranks before the Sunday 21:00 cutoff', () => {
    const preMatch = localImportFixture({
      weekIndex: 4,
      resultWeekIndex: 0,
      createdAt: '2026-08-23T04:30:00Z',
    }) as {
      capture: {
        primaryGameType: number
        hasSettledScores: boolean
        groups: Array<{ gameType: number; alliances: Array<{ score: number | null }> }>
      }
    }
    preMatch.capture.primaryGameType = 4
    preMatch.capture.hasSettledScores = false
    preMatch.capture.groups[0].gameType = 4
    preMatch.capture.groups[0].alliances.forEach((alliance) => { alliance.score = null })

    const imported = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      preMatch,
      { id: 'local-import-final-before-start' },
    )

    expect(imported.settledGroupCount).toBe(0)
    expect(imported.capture.groups[0].alliances.every((row) => row.finalRank == null)).toBe(true)
  })

  it('accepts a final capture whose displayed zone differs from its group-id range', () => {
    const fixture = localImportFixture({
      weekIndex: 4,
      resultWeekIndex: 0,
      createdAt: '2026-08-23T04:30:00Z',
    })
    fixture.capture.zone = 13
    fixture.capture.half = 'final'
    fixture.capture.detectedZone = 6
    fixture.capture.detectedHalf = 'upper'
    fixture.capture.primaryGameType = 3
    fixture.capture.primaryGroupId = 1100001
    fixture.capture.groups[0].gameType = 3
    fixture.capture.groups[0].groupId = 1100001
    fixture.capture.groups[0].tier = 'elite'
    const imported = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      fixture,
      { id: 'local-import-final-zone-override' },
    )
    expect(imported.status).toBe('created')
    expect(imported.capture).toMatchObject({
      zone: 13,
      half: 'final',
      detectedZone: 6,
      detectedHalf: 'upper',
    })
  })

  it('does not allow a weekly capture to override its displayed zone', () => {
    const fixture = localImportFixture({ weekIndex: 4, resultWeekIndex: 0 })
    fixture.capture.zone = 13
    fixture.capture.detectedZone = 1
    expect(() => importJiuyouLocalPackage(
      { version: 1, captures: [] },
      fixture,
      { id: 'local-import-weekly-zone-override' },
    )).toThrow('战区或主分组与导入数据不一致')
  })

  it('preserves final ranks verified after cutoff when the capture itself predates cutoff', () => {
    const input = localImportFixture({
      weekIndex: 4,
      resultWeekIndex: 4,
      createdAt: '2026-10-24T16:12:26Z',
    })
    input.capture.eventMonth = '2026-10'
    input.capture.half = 'final'
    input.capture.detectedHalf = 'lower'
    input.capture.primaryGameType = 3
    input.capture.primaryGroupId = 1600001
    input.capture.groups[0].gameType = 3
    input.capture.groups[0].groupId = 1600001
    input.capture.groups[0].tier = 'elite'
    const capture = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      input,
      { id: 'pre-cutoff-final-capture' },
    ).capture
    Object.assign(capture, { finalSettlementVerifiedAt: '2026-10-26T01:00:00Z' })

    const normalized = normalizeJiuyouCaptureStore({ captures: [capture] }).captures[0]

    expect(normalized.groups[0].alliances.map((row) => row.finalRank)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    )
  })

  it('keeps a completed import unsettled when its group ranks are incomplete', () => {
    const input = localImportFixture({
      weekIndex: 2,
      resultWeekIndex: 2,
      createdAt: '2026-08-08T04:30:00Z',
      scores: Array.from({ length: 12 }, (_, index) => 100 + index),
    }) as { capture: { groups: Array<{ alliances: Array<{ overallRank: number }> }> } }
    input.capture.groups[0].alliances[11].overallRank = 11

    const imported = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      input,
      { id: 'local-import-incomplete-ranks' },
    )

    expect(imported.settledGroupCount).toBe(0)
    expect(imported.capture.groups[0].alliances.every((row) => row.finalRank == null)).toBe(true)
  })

  it('does not directly settle a duplicate when its incoming rank permutation is incomplete', () => {
    const first = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      localImportFixture(),
      { id: 'reused-capture-id' },
    )
    const result = localImportFixture({
      scores: Array.from({ length: 12 }, (_, index) => 100 + index),
      resultWeekIndex: 1,
    }) as { capture: { groups: Array<{ alliances: Array<{ overallRank: number | null }> }> } }
    result.capture.groups[0].alliances[11].overallRank = 11
    const imported = importJiuyouLocalPackage(
      first.store,
      result,
      { id: 'reused-capture-id' },
    )

    expect(imported.status).toBe('updated')
    expect(imported.settledGroupCount).toBe(0)
    expect(imported.capture.groups[0].alliances.every((row) => row.finalRank == null)).toBe(true)
  })

  it('does not apply a prior week rank list directly to a later newly imported grouping', () => {
    const imported = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      localImportFixture({
        weekIndex: 2,
        resultWeekIndex: 1,
        createdAt: '2026-08-08T04:30:00Z',
        scores: Array.from({ length: 12 }, (_, index) => 100 + index),
      }),
      { id: 'later-week-with-prior-results' },
    )

    expect(imported.status).toBe('created')
    expect(imported.settledGroupCount).toBe(0)
    expect(imported.capture.groups[0].alliances.every((row) => row.finalRank == null)).toBe(true)
  })

  it('continues to reject empty or oversized groups', () => {
    const emptyGroup = localImportFixture() as { capture: { groups: Array<{ alliances: unknown[] }> } }
    emptyGroup.capture.groups[0].alliances = []
    expect(() => importJiuyouLocalPackage(
      { version: 1, captures: [] },
      emptyGroup,
      { id: 'local-import-empty' },
    )).toThrow('每个分组至少包含 1 个妖盟')

    const oversizedGroup = localImportFixture() as { capture: { groups: Array<{ alliances: unknown[] }> } }
    oversizedGroup.capture.groups[0].alliances.push({
      seedRank: 12,
      unionId: '3100019999',
      name: '额外妖盟',
      leaderName: '',
      power: '1',
      score: 0,
      overallRank: 13,
    })
    expect(() => importJiuyouLocalPackage(
      { version: 1, captures: [] },
      oversizedGroup,
      { id: 'local-import-oversized' },
    )).toThrow('每个分组最多包含 12 个妖盟')
  })

  it('updates only scores and settlement on a duplicate import without replacing review state', () => {
    const first = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      localImportFixture(),
      { id: 'local-import-1' },
    )
    const existing = first.store.captures[0]
    existing.status = 'confirmed'
    existing.reviewedAt = '2026-08-01T05:00:00Z'
    existing.publishedAt = '2026-08-01T05:01:00Z'
    existing.groups[0].factions = [{
      label: '青龙阵营',
      unionIds: [existing.groups[0].alliances[0].unionId],
      neutral: false,
    }]

    const imported = importJiuyouLocalPackage(
      first.store,
      localImportFixture({ scores: Array.from({ length: 12 }, (_, index) => index + 1), resultWeekIndex: 1 }),
      { id: 'local-import-2' },
    )

    expect(imported.status).toBe('updated')
    expect(imported.capture.id).toBe('local-import-1')
    expect(imported.capture).toMatchObject({
      status: 'confirmed',
      reviewedAt: '2026-08-01T05:00:00Z',
      publishedAt: '2026-08-01T05:01:00Z',
    })
    expect(imported.capture.groups[0].factions).toEqual(existing.groups[0].factions)
    expect(imported.capture.groups[0].alliances[0]).toMatchObject({
      score: 1, weeklyPoints: 1, finalRank: 12,
    })
    expect(imported.capture.groups[0].alliances[11]).toMatchObject({
      score: 12, weeklyPoints: 12, finalRank: 1,
    })
    expect(imported.settledGroupCount).toBe(1)
  })

  it('appends only missing non-conflicting rows while preserving review, publication, and factions', () => {
    const partial = localImportFixture() as {
      capture: { groups: Array<{ alliances: Array<Record<string, unknown>> }> }
    }
    partial.capture.groups[0].alliances.splice(10, 2)
    const first = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      partial,
      { id: 'partial-group' },
    )
    const existing = first.store.captures[0]
    existing.status = 'confirmed'
    existing.reviewedAt = '2026-08-01T05:00:00Z'
    existing.publishedAt = '2026-08-01T05:01:00Z'
    existing.groups[0].factions = [{
      label: '青龙阵营',
      unionIds: [existing.groups[0].alliances[0].unionId],
      neutral: false,
    }]
    const originalFirstRow = { ...existing.groups[0].alliances[0] }

    const complete = localImportFixture() as {
      capture: { groups: Array<{ alliances: Array<Record<string, unknown>> }> }
    }
    complete.capture.groups[0].alliances[0].name = '不应覆盖的旧名称'
    complete.capture.groups[0].alliances[0].leaderName = '不应覆盖的旧盟主'
    const imported = importJiuyouLocalPackage(first.store, complete, { id: 'complete-group' })

    expect(imported.status).toBe('updated')
    expect(imported.capture.groups[0].alliances).toHaveLength(12)
    expect(imported.capture.groups[0].alliances[0]).toMatchObject(originalFirstRow)
    expect(imported.capture.groups[0].alliances.slice(-2).map((row) => row.unionId)).toEqual([
      '3100010011',
      '3100010012',
    ])
    expect(imported.capture).toMatchObject({
      status: 'confirmed',
      reviewedAt: '2026-08-01T05:00:00Z',
      publishedAt: '2026-08-01T05:01:00Z',
    })
    expect(imported.capture.groups[0].factions).toEqual(existing.groups[0].factions)
    expect(imported.settledGroupCount).toBe(0)
  })

  it('keeps old rows when a duplicate import has a union or seed-rank conflict', () => {
    const partial = localImportFixture() as {
      capture: { groups: Array<{ alliances: Array<Record<string, unknown>> }> }
    }
    partial.capture.groups[0].alliances.splice(10, 2)
    const first = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      partial,
      { id: 'conflict-group' },
    )
    const incoming = localImportFixture() as {
      capture: { groups: Array<{ alliances: Array<Record<string, unknown>> }> }
    }
    // Existing u-1 is presented with a new seed rank: do not move or replace it.
    incoming.capture.groups[0].alliances = [
      incoming.capture.groups[0].alliances[0],
      ...incoming.capture.groups[0].alliances.slice(1, 10),
    ]
    incoming.capture.groups[0].alliances[0].seedRank = 11
    incoming.capture.groups[0].alliances[0].unionId = '3100010001'
    // A new union claims an existing seed rank: do not append it.
    incoming.capture.groups[0].alliances[0] = {
      ...incoming.capture.groups[0].alliances[0],
      seedRank: 11,
      unionId: '3100010001',
      score: 99,
      overallRank: 99,
    }
    incoming.capture.groups[0].alliances.push({
      seedRank: 1,
      unionId: '3100019999',
      name: '占用旧种子位的新妖盟',
      leaderName: '盟主',
      power: '1',
      score: 0,
      overallRank: null,
    })

    const imported = importJiuyouLocalPackage(first.store, incoming, { id: 'conflict-group-refresh' })

    expect(imported.capture.groups[0].alliances).toHaveLength(10)
    expect(imported.capture.groups[0].alliances.find((row) => row.seedRank === 1)?.unionId).toBe('3100010001')
    expect(imported.capture.groups[0].alliances.find((row) => row.unionId === '3100010001')).toMatchObject({
      seedRank: 1,
      score: 0,
      overallRank: 1,
    })
    expect(imported.capture.groups[0].alliances.some((row) => row.unionId === '3100019999')).toBe(false)
    expect(imported.settledGroupCount).toBe(0)
  })

  it('does not settle an ordinary-week duplicate from its overall-rank permutation', () => {
    const initial = localImportFixture({ weekIndex: 2, createdAt: '2026-08-08T04:30:00Z' }) as {
      capture: { groups: Array<{ alliances: Array<Record<string, unknown>> }> }
    }
    initial.capture.groups[0].alliances.forEach((row) => { row.overallRank = null })
    const first = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      initial,
      { id: 'duplicate-direct-base' },
    )
    const result = localImportFixture({
      weekIndex: 2,
      resultWeekIndex: 2,
      createdAt: '2026-08-08T05:30:00Z',
      scores: Array.from({ length: 12 }, () => 0),
    })

    const imported = importJiuyouLocalPackage(first.store, result, { id: 'duplicate-direct-result' })

    expect(imported.status).toBe('updated')
    expect(imported.settledGroupCount).toBe(0)
    expect(imported.capture.groups[0].alliances.every((row) => row.finalRank == null)).toBe(true)
    expect(imported.capture.groups[0].alliances.every((row) => row.weeklyPoints == null)).toBe(true)
  })

  it('does not settle a duplicate group when its incoming ranks are incomplete', () => {
    const initial = localImportFixture({ weekIndex: 2, createdAt: '2026-08-08T04:30:00Z' }) as {
      capture: { groups: Array<{ alliances: Array<Record<string, unknown>> }> }
    }
    initial.capture.groups[0].alliances.splice(11, 1)
    const first = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      initial,
      { id: 'duplicate-incomplete-base' },
    )
    const result = localImportFixture({
      weekIndex: 2,
      resultWeekIndex: 2,
      createdAt: '2026-08-08T05:30:00Z',
      scores: Array.from({ length: 12 }, () => 0),
    }) as {
      capture: { groups: Array<{ alliances: Array<Record<string, unknown>> }> }
    }
    result.capture.groups[0].alliances[11].overallRank = 11

    const imported = importJiuyouLocalPackage(first.store, result, { id: 'duplicate-incomplete-result' })

    expect(imported.capture.groups[0].alliances).toHaveLength(12)
    expect(imported.settledGroupCount).toBe(0)
    expect(imported.capture.groups[0].alliances.every((row) => row.finalRank == null)).toBe(true)
  })

  it('does not apply direct ranks from a later capture week to an earlier result week', () => {
    const first = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      localImportFixture({ weekIndex: 2, createdAt: '2026-08-08T04:30:00Z' }),
      { id: 'cross-week-base' },
    )
    const later = localImportFixture({
      weekIndex: 3,
      resultWeekIndex: 2,
      createdAt: '2026-08-15T04:30:00Z',
      scores: Array.from({ length: 12 }, () => 0),
    })

    const imported = importJiuyouLocalPackage(first.store, later, { id: 'cross-week-result' })

    expect(imported.status).toBe('created')
    expect(imported.settledGroupCount).toBe(0)
    expect(imported.store.captures.find((capture) => capture.id === 'cross-week-base')?.groups[0].alliances
      .every((row) => row.finalRank == null)).toBe(true)
  })

  it('uses a later local score snapshot to settle the preceding weekly group', () => {
    const first = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      localImportFixture(),
      { id: 'week-one' },
    )
    const next = localImportFixture({
      scores: Array.from({ length: 12 }, (_, index) => index + 1),
      resultWeekIndex: 1,
    }) as { capture: Record<string, unknown> }
    next.capture.weekIndex = 2
    next.capture.createdAt = '2026-08-08T04:30:00Z'
    next.capture.primaryGroupId = 100101
    const group = next.capture.groups as Array<Record<string, unknown>>
    group[0].groupId = 100101

    const imported = importJiuyouLocalPackage(first.store, next, { id: 'week-two' })
    const settled = imported.store.captures.find((capture) => capture.id === 'week-one')

    expect(imported.status).toBe('created')
    expect(imported.settledGroupCount).toBe(1)
    expect(settled?.groups[0].alliances.map((row) => row.weeklyPoints)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    )
  })

  it('settles a first second-week post-match import against previous-week scores', () => {
    const baseline = localImportFixture({ scores: Array(12).fill(10), resultWeekIndex: 1 })
    baseline.capture.groups[0].alliances.forEach((row, index) => { row.overallRank = index + 20 })
    const first = importJiuyouLocalPackage({ version: 1, captures: [] }, baseline, { id: 'baseline' })
    const incoming = localImportFixture({
      weekIndex: 2, resultWeekIndex: 2, createdAt: '2026-08-08T14:00:00Z',
      scores: Array.from({ length: 12 }, (_, index) => 11 + index),
    })
    incoming.capture.groups[0].alliances.forEach((row, index) => { row.overallRank = index + 20 })
    const imported = importJiuyouLocalPackage(first.store, incoming, { id: 'post-match' })
    expect(imported.settledGroupCount).toBe(1)
    expect(imported.capture.groups[0].alliances.map((row) => row.weeklyPoints)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    )
    const again = importJiuyouLocalPackage(imported.store, incoming, { id: 'repeat' })
    expect(again.status).toBe('duplicate')
    expect(again.capture.groups[0].alliances.map((row) => row.finalRank)).toEqual(
      Array.from({ length: 12 }, (_, index) => 12 - index),
    )
  })

  it('settles every returned member of an underfilled group from a unique score-delta subset', () => {
    const baseline = localImportFixture({ scores: Array(12).fill(10), resultWeekIndex: 1 })
    baseline.capture.groups[0].alliances.forEach((row, index) => { row.overallRank = index + 20 })
    const first = importJiuyouLocalPackage({ version: 1, captures: [] }, baseline, { id: 'partial-baseline' })
    const incoming = localImportFixture({
      weekIndex: 2,
      resultWeekIndex: 2,
      createdAt: '2026-08-08T14:00:00Z',
      scores: Array.from({ length: 12 }, (_, index) => 11 + index),
    })
    incoming.capture.groups[0].alliances.pop()
    incoming.capture.groups[0].alliances.forEach((row, index) => { row.overallRank = index + 20 })

    const imported = importJiuyouLocalPackage(first.store, incoming, { id: 'partial-post-match' })

    expect(imported.settledGroupCount).toBe(1)
    expect(imported.capture.groups[0].alliances).toHaveLength(11)
    expect(imported.capture.groups[0].alliances.map((row) => row.weeklyPoints)).toEqual(
      Array.from({ length: 11 }, (_, index) => index + 1),
    )
    expect(imported.capture.groups[0].alliances.map((row) => row.finalRank)).toEqual(
      Array.from({ length: 11 }, (_, index) => 12 - index),
    )
    const result = buildJiuyouPublicView([
      publishJiuyouCapture(confirmJiuyouCapture(imported.capture, '2026-08-08T14:05:00Z'), '2026-08-08T14:10:00Z'),
    ]).rows[0].groups[0]
    expect(result.resultAvailable).toBe(true)
    expect(result.settled).toBe(true)
  })

  it('uses the pre-merge baseline when importing a second-week result into a pre-match capture', () => {
    const before = localImportFixture({
      weekIndex: 2, resultWeekIndex: 1, createdAt: '2026-08-08T04:00:00Z', scores: Array(12).fill(10),
    })
    before.capture.groups[0].alliances.forEach((row, index) => { row.overallRank = index + 20 })
    const first = importJiuyouLocalPackage({ version: 1, captures: [] }, before, { id: 'pre-match' })
    const incoming = localImportFixture({
      weekIndex: 2, resultWeekIndex: 2, createdAt: '2026-08-08T14:00:00Z',
      scores: Array.from({ length: 12 }, (_, index) => 11 + index),
    })
    incoming.capture.groups[0].alliances.forEach((row, index) => { row.overallRank = index + 20 })
    const imported = importJiuyouLocalPackage(first.store, incoming, { id: 'refresh' })
    expect(imported.settledGroupCount).toBe(1)
    expect(imported.capture.resultWeekIndex).toBe(2)
    expect(imported.capture.groups[0].alliances.map((row) => row.weeklyPoints)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    )
  })

  it('settles an ordinary week directly from group rank and city score without a score baseline', () => {
    const incoming = localImportFixture({
      weekIndex: 2, resultWeekIndex: 2, createdAt: '2026-08-08T14:00:00Z',
      scores: Array(12).fill(0),
    }) as unknown as { capture: { groups: Array<{ alliances: Array<Record<string, unknown>> }> } }
    incoming.capture.groups[0].alliances.forEach((row, index) => {
      row.score = null
      row.overallRank = null
      row.groupRank = 12 - index
      row.cityScore = index * 10
    })
    const imported = importJiuyouLocalPackage({ version: 1, captures: [] }, incoming, { id: 'direct-rank' })

    expect(imported.settledGroupCount).toBe(1)
    const rows = imported.capture.groups[0].alliances
    expect(rows.map((row) => row.groupRank)).toEqual(Array.from({ length: 12 }, (_, index) => 12 - index))
    expect(rows.map((row) => row.cityScore)).toEqual(Array.from({ length: 12 }, (_, index) => index * 10))
    expect(rows.map((row) => row.finalRank)).toEqual(Array.from({ length: 12 }, (_, index) => 12 - index))
    expect(rows.map((row) => row.weeklyPoints)).toEqual(Array.from({ length: 12 }, (_, index) => index + 1))
    expect(rows.every((row) => row.settlementBaselineScore === undefined)).toBe(true)

    // A stored capture without persisted finalRank/weeklyPoints is rebuilt
    // from the same within-group placement evidence.
    const stored = normalizeJiuyouCaptureStore({ version: 1, captures: [imported.capture] })
    expect(stored.captures[0].groups[0].alliances.map((row) => row.finalRank)).toEqual(
      Array.from({ length: 12 }, (_, index) => 12 - index),
    )
    expect(stored.captures[0].groups[0].alliances.map((row) => row.weeklyPoints)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    )
  })

  it('rejects an invalid group rank or negative city score in an imported package', () => {
    const badRank = localImportFixture() as { capture: { groups: Array<{ alliances: Array<Record<string, unknown>> }> } }
    badRank.capture.groups[0].alliances[0].groupRank = 13
    expect(() => importJiuyouLocalPackage({ version: 1, captures: [] }, badRank, { id: 'bad-rank' }))
      .toThrow('组内名次')

    const badScore = localImportFixture() as { capture: { groups: Array<{ alliances: Array<Record<string, unknown>> }> } }
    badScore.capture.groups[0].alliances[0].cityScore = -1
    expect(() => importJiuyouLocalPackage({ version: 1, captures: [] }, badScore, { id: 'bad-score' }))
      .toThrow('组内分数')
  })

  it('merges reordered members of the same group by union id without replacing reviewed seats', () => {
    const baseline = localImportFixture({ scores: Array(12).fill(10), resultWeekIndex: 1 })
    baseline.capture.groups[0].alliances.forEach((row, index) => { row.overallRank = index + 20 })
    const first = importJiuyouLocalPackage({ version: 1, captures: [] }, baseline, { id: 'previous-week' })
    const before = localImportFixture({
      weekIndex: 2, resultWeekIndex: 1, createdAt: '2026-08-08T04:00:00Z', scores: Array(12).fill(10),
    })
    before.capture.groups[0].alliances.forEach((row, index) => { row.overallRank = index + 20 })
    const saved = importJiuyouLocalPackage(first.store, before, { id: 'reviewed-group' })
    saved.capture.status = 'confirmed'
    saved.capture.publishedAt = '2026-08-08T05:00:00Z'
    saved.capture.groups[0].factions = [{ label: 'fixture', neutral: false, unionIds: [before.capture.groups[0].alliances[0].unionId] }]
    const incoming = localImportFixture({
      weekIndex: 2, resultWeekIndex: 2, createdAt: '2026-08-08T14:00:00Z',
      scores: Array.from({ length: 12 }, (_, index) => 11 + index),
    })
    incoming.capture.groups[0].alliances.forEach((row, index) => {
      row.seedRank = 12 - index
      row.overallRank = index + 20
    })
    const imported = importJiuyouLocalPackage(saved.store, incoming, { id: 'reordered' })
    expect(imported.scoreUpdateCount).toBe(12)
    expect(imported.settledGroupCount).toBe(1)
    expect(imported.capture.groups[0].alliances.map((row) => row.seedRank)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1))
    expect(imported.capture.groups[0].alliances.map((row) => row.weeklyPoints)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1))
    expect(imported.capture.status).toBe('confirmed')
    expect(imported.capture.publishedAt).toBe('2026-08-08T05:00:00Z')
    expect(imported.capture.groups[0].factions).toEqual(saved.capture.groups[0].factions)
    const repeat = importJiuyouLocalPackage(imported.store, incoming, { id: 'repeat-reordered' })
    expect(repeat.status).toBe('duplicate')
  })

  it('rejects account or session-shaped fields instead of accepting a raw collector state file', () => {
    for (const field of ['accountId', 'settlementAccountIds']) {
      const packageWithAccount = localImportFixture() as { capture: Record<string, unknown> }
      packageWithAccount.capture[field] = field === 'accountId' ? 'must-not-upload' : ['must-not-upload']
      expect(() => importJiuyouLocalPackage(
        { version: 1, captures: [] },
        packageWithAccount,
        { id: `local-import-${field}` },
      )).toThrow('包含不允许的字段')
    }
  })

  it('normalizes private settlement source metadata without changing the original account id', () => {
    const normalized = normalizeJiuyouCaptureStore({
      version: 1,
      captures: [{
        ...captureFixture(),
        accountId: 'legacy-account',
        settlementAccountIds: ['  pool-new  ', 'pool-new', '', 'pool-old', 'x'.repeat(129), 4],
      }],
    }).captures[0]
    expect(normalized).toMatchObject({
      accountId: 'legacy-account',
      settlementAccountIds: ['pool-new', 'pool-old'],
    })
  })
})

describe('jiuyou result projection', () => {
  function divineGroup(): JiuyouCapture['groups'][number] {
    return {
      gameType: 2,
      groupId: 100001,
      groupLabel: '神威A',
      tier: 'divine',
      alliances: Array.from({ length: 12 }, (_, index) => ({
        seedRank: index + 1,
        unionId: `u-${index + 1}`,
        name: `妖盟${index + 1}`,
        leaderName: `盟主${index + 1}`,
        power: String(index + 1),
        score: null,
        overallRank: null,
      })),
    }
  }

  it('projects faction labels without exposing alliance identifiers', () => {
    const capture = {
      ...captureFixture(),
      status: 'confirmed' as const,
      publishedAt: '2026-08-07T00:00:00Z',
      groups: [{
        ...divineGroup(),
        factions: [
          { label: '青龙阵营', unionIds: ['u-1', 'u-2'], neutral: false },
          { label: '中立观察', unionIds: ['u-3'], neutral: true },
        ],
      }],
    }
    const projected = buildJiuyouPublicCapture([capture], { eventMonth: '2026-08', weekIndex: 2 })

    expect(projected?.groups[0].factions).toEqual([
      { label: '青龙阵营', allianceCount: 2, neutral: false },
      { label: '中立观察', allianceCount: 1, neutral: true },
    ])
    expect(projected?.groups[0].alliances.find((alliance) => alliance.name === '妖盟1')).toMatchObject({
      name: '妖盟1', factionLabel: '青龙阵营', factionNeutral: false,
    })
    expect(projected?.groups[0].alliances.find((alliance) => alliance.name === '妖盟3')).toMatchObject({
      name: '妖盟3', factionLabel: '中立观察', factionNeutral: true,
    })
    expect(JSON.stringify(projected)).not.toContain('unionId')
    expect(JSON.stringify(projected)).not.toContain('u-1')
  })

  it('deep-normalizes legacy captures and keeps decimal power as a string', () => {
    const store = normalizeJiuyouCaptureStore({
      version: 1,
      captures: [{
        id: 'legacy',
        eventMonth: '2026-08',
        weekIndex: '2',
        zone: 9,
        half: 'upper',
        primaryGameType: 7,
        groups: [{
          gameType: 2,
          groupId: 100001,
          groupLabel: '神威A',
          tier: 'divine',
          alliances: [{
            unionId: 'u-1',
            seedRank: '1',
            power: '00042',
            finalRank: '2',
            weeklyPoints: 12,
          }],
        }],
      }],
    })
    const alliance = store.captures[0].groups[0].alliances[0]
    expect(store.captures[0].weekIndex).toBe(2)
    expect(store.captures[0]).toMatchObject({ detectedZone: 1, detectedHalf: 'upper' })
    expect(alliance.power).toBe('42')
    expect(alliance.finalRank).toBeNull()
    expect(alliance.weeklyPoints).toBeNull()
  })

  it('corrects legacy week numbers from the China-time capture date', () => {
    const store = normalizeJiuyouCaptureStore({
      version: 1,
      captures: [{
        ...captureFixture(),
        weekIndex: 2,
        createdAt: '2026-08-05T12:00:00Z',
      }],
    })
    expect(store.captures[0].weekIndex).toBe(1)
  })

  it('strictly infers first-week group results from unique 1-12 scores', () => {
    const group = divineGroup()
    group.tier = 'elite'
    group.gameType = 1
    group.groupLabel = '精锐A'
    group.alliances = group.alliances.map((alliance, index) => ({
      ...alliance,
      score: index + 1,
    }))
    const store = normalizeJiuyouCaptureStore({
      version: 1,
      captures: [{
        ...captureFixture(),
        weekIndex: 2,
        resultWeekIndex: 1,
        createdAt: '2026-08-05T12:00:00Z',
        groups: [group],
      }],
    })
    expect(store.captures[0].weekIndex).toBe(1)
    expect(store.captures[0].groups[0].alliances[0]).toMatchObject({ weeklyPoints: 1, finalRank: 12 })
    expect(store.captures[0].groups[0].alliances[11]).toMatchObject({ weeklyPoints: 12, finalRank: 1 })
  })

  it('infers first-week results for every returned alliance in a short group', () => {
    const group = divineGroup()
    group.tier = 'divine'
    group.gameType = 2
    group.alliances = group.alliances.slice(0, 3).map((alliance, index) => ({
      ...alliance,
      score: [1, null, 12][index],
      weeklyPoints: null,
      finalRank: null,
    }))
    const store = normalizeJiuyouCaptureStore({
      version: 1,
      captures: [{
        ...captureFixture(),
        weekIndex: 1,
        resultWeekIndex: 1,
        hasSettledScores: false,
        createdAt: '2026-08-05T12:00:00Z',
        groups: [group],
      }],
    })

    expect(store.captures[0].groups[0].alliances.map((alliance) => alliance.weeklyPoints)).toEqual([1, null, 12])
    expect(store.captures[0].groups[0].alliances.map((alliance) => alliance.finalRank)).toEqual([12, null, 1])
  })

  it.each([11, 12])('exposes known elite first-week results without inventing missing results (%i rows)', (size) => {
    const group = divineGroup()
    group.tier = 'elite'
    group.gameType = 1
    group.groupLabel = '精锐G'
    group.alliances = group.alliances.slice(0, size).map((row, index) => ({
      ...row, score: index < 11 ? 12 - index : null, finalRank: null, weeklyPoints: null,
    }))
    const store = normalizeJiuyouCaptureStore({ captures: [{
      ...captureFixture(), status: 'confirmed', publishedAt: '2026-08-05T12:00:00Z', weekIndex: 1, resultWeekIndex: 1,
      createdAt: '2026-08-05T12:00:00Z', groups: [group],
    }] })
    const result = buildJiuyouPublicView(store.captures).rows[0].groups[0]
    expect(result.resultAvailable).toBe(true)
    if (size === 11) expect(result.settled).toBe(true)
    else expect(result.settled).not.toBe(true)
    expect(result.alliances.find((row) => row.name === group.alliances[0].name)).toMatchObject({ finalRank: 1, weeklyPoints: 12 })
    if (size === 12) {
      const missing = result.alliances.find((row) => row.name === group.alliances[11].name)!
      expect(missing.finalRank).toBeUndefined()
      expect(missing.weeklyPoints).toBeUndefined()
    }
  })

  it('does not expose elite pre-match scores as results', () => {
    const group = divineGroup()
    group.tier = 'elite'
    group.gameType = 1
    group.alliances = group.alliances.slice(0, 11).map((row, index) => ({ ...row, score: 12 - index }))
    const store = normalizeJiuyouCaptureStore({ captures: [{
      ...captureFixture(), status: 'confirmed', publishedAt: '2026-08-01T04:00:00Z', weekIndex: 1, resultWeekIndex: 0,
      createdAt: '2026-08-01T04:00:00Z', groups: [group],
    }] })
    expect(buildJiuyouPublicView(store.captures).rows[0].groups[0].resultAvailable).not.toBe(true)
  })

  it('exposes same-week raw divine results when group placement cannot be derived', () => {
    const group = divineGroup()
    group.alliances = group.alliances.map((row, index) => ({
      ...row,
      power: String(1000 - index),
      score: 20 - index,
      overallRank: 20 + index,
      finalRank: null,
      weeklyPoints: null,
    }))
    const store = normalizeJiuyouCaptureStore({ captures: [{
      ...captureFixture(),
      status: 'confirmed',
      publishedAt: '2026-08-08T12:00:00Z',
      weekIndex: 2,
      resultWeekIndex: 2,
      createdAt: '2026-08-08T12:00:00Z',
      hasSettledScores: true,
      groups: [group],
    }] })

    const result = buildJiuyouPublicView(store.captures).rows[0].groups[0]

    expect(result.resultAvailable).toBe(true)
    expect(result.settled).not.toBe(true)
    expect(result.alliances[0]).toMatchObject({ power: '1000', score: 20, overallRank: 20 })
    expect(result.alliances[0].finalRank).toBeUndefined()
    expect(result.alliances[0].weeklyPoints).toBeUndefined()
  })

  it('keeps historical ordinary-week overall ranks separate from group placement', () => {
    const group = divineGroup()
    group.alliances = group.alliances.map((alliance, index) => ({
      ...alliance,
      overallRank: index + 1,
      score: 100 + index,
    }))
    const store = normalizeJiuyouCaptureStore({
      version: 1,
      captures: [{
        ...captureFixture(),
        weekIndex: 3,
        resultWeekIndex: 3,
        createdAt: '2026-08-15T04:30:00Z',
        hasSettledScores: true,
        groups: [group],
      }],
    })

    expect(store.captures[0].groups[0].alliances.map((row) => row.overallRank)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    )
    expect(store.captures[0].groups[0].alliances.every((row) => row.finalRank == null)).toBe(true)
    expect(store.captures[0].groups[0].alliances.every((row) => row.weeklyPoints == null)).toBe(true)
  })

  it('discards stale ordinary-week settlement fields without a valid score delta', () => {
    const baselineGroup = divineGroup()
    baselineGroup.alliances = baselineGroup.alliances.map((row) => ({ ...row, score: 100 }))
    const resultGroup = divineGroup()
    resultGroup.alliances = resultGroup.alliances.map((row, index) => ({
      ...row,
      score: 100,
      overallRank: index + 1,
      finalRank: index + 1,
      weeklyPoints: 12 - index,
    }))
    const store = normalizeJiuyouCaptureStore({ captures: [
      {
        ...captureFixture(), id: 'stale-baseline', weekIndex: 1, resultWeekIndex: 1,
        createdAt: '2026-08-01T04:00:00Z', hasSettledScores: true, groups: [baselineGroup],
      },
      {
        ...captureFixture(), id: 'stale-result', weekIndex: 2, resultWeekIndex: 2,
        createdAt: '2026-08-08T12:00:00Z', hasSettledScores: true, groups: [resultGroup],
      },
    ] })
    const result = store.captures.find((capture) => capture.id === 'stale-result')!

    expect(result.groups[0].alliances.map((row) => row.overallRank)).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1),
    )
    expect(result.groups[0].alliances.every((row) => row.finalRank == null)).toBe(true)
    expect(result.groups[0].alliances.every((row) => row.weeklyPoints == null)).toBe(true)
  })

  it('rebuilds a historical short-group settlement from its valid score-delta subset', () => {
    const baselineGroup = divineGroup()
    baselineGroup.alliances = baselineGroup.alliances.map((row) => ({ ...row, score: 100 }))
    const resultGroup = divineGroup()
    resultGroup.alliances = resultGroup.alliances.slice(0, 11).map((row, index) => ({
      ...row,
      score: 102 + index,
      overallRank: 20 + index,
      finalRank: null,
      weeklyPoints: null,
    }))
    const store = normalizeJiuyouCaptureStore({ captures: [
      {
        ...captureFixture(), id: 'partial-baseline', weekIndex: 1, resultWeekIndex: 1,
        createdAt: '2026-08-01T04:00:00Z', hasSettledScores: true, groups: [baselineGroup],
      },
      {
        ...captureFixture(), id: 'partial-result', weekIndex: 2, resultWeekIndex: 2,
        createdAt: '2026-08-08T12:00:00Z', hasSettledScores: true,
        status: 'confirmed', publishedAt: '2026-08-08T12:30:00Z', groups: [resultGroup],
      },
    ] })
    const result = store.captures.find((capture) => capture.id === 'partial-result')!

    expect(result.groups[0].alliances.map((row) => row.weeklyPoints)).toEqual(
      Array.from({ length: 11 }, (_, index) => index + 2),
    )
    expect(result.groups[0].alliances.map((row) => row.finalRank)).toEqual(
      Array.from({ length: 11 }, (_, index) => 11 - index),
    )
    const publicGroup = buildJiuyouPublicView(store.captures).rows[0].groups[0]
    expect(publicGroup.resultAvailable).toBe(true)
    expect(publicGroup.settled).toBe(true)
  })

  it('keeps valid member deltas when one group member has an invalid delta', () => {
    const baselineGroup = divineGroup()
    baselineGroup.alliances = baselineGroup.alliances.map((row) => ({ ...row, score: 100 }))
    const resultGroup = divineGroup()
    resultGroup.alliances = resultGroup.alliances.map((row, index) => ({
      ...row,
      score: index === 0 ? 90 : 101 + index,
      overallRank: 20 + index,
      finalRank: index + 1,
      weeklyPoints: 12 - index,
    }))
    const store = normalizeJiuyouCaptureStore({ captures: [
      {
        ...captureFixture(), id: 'member-subset-baseline', weekIndex: 1, resultWeekIndex: 1,
        createdAt: '2026-08-01T04:00:00Z', hasSettledScores: true, groups: [baselineGroup],
      },
      {
        ...captureFixture(), id: 'member-subset-result', weekIndex: 2, resultWeekIndex: 2,
        createdAt: '2026-08-08T12:00:00Z', hasSettledScores: true, groups: [resultGroup],
      },
    ] })
    const rows = store.captures.find((capture) => capture.id === 'member-subset-result')!
      .groups[0].alliances

    expect(rows[0].weeklyPoints).toBeNull()
    expect(rows[0].finalRank).toBeNull()
    expect(rows.slice(1).map((row) => row.weeklyPoints)).toEqual(
      Array.from({ length: 11 }, (_, index) => index + 2),
    )
    expect(rows.slice(1).map((row) => row.finalRank)).toEqual(
      Array.from({ length: 11 }, (_, index) => 11 - index),
    )
  })

  it('ranks both tiers by latest cumulative score, breaking ties by decimal power', () => {
    const makeCapture = (id: string, weekIndex: number, half: 'upper' | 'lower'): JiuyouCapture => {
      const makeGroup = (tier: 'divine' | 'elite') => ({
        ...divineGroup(),
        gameType: tier === 'divine' ? 2 : 1,
        groupId: tier === 'divine' ? 100001 : 100003,
        groupLabel: tier === 'divine' ? '神威A' : '精锐A',
        tier,
        alliances: divineGroup().alliances.map((alliance, index) => ({
          ...alliance,
          unionId: `${half}-${tier}-${index + 1}`,
          name: `${tier}-${index + 1}`,
          score: 12 - index,
          power: String(100 + index),
        })),
      })
      return {
        ...captureFixture(),
        id,
        weekIndex,
        half,
        createdAt: `2026-08-${String(1 + 7 * (weekIndex - 1)).padStart(2, '0')}T00:00:00Z`,
        status: 'confirmed',
        publishedAt: `2026-08-0${weekIndex}T01:00:00Z`,
        groups: [makeGroup('divine'), makeGroup('elite')],
      }
    }
    const firstUpper = makeCapture('upper-1', 1, 'upper')
    const secondUpper = makeCapture('upper-2', 2, 'upper')
    secondUpper.resultWeekIndex = 2
    firstUpper.groups[1].alliances[11].unionId = 'promoted-away'
    firstUpper.groups[1].alliances[11].name = '已晋级旧精锐'
    secondUpper.groups[1].alliances[11].unionId = 'new-elite'
    secondUpper.groups[1].alliances[11].name = '新精锐'
    for (const group of secondUpper.groups) {
      group.alliances[0].score = 20
      group.alliances[0].power = '900719925474099300000'
      group.alliances[1].score = 20
      group.alliances[1].power = '900719925474099400000'
    }
    const lower = makeCapture('lower-1', 1, 'lower')
    const board = buildJiuyouMonthlyBoard([firstUpper, secondUpper, lower])
    expect(board.eventMonth).toBe('2026-08')
    const upperDivine = board.rows.find((row) => row.half === 'upper' && row.tier === 'divine')
    const upperElite = board.rows.find((row) => row.half === 'upper' && row.tier === 'elite')
    expect(upperDivine?.alliances[0]).toMatchObject({
      name: 'divine-2', monthlyPoints: 20, monthlyRank: 1, qualificationZone: true, qualified: false,
    })
    expect(upperElite?.alliances[0]).toMatchObject({
      name: 'elite-2', monthlyPoints: 20, monthlyRank: 1, qualificationZone: true, qualified: true,
    })
    expect(upperElite?.alliances).toHaveLength(12)
    expect(upperElite?.alliances.some((alliance) => alliance.name === '已晋级旧精锐')).toBe(false)
    expect(upperElite?.alliances.filter((alliance) => alliance.qualified)).toHaveLength(12)
    expect(upperDivine?.alliances.filter((alliance) => alliance.qualificationZone)).toHaveLength(6)
    expect(upperDivine?.alliances.filter((alliance) => alliance.qualified)).toHaveLength(0)
    expect(board.rows.find((row) => row.half === 'lower' && row.tier === 'divine')
      ?.alliances.filter((alliance) => alliance.qualificationZone))
      .toHaveLength(6)
    const finalUpper = makeCapture('upper-4', 4, 'upper')
    finalUpper.resultWeekIndex = 4
    const finalBoard = buildJiuyouMonthlyBoard([firstUpper, secondUpper, finalUpper])
    expect(finalBoard.rows.find((row) => row.half === 'upper' && row.tier === 'divine')
      ?.alliances.filter((alliance) => alliance.qualified)).toHaveLength(6)
    expect(JSON.stringify(board)).not.toMatch(/unionId|gameType|groupId|captureId/)
  })

  it('keeps the last known non-empty scores when a newer same-week capture is partial', () => {
    const capture = (id: string, createdAt: string, values: Array<number | null>): JiuyouCapture => ({
      ...captureFixture(),
      id,
      weekIndex: 2,
      resultWeekIndex: 1,
      createdAt,
      status: 'confirmed',
      publishedAt: createdAt,
      groups: [{
        gameType: 2,
        groupId: 100001,
        groupLabel: '神威A',
        tier: 'divine',
        alliances: values.map((score, index) => ({
          seedRank: index + 1,
          unionId: `partial-${index + 1}`,
          name: `部分采样妖盟${index + 1}`,
          leaderName: `盟主${index + 1}`,
          power: String(100 - index),
          score,
          overallRank: score == null ? null : index + 1,
        })),
      }],
    })
    const full = capture('week-two-complete', '2026-08-08T00:00:00Z', [24, 22])
    const partial = capture('week-two-partial', '2026-08-08T01:00:00Z', [24, null])

    const board = buildJiuyouMonthlyBoard([full, partial], '2026-08')
    const divine = board.rows.find((row) => row.zone === 1 && row.half === 'upper' && row.tier === 'divine')
    expect(divine?.alliances).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: '部分采样妖盟1', monthlyPoints: 24, latestWeekIndex: 2 }),
      expect.objectContaining({ name: '部分采样妖盟2', monthlyPoints: 22, latestWeekIndex: 2 }),
    ]))

    const view = buildJiuyouPublicCapture([full, partial], { eventMonth: '2026-08', weekIndex: 2 })
    expect(view?.groups[0]?.alliances).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: '部分采样妖盟2', score: 22, overallRank: 2 }),
    ]))
    expect(view?.groups[0]?.alliances.find((alliance) => alliance.name === '部分采样妖盟2')).not.toHaveProperty('weeklyPoints')
  })
})

describe('jiuyou group settlement completeness', () => {
  function rankedGroup(memberCount: number): JiuyouCapture['groups'][number] {
    return {
      gameType: 2,
      groupId: 100001,
      groupLabel: '神威G',
      tier: 'divine' as const,
      alliances: Array.from({ length: memberCount }, (_, index) => ({
        seedRank: index + 1,
        unionId: `u-${index + 1}`,
        name: `妖盟${index + 1}`,
        leaderName: `盟主${index + 1}`,
        power: '100',
        score: null,
        overallRank: null,
        finalRank: index + 1,
      })),
    }
  }

  it.each([1, 8, 11, 12])('settles %i fully identified rows without requiring a 12-member group or rank coverage', (memberCount) => {
    expect(isJiuyouGroupSettled(rankedGroup(memberCount))).toBe(true)
  })

  it('does not require consecutive or complete rank coverage for the existing members', () => {
    const sparseRanks = rankedGroup(3)
    sparseRanks.alliances.forEach((alliance, index) => {
      alliance.finalRank = [2, 7, 12][index]
    })
    expect(isJiuyouGroupSettled(sparseRanks)).toBe(true)
  })

  it('keeps empty, incomplete, duplicate-rank, and invalid-membership groups unsettled', () => {
    expect(isJiuyouGroupSettled(rankedGroup(0))).toBe(false)

    const missingRank = rankedGroup(2)
    missingRank.alliances[1].finalRank = null
    expect(isJiuyouGroupSettled(missingRank)).toBe(false)

    const duplicateRank = rankedGroup(2)
    duplicateRank.alliances[1].finalRank = duplicateRank.alliances[0].finalRank
    expect(isJiuyouGroupSettled(duplicateRank)).toBe(false)

    const outOfRangeRank = rankedGroup(1)
    outOfRangeRank.alliances[0].finalRank = 13
    expect(isJiuyouGroupSettled(outOfRangeRank)).toBe(false)

    const missingUnionId = rankedGroup(2)
    missingUnionId.alliances[1].unionId = '  '
    expect(isJiuyouGroupSettled(missingUnionId)).toBe(false)

    const duplicateUnionId = rankedGroup(2)
    duplicateUnionId.alliances[1].unionId = duplicateUnionId.alliances[0].unionId
    expect(isJiuyouGroupSettled(duplicateUnionId)).toBe(false)
  })
})

describe('jiuyou public projection', () => {
  it('publishes only the latest confirmed period and strips protocol identifiers', () => {
    const older = captureFixture()
    older.id = 'older'
    older.eventMonth = '2026-07'
    older.status = 'confirmed'
    older.groups = [{
      gameType: 2,
      groupId: 100001,
      groupLabel: '神威A',
      tier: 'divine',
      alliances: [{
        seedRank: 1,
        unionId: 'secret-old',
        name: '旧妖盟',
        leaderName: '旧盟主',
        power: '10',
        score: 12,
        overallRank: 1,
      }],
    }]
    const latest = captureFixture()
    latest.id = 'latest'
    latest.status = 'confirmed'
    latest.createdAt = '2026-08-05T02:00:00Z'
    latest.groups = [{
      gameType: 2,
      groupId: 100002,
      groupLabel: '神威B',
      tier: 'divine',
      alliances: [{
        seedRank: 2,
        unionId: 'secret-new',
        name: '新妖盟',
        leaderName: '新盟主',
        power: '00042',
        score: 11,
        overallRank: 2,
      }],
    }]

    const view = buildJiuyouPublicView([older, latest])
    expect(view).toEqual({
      eventMonth: '2026-08',
      weekIndex: 2,
      rows: [{
        zone: 1,
        half: 'upper',
        groups: [{
          label: '神威B',
          tier: 'divine',
          alliances: [{
            seedRank: 1,
            name: '新妖盟',
            leaderName: '新盟主',
            power: '42',
            score: 11,
            overallRank: 2,
          }],
        }],
      }],
    })
    const serialized = JSON.stringify(view)
    expect(serialized).not.toMatch(/gameType|groupId|captureId|primaryGameType|primaryGroupId|detectedZone|detectedHalf|unionId|secret-/)
  })

  it('orders the initial public group by decimal-string power and recomputes its ranks', () => {
    const capture = captureFixture()
    capture.status = 'confirmed'
    capture.groups = [{
      gameType: 2,
      groupId: 100001,
      groupLabel: '神威A',
      tier: 'divine',
      alliances: [
        { seedRank: 1, unionId: 'low', name: '低战力', leaderName: '', power: '900', score: null, overallRank: null },
        { seedRank: 3, unionId: 'high', name: '高战力', leaderName: '', power: '100000000000000000000', score: null, overallRank: null },
        { seedRank: 2, unionId: 'mid', name: '中战力', leaderName: '', power: '1000', score: null, overallRank: null },
        { seedRank: 4, unionId: 'mid-2', name: '同战力后位', leaderName: '', power: '1000', score: null, overallRank: null },
      ],
    }]

    const alliances = buildJiuyouPublicView([capture]).rows[0]?.groups[0]?.alliances
    expect(alliances?.map((alliance) => [alliance.seedRank, alliance.name, alliance.power])).toEqual([
      [1, '高战力', '100000000000000000000'],
      [2, '中战力', '1000'],
      [3, '同战力后位', '1000'],
      [4, '低战力', '900'],
    ])
  })

  it('filters the latest public rows by zone, half, and visible group label', () => {
    const upper = captureFixture()
    upper.status = 'confirmed'
    upper.groups = [{
      gameType: 2,
      groupId: 100001,
      groupLabel: '神威A',
      tier: 'divine',
      alliances: [],
    }]
    const lower = {
      ...upper,
      id: 'lower',
      zone: 2,
      half: 'lower' as const,
      groups: [{
        gameType: 4,
        groupId: 100003,
        groupLabel: '神威A',
        tier: 'divine' as const,
        alliances: [],
      }],
    }
    expect(buildJiuyouPublicView([upper, lower], { zone: 2, half: 'lower', group: '神威A' }).rows)
      .toHaveLength(1)
    expect(buildJiuyouPublicView([upper, lower], { group: '不存在' }).rows).toEqual([])
  })

  it('requires publication before returning the client DTO', () => {
    const capture = captureFixture()
    capture.status = 'confirmed'
    capture.publishedAt = '2026-08-05T03:00:00Z'
    capture.settlementAccountIds = ['private-source-id']
    capture.groups = [{
      gameType: 2,
      groupId: 100001,
      groupLabel: '神威A',
      tier: 'divine',
      alliances: [],
    }]
    expect(buildJiuyouPublicCapture([capture])).toEqual({
      eventMonth: '2026-08',
      weekIndex: 2,
      publishedAt: '2026-08-05T03:00:00Z',
      zone: 1,
      half: 'upper',
      groups: [{ key: '神威A', label: '神威A', tier: 'divine', alliances: [] }],
    })
    expect(buildJiuyouPublicCapture([capture])).not.toHaveProperty('settlementAccountIds')
    capture.publishedAt = null
    expect(buildJiuyouPublicCapture([capture])).toBeNull()
  })

  it('adds settlement fields and a resolved guild path without leaking unionId', () => {
    const capture = captureFixture()
    capture.status = 'confirmed'
    capture.publishedAt = '2026-08-05T03:00:00Z'
    const group = {
      gameType: 2,
      groupId: 100001,
      groupLabel: '神威A',
      tier: 'divine' as const,
      alliances: Array.from({ length: 12 }, (_, index) => ({
        seedRank: index + 1,
        unionId: `u-${index + 1}`,
        name: `妖盟${index + 1}`,
        leaderName: `盟主${index + 1}`,
        power: '00042',
        score: 12 - index,
        overallRank: null,
        finalRank: index + 1,
        weeklyPoints: 12 - index,
      })),
    }
    const eliteGroup = {
      ...group,
      gameType: 1,
      groupId: 100003,
      groupLabel: '精锐A',
      tier: 'elite' as const,
      alliances: group.alliances.map((alliance, index) => ({
        ...alliance,
        unionId: `e-${index + 1}`,
      })),
    }
    capture.groups = [group, eliteGroup]
    const result = buildJiuyouPublicCapture([capture], {}, {
      guildPathResolver: (unionId) => `/guild/cross/1/${unionId}`,
    })
    expect(result?.groups.find((item) => item.label === '神威A')).toMatchObject({ settled: true })
    expect(result?.groups.find((item) => item.label === '精锐A'))
      .toMatchObject({ tier: 'elite', settled: true })
    expect(result?.groups.find((item) => item.label === '神威A')?.alliances[0]).toMatchObject({
      finalRank: 1,
      weeklyPoints: 12,
      monthlyPoints: 12,
      monthlyRank: 1,
      qualificationZone: true,
      qualified: false,
      guildPath: '/guild/cross/1/u-1',
    })
    expect(JSON.stringify(result)).not.toMatch(/unionId|gameType|groupId/)
  })

  it('marks a fully resolved short group settled but leaves a missing member result partial', () => {
    const capture = captureFixture()
    capture.status = 'confirmed'
    capture.publishedAt = '2026-08-05T03:00:00Z'
    capture.resultWeekIndex = 2
    capture.groups = [{
      gameType: 2,
      groupId: 100007,
      groupLabel: '神威G',
      tier: 'divine',
      alliances: Array.from({ length: 11 }, (_, index) => ({
        seedRank: index + 1,
        unionId: `u-${index + 1}`,
        name: `妖盟${index + 1}`,
        leaderName: `盟主${index + 1}`,
        power: '100',
        score: 12 - index,
        overallRank: index + 1,
        finalRank: index + 1,
        weeklyPoints: 12 - index,
      })),
    }]

    const complete = buildJiuyouPublicCapture([capture], { eventMonth: '2026-08', weekIndex: 2 })
    expect(complete?.groups[0]).toMatchObject({ settled: true, resultAvailable: true })
    expect(complete?.groups[0].alliances).toHaveLength(11)

    const partial = {
      ...capture,
      id: 'capture-short-partial',
      groups: [{
        ...capture.groups[0],
        alliances: capture.groups[0].alliances.map((alliance, index) => (
          index === 10 ? { ...alliance, finalRank: null } : alliance
        )),
      }],
    }
    const partialProjection = buildJiuyouPublicCapture([partial], { eventMonth: '2026-08', weekIndex: 2 })
    expect(partialProjection?.groups[0]).not.toHaveProperty('settled')
    expect(partialProjection?.groups[0]).toMatchObject({ resultAvailable: true })
  })

  it('exposes any saved weekly settlement result without the aggregate score flag', () => {
    const capture = captureFixture()
    capture.status = 'confirmed'
    capture.publishedAt = '2026-08-05T03:00:00Z'
    capture.hasSettledScores = false
    capture.groups = [{
      gameType: 2,
      groupId: 100009,
      groupLabel: '神威I',
      tier: 'divine',
      alliances: [
        { seedRank: 1, unionId: 'u-1', name: '有结果', leaderName: '', power: '10', score: 120, overallRank: null, finalRank: 9, weeklyPoints: 4 },
        { seedRank: 2, unionId: 'u-2', name: '无结果甲', leaderName: '', power: '9', score: 118, overallRank: null, finalRank: null, weeklyPoints: null },
        { seedRank: 3, unionId: 'u-3', name: '无结果乙', leaderName: '', power: '8', score: 116, overallRank: null, finalRank: null, weeklyPoints: null },
      ],
    }]

    const result = buildJiuyouPublicCapture([capture], { eventMonth: '2026-08', weekIndex: 2 })

    expect(result?.groups[0].alliances).toHaveLength(3)
    expect(result?.groups[0]).toMatchObject({ resultAvailable: true })
  })

  it('exposes available final ranks without requiring every listed alliance to have one', () => {
    const capture = captureFixture()
    capture.half = 'final'
    capture.weekIndex = 4
    capture.createdAt = '2026-08-24T01:00:00Z'
    capture.status = 'confirmed'
    capture.publishedAt = '2026-08-24T01:05:00Z'
    capture.groups = [{
      gameType: 3,
      groupId: 1600001,
      groupLabel: '群英A',
      tier: 'elite',
      alliances: [
        { seedRank: 1, unionId: 'u-1', name: '妖盟1', leaderName: '', power: '10', score: null, overallRank: 2, finalRank: 2 },
        { seedRank: 2, unionId: 'u-2', name: '妖盟2', leaderName: '', power: '9', score: null, overallRank: null, finalRank: null },
        { seedRank: 3, unionId: 'u-3', name: '妖盟3', leaderName: '', power: '8', score: null, overallRank: 9, finalRank: 9 },
      ],
    }]

    const result = buildJiuyouPublicCapture([capture], {
      eventMonth: '2026-08', weekIndex: 4, zone: 1, half: 'final',
    })

    expect(result?.groups[0].alliances).toHaveLength(3)
    expect(result?.groups[0].alliances.map((alliance) => alliance.finalRank)).toEqual([2, undefined, 9])
    expect(result?.groups[0]).not.toHaveProperty('settled')
    expect(result?.groups[0]).toMatchObject({ resultAvailable: true })
  })

  it('builds navigation only from published zone and half captures', () => {
    const upper = captureFixture()
    upper.status = 'confirmed'
    upper.publishedAt = '2026-08-05T03:00:00Z'
    upper.groups = [{
      gameType: 2,
      groupId: 100001,
      groupLabel: '神威A',
      tier: 'divine',
      alliances: [],
    }]
    const lower = {
      ...upper,
      id: 'capture-2',
      zone: 3,
      half: 'lower' as const,
      groups: [{
        gameType: 11,
        groupId: 300001,
        groupLabel: '精锐A',
        tier: 'elite' as const,
        alliances: [],
      }],
    }
    const unpublished = { ...upper, id: 'capture-3', zone: 12, publishedAt: null }

    expect(buildJiuyouPublicNavigation([upper, lower, unpublished])).toEqual({
      eventMonth: '2026-08',
      weekIndex: 2,
      periods: [{ eventMonth: '2026-08', weeks: [2] }],
      rows: [
        { zone: 1, half: 'upper', groups: [{ key: '神威A', label: '神威A', tier: 'divine' }] },
        { zone: 3, half: 'lower', groups: [{ key: '精锐A', label: '精锐A', tier: 'elite' }] },
      ],
    })
  })

  it('accepts an explicitly marked final package while retaining its detected split half', () => {
    const finalImport = localImportFixture({
      weekIndex: 4,
      resultWeekIndex: 0,
      createdAt: '2026-08-22T04:30:00Z',
    })
    finalImport.capture.half = 'final'
    finalImport.capture.detectedHalf = 'lower'
    finalImport.capture.primaryGameType = 4
    finalImport.capture.primaryGroupId = 1600001
    finalImport.capture.groups[0].gameType = 4
    finalImport.capture.groups[0].groupId = 1600001
    finalImport.capture.groups[0].tier = 'divine'

    const imported = importJiuyouLocalPackage(
      { version: 1, captures: [] },
      finalImport,
      { id: 'local-import-explicit-final' },
    )

    expect(imported.capture).toMatchObject({ half: 'final', detectedHalf: 'lower', zone: 1 })
  })

  it('keeps a manually classified final as one no-half public period', () => {
    const finalCapture = captureFixture()
    finalCapture.id = 'final-capture'
    finalCapture.status = 'confirmed'
    finalCapture.publishedAt = '2026-08-22T03:00:00Z'
    finalCapture.weekIndex = 4
    finalCapture.groups = [{
      gameType: 4,
      groupId: 200001,
      groupLabel: '巅峰对决',
      tier: 'divine',
      alliances: [],
    }]

    const classified = applyJiuyouClassification(finalCapture, { zone: 1, half: 'final' as never })
    expect(classified).toMatchObject({
      zone: 1,
      half: 'final',
      detectedZone: 1,
      detectedHalf: 'upper',
    })

    const published = publishJiuyouCapture(
      confirmJiuyouCapture(classified, '2026-08-22T03:05:00Z'),
      '2026-08-22T03:10:00Z',
    )
    expect(buildJiuyouPublicNavigation([published], { eventMonth: '2026-08', weekIndex: 4 })).toEqual({
      eventMonth: '2026-08',
      weekIndex: 4,
      periods: [{ eventMonth: '2026-08', weeks: [4], finalWeeks: [4] }],
      rows: [{
        zone: 1,
        half: 'final',
        groups: [{ key: '巅峰对决', label: '巅峰对决', tier: 'divine' }],
      }],
    })
    expect(buildJiuyouPublicCapture([published], {
      eventMonth: '2026-08',
      weekIndex: 4,
      zone: 1,
      half: 'final' as never,
    })).toMatchObject({
      eventMonth: '2026-08',
      weekIndex: 4,
      zone: 1,
      half: 'final',
    })
  })

  it('normalizes a group-type final outside the Sunday capture window without changing its detected half', () => {
    const finalCapture = captureFixture()
    finalCapture.createdAt = '2026-08-22T03:00:00Z'
    finalCapture.weekIndex = 4
    finalCapture.half = 'lower'
    finalCapture.detectedHalf = 'lower'
    finalCapture.primaryGameType = 3
    finalCapture.primaryGroupId = 200001
    finalCapture.groups = [{
      gameType: 3,
      groupId: 200001,
      groupLabel: '群英对决A',
      tier: 'elite',
      alliances: [],
    }]

    expect(normalizeJiuyouCaptureStore({ version: 1, captures: [finalCapture] }).captures[0]).toMatchObject({
      half: 'final',
      detectedHalf: 'lower',
    })
  })

  it('keeps every final group when the same final scope is imported in separate captures', () => {
    const elite = captureFixture()
    elite.id = 'final-elite'
    elite.createdAt = '2026-08-23T01:00:00Z'
    elite.status = 'confirmed'
    elite.publishedAt = '2026-08-23T01:05:00Z'
    elite.weekIndex = 4
    elite.half = 'final'
    elite.groups = [{
      gameType: 3,
      groupId: 100001,
      groupLabel: '群英对决A',
      tier: 'elite',
      alliances: [],
    }]

    const divine = {
      ...elite,
      id: 'final-divine',
      createdAt: '2026-08-23T02:00:00Z',
      publishedAt: '2026-08-23T02:05:00Z',
      primaryGameType: 4,
      groups: [{
        gameType: 4,
        groupId: 100001,
        groupLabel: '巅峰对决',
        tier: 'divine' as const,
        alliances: [],
      }],
    }

    const navigation = buildJiuyouPublicNavigation([elite, divine], {
      eventMonth: '2026-08',
      weekIndex: 4,
    })
    expect(navigation.rows).toEqual([{
      zone: 1,
      half: 'final',
      groups: [
        { key: '巅峰对决', label: '巅峰对决', tier: 'divine' },
        { key: '群英对决A', label: '群英对决A', tier: 'elite' },
      ],
    }])
    expect(buildJiuyouPublicCapture([elite, divine], {
      eventMonth: '2026-08',
      weekIndex: 4,
      zone: 1,
      half: 'final',
    })?.groups.map((group) => group.label)).toEqual(['巅峰对决', '群英对决A'])
  })

  it('lists published months and weeks while selecting an exact public period', () => {
    const augustWeekOne = captureFixture()
    augustWeekOne.id = 'august-week-one'
    augustWeekOne.status = 'confirmed'
    augustWeekOne.publishedAt = '2026-08-01T03:00:00Z'
    augustWeekOne.weekIndex = 1
    augustWeekOne.groups = [{
      gameType: 2,
      groupId: 100001,
      groupLabel: '神威A',
      tier: 'divine',
      alliances: [],
    }]

    const augustWeekTwo = captureFixture()
    augustWeekTwo.id = 'august-week-two'
    augustWeekTwo.status = 'confirmed'
    augustWeekTwo.publishedAt = '2026-08-08T03:00:00Z'
    augustWeekTwo.weekIndex = 2
    augustWeekTwo.groups = [{
      gameType: 2,
      groupId: 100002,
      groupLabel: '神威B',
      tier: 'divine',
      alliances: [],
    }]

    const july = captureFixture()
    july.id = 'july-week-four'
    july.status = 'confirmed'
    july.publishedAt = '2026-07-25T03:00:00Z'
    july.eventMonth = '2026-07'
    july.weekIndex = 4
    july.groups = [{
      gameType: 2,
      groupId: 100004,
      groupLabel: '神威D',
      tier: 'divine',
      alliances: [],
    }]

    const unpublished = captureFixture()
    unpublished.id = 'unpublished-week-three'
    unpublished.status = 'confirmed'
    unpublished.publishedAt = null
    unpublished.weekIndex = 3

    const captures = [augustWeekOne, augustWeekTwo, july, unpublished]
    expect(buildJiuyouPublicNavigation(captures, {
      eventMonth: '2026-08',
      weekIndex: 1,
    })).toEqual({
      eventMonth: '2026-08',
      weekIndex: 1,
      periods: [
        { eventMonth: '2026-08', weeks: [1, 2] },
        { eventMonth: '2026-07', weeks: [4] },
      ],
      rows: [{
        zone: 1,
        half: 'upper',
        groups: [{ key: '神威A', label: '神威A', tier: 'divine' }],
      }],
    })
    expect(buildJiuyouPublicCapture(captures, {
      eventMonth: '2026-08',
      weekIndex: 1,
    })).toMatchObject({ eventMonth: '2026-08', weekIndex: 1 })
  })

  it('revokes publication without discarding the reviewed capture', () => {
    const capture = captureFixture()
    capture.status = 'confirmed'
    capture.publishedAt = '2026-08-05T03:00:00Z'
    expect(revokeJiuyouPublication(capture)).toMatchObject({
      status: 'confirmed',
      publishedAt: null,
    })
    expect(() => revokeJiuyouPublication({ ...capture, publishedAt: null })).toThrow('当前未发布')
  })
})

describe('jiuyou account selector projection', () => {
  it('masks credentials, marks duplicate or incomplete rows, and sorts stably', () => {
    const rows = buildJiuyouAccountOptions([
      {
        accountId: 'acct-b',
        regionId: 2,
        crossServerName: '跨服二',
        serverRange: '200001-200099',
        account: 'player-b',
        password: 'pw-b',
      },
      {
        accountId: 'acct-a',
        regionId: 1,
        crossServerName: '跨服一',
        serverRange: '100001-100099',
        account: 'player-a',
        password: 'pw-a',
      },
      {
        accountId: 'acct-a',
        regionId: 1,
        crossServerName: '跨服一',
        serverRange: '100001-100099',
        account: 'player-a-copy',
        password: 'pw-copy',
      },
      {
        accountId: 'acct-missing',
        regionId: 1,
        account: 'player-missing',
        password: '',
      },
    ], [], [
      { id: 1, name: '一', display_name: '跨服一', bid: 100001, eid: 100099 },
      { id: 2, name: '二', display_name: '跨服二', bid: 200001, eid: 200099 },
    ])
    expect(rows.map((row) => row.accountId)).toEqual(['acct-a', 'acct-missing', 'acct-b'])
    expect(rows[0]).toMatchObject({ ready: false, status: 'duplicate_config', maskedAccount: 'pl****-a' })
    expect(rows[1]).toMatchObject({ ready: false, status: 'missing_password' })
    expect(rows[2]).toMatchObject({ ready: true, status: 'ready', maskedAccount: 'pl****-b' })
    const serialized = JSON.stringify(rows)
    expect(serialized).not.toContain('pw-a')
    expect(serialized).not.toContain('player-a')
  })

  it('exposes actual mountain ordering and full-width server IDs for the single-account catalog', () => {
    const rows = buildJiuyouAccountOptions([
      { accountId: 'acct-a', regionId: 9003, serverRange: '7123456-7123499', account: 'fixture-a', password: 'fixture-pw-a' },
      { accountId: 'acct-b', regionId: 9004, serverRange: '8123456-8123499', account: 'fixture-b', password: 'fixture-pw-b' },
    ], [
      { id: 'acct-a', regionId: 9003, serverStart: 7_123_456, serverEnd: 7_123_499 },
      { id: 'acct-b', regionId: 9004, serverStart: 8_123_456, serverEnd: 8_123_499 },
    ], [
      { id: 9003, min_sid: 1, bid: 7_123_456, eid: 7_123_499 },
      { id: 9004, bid: 8_123_456, eid: 8_123_499 },
    ])

    expect(rows.find((row) => row.accountId === 'acct-a')).toMatchObject({ minSid: 1, serverStart: 7_123_456 })
    expect(rows.find((row) => row.accountId === 'acct-b')).toMatchObject({ minSid: null, serverStart: 8_123_456 })
    expect(rows.find((row) => row.accountId === 'acct-b')?.minSid).not.toBe(9004)
    expect(JSON.stringify(rows)).not.toContain('fixture-pw')
  })

  it('marks accounts already used for Jiuyou capture without exposing credentials', () => {
    const rows = buildJiuyouAccountOptions([
      {
        accountId: 'acct-used',
        regionId: 1,
        serverRange: '100001-100099',
        account: 'player-used',
        password: 'secret-used',
      },
      {
        accountId: 'acct-new',
        regionId: 1,
        serverRange: '100001-100099',
        account: 'player-new',
        password: 'secret-new',
      },
    ], [], [{ id: 1, name: '一', bid: 100001, eid: 100099 }], [
      { accountId: 'acct-used', createdAt: '2026-08-05T01:00:00Z' },
      { accountId: 'acct-used', createdAt: '2026-08-06T01:00:00Z' },
    ])
    expect(rows.find((row) => row.accountId === 'acct-used')).toMatchObject({
      captureCount: 2,
      lastCaptureAt: '2026-08-06T01:00:00Z',
    })
    expect(rows.find((row) => row.accountId === 'acct-new')).toMatchObject({
      captureCount: 0,
      lastCaptureAt: null,
    })
    expect(JSON.stringify(rows)).not.toContain('secret-used')
  })

  it('counts only successful task usage and orders by task completion time', () => {
    const rows = buildJiuyouAccountOptions([
      {
        accountId: 'acct-recent',
        regionId: 1,
        serverRange: '100001-100099',
        account: 'player-recent',
        password: 'secret-recent',
      },
      {
        accountId: 'acct-failed',
        regionId: 1,
        serverRange: '100001-100099',
        account: 'player-failed',
        password: 'secret-failed',
      },
    ], [], [{ id: 1, name: '一', bid: 100001, eid: 100099 }], [
      {
        type: 'jiuyou-local-export',
        status: 'success',
        accountId: 'acct-recent',
        createdAt: '2026-08-08T01:00:00Z',
        finishedAt: '2026-08-08T01:02:00Z',
      },
      {
        type: 'jiuyou-local-export',
        status: 'failed',
        accountId: 'acct-failed',
        createdAt: '2026-08-09T01:00:00Z',
        finishedAt: '2026-08-09T01:02:00Z',
      },
      {
        type: 'jiuyou-local-export',
        status: 'success',
        accountId: 'acct-recent',
        createdAt: '2026-08-10T01:00:00Z',
        finishedAt: '2026-08-10T01:03:00Z',
      },
    ])

    expect(rows.find((row) => row.accountId === 'acct-recent')).toMatchObject({
      captureCount: 2,
      lastCaptureAt: '2026-08-10T01:03:00Z',
    })
    expect(rows.find((row) => row.accountId === 'acct-failed')).toMatchObject({
      captureCount: 0,
      lastCaptureAt: null,
    })
  })

  it('counts a completed duplicate grouping but excludes settlement reads', () => {
    const rows = buildJiuyouAccountOptions([{
      accountId: 'acct-used',
      regionId: 1,
      serverRange: '100001-100099',
      account: 'player-used',
      password: 'secret-used',
    }], [], [{ id: 1, name: '一', bid: 100001, eid: 100099 }], [
      {
        type: 'jiuyou-group-capture',
        status: 'duplicate',
        accountId: 'acct-used',
        finishedAt: '2026-08-11T01:03:00Z',
      },
      {
        type: 'jiuyou-settlement',
        status: 'success',
        accountId: 'acct-used',
        finishedAt: '2026-08-12T01:03:00Z',
      },
    ])

    expect(rows.find((row) => row.accountId === 'acct-used')).toMatchObject({
      captureCount: 1,
      lastCaptureAt: '2026-08-11T01:03:00Z',
    })
  })
})

describe('jiuyou capture server range', () => {
  it('uses a verified seven-digit player server before stored or region ranges', () => {
    expect(resolveJiuyouServerRange({
      playerServerId: 3105596,
      configuredRange: '3105569-3105600',
      regionStart: 3105569,
      regionEnd: 3105600,
    })).toEqual({ start: 3105596, end: 3105596, source: 'player' })
  })

  it('rejects a stale compressed range and falls back to the registered region', () => {
    expect(resolveJiuyouServerRange({
      playerServerId: null,
      configuredRange: '310557-310559',
      regionStart: 3105569,
      regionEnd: 3105600,
    })).toEqual({ start: 3105569, end: 3105600, source: 'region' })
  })

  it('does not let a stale player server escape the public region', () => {
    expect(resolveJiuyouServerRange({
      playerServerId: 3105568,
      configuredRange: '3105569-3105600',
      regionStart: 3105569,
      regionEnd: 3105600,
    })).toEqual({ start: 3105569, end: 3105600, source: 'configured' })
  })

  it('constrains a broad configured range to the registered region', () => {
    expect(resolveJiuyouServerRange({
      playerServerId: null,
      configuredRange: '3105500-3105650',
      regionStart: 3105569,
      regionEnd: 3105600,
    })).toEqual({ start: 3105569, end: 3105600, source: 'configured' })
  })
})

describe('jiuyou capture start guard', () => {
  it('tracks concurrent Jiuyou jobs without reserving a whole-site login slot', () => {
    expect(applicationSource).toContain('const activeJiuyouJobIds = new Set<string>()')
    expect(applicationSource).toContain('activeJiuyouJobIds.delete(jobId)')
    expect(applicationSource).not.toContain('jiuyouStartPending')
    expect(applicationSource).not.toContain('reserveJiuyouStart()')
  })

  it('exposes premium public data and an accountId-only admin start path', () => {
    expect(applicationSource).toContain("resolvedLocalDataPath === '/local-data/jiuyou'")
    expect(applicationSource).toContain('if (!premiumAllowed)')
    expect(applicationSource).toContain('const navigation = buildJiuyouPublicNavigation(store.captures, periodFilter)')
    expect(applicationSource).toContain("url.searchParams.get('eventMonth')")
    expect(applicationSource).toContain("url.searchParams.get('weekIndex')")
    expect(applicationSource).toContain("pathname === '/local-admin/jiuyou/accounts'")
    expect(applicationSource).toContain('defaultPeriod: currentJiuyouPeriod()')
    expect(applicationSource).toContain('saveJiuyouCredentialByAccountId(accountIdText)')
    expect(applicationSource).toContain('resolveJiuyouCaptureAccount(await readRequestJson(req))')
    expect(applicationSource).toContain('startJiuyouCaptureJob(accountId)')
    expect(applicationSource).toContain('startJiuyouLocalExportJob(accountId)')
    expect(applicationSource).toContain("startJiuyouLocalExportJob(accountId, 'vpn_chained_socks5')")
    expect(applicationSource).toContain('JIUYOU_CHAINED_NETWORK_PROFILE_ID')
    expect(applicationSource).toContain('JIUYOU_CHAINED_NETWORK_PROFILES_FILE')
    expect(applicationSource).toContain('assertJiuyouChainedNetworkAvailable')
    expect(applicationSource).toContain('本机分段采集网络配置未就绪')
    expect(applicationSource).toContain("'--network-profile-id'")
    expect(applicationSource).toContain("'--network-profiles-json'")
    expect(applicationSource).toContain("pathname === '/local-admin/jiuyou/local-exports'")
    expect(applicationSource).toContain('jiuyouLocalExportDownloadName(job)')
    expect(applicationSource).toContain('readJiuyouExportFile(LOCAL_JIUYOU_EXPORTS_ROOT')
    expect(fs.readFileSync(fileURLToPath(new URL('./jiuyouExportFiles.ts', import.meta.url)), 'utf8')).toContain('job.storedExportFileName')
    expect(applicationSource).toContain('sendJiuyouLocalExport(res, payload')
    expect(applicationSource).toContain('publishJiuyouCapture(current, new Date().toISOString())')
    expect(applicationSource).toContain('buildJiuyouMonthlyBoard(')
    expect(applicationSource).toContain('createJiuyouGuildPathResolver(')
    expect(applicationSource).not.toContain('loadJiuyouGuildFallback')
    expect(applicationSource).not.toContain('buildJiuyouGuildFallbackData')
    expect(applicationSource).toContain('snapshots,')
    expect(applicationSource).toContain('siteAuth.excludedAllianceIds()')
    expect(applicationSource).toContain("pathname === '/local-data/jiuyou/discussions'")
    expect(applicationSource).toContain("pathname === '/local-data/jiuyou/discussions/topics'")
    expect(applicationSource).toContain('assertPublishedJiuyouDiscussionScope(store, scope)')
    expect(applicationSource).toContain('REQUEST_RATE_LIMITS.jiuyouDiscussionTopic')
    expect(applicationSource).toContain("pathname === '/local-admin/jiuyou/discussions'")
    expect(applicationSource).toContain('startJiuyouSettlementJob(captureId, accountId)')
    expect(applicationSource).toContain('backupJiuyouCaptureStoreForSettlement()')
    expect(applicationSource).toContain("type: 'jiuyou-settlement'")
    expect(applicationSource).toContain('admin_jiuyou_settlement_started')
  })
})

describe('jiuyou account credential persistence paths', () => {
  it('only upserts runtime metadata for an account-library Jiuyou capture', () => {
    const selectedAccountPath = extractApplicationFunctionSource('saveJiuyouCredentialByAccountId')
    expect(selectedAccountPath).toContain('const password = cleanText(matched.password)')
    expect(selectedAccountPath).toContain('const runtime = await upsertRuntimeCrossAccount({')
    expect(selectedAccountPath).toContain('accountText: account')
    expect(selectedAccountPath).not.toContain('saveCrossRegionCredential(')
    expect(selectedAccountPath).not.toContain('upsertPrivateCrossAccount(')
  })

  it('keeps the manual Jiuyou credential path backed by the private account store', () => {
    const manualAccountPath = extractApplicationFunctionSource('saveJiuyouCredential')
    expect(manualAccountPath).toContain('return saveCrossRegionCredential({')
  })
})


describe('jiuyou zone power board and mountain range', () => {
  const makeGroup = (tier: 'divine' | 'elite', label: string, alliances: Array<{ id: string; name: string; power: string; leader?: string }>) => ({
    gameType: tier === 'divine' ? 2 : 1,
    groupId: tier === 'divine' ? 200001 : 200002,
    groupLabel: label,
    tier,
    alliances: alliances.map((item, index) => ({
      seedRank: index + 1,
      unionId: item.id,
      name: item.name,
      leaderName: item.leader ?? '盟主',
      power: item.power,
      score: 1,
      overallRank: index + 1,
    })),
  })
  const makeCapture = (id: string, weekIndex: number, half: JiuyouCapture['half'], groups: ReturnType<typeof makeGroup>[], extra: Partial<JiuyouCapture> = {}): JiuyouCapture => ({
    ...captureFixture(),
    id,
    eventMonth: '2026-08',
    weekIndex,
    half,
    status: 'confirmed',
    publishedAt: `2026-08-${String(weekIndex).padStart(2, '0')}T01:00:00Z`,
    createdAt: `2026-08-${String(weekIndex).padStart(2, '0')}T00:00:00Z`,
    groups,
    ...extra,
  })

  it('lists all participating alliances in a zone by exact power and resolves mountain bounds', () => {
    const weekOne = makeCapture('w1-upper', 1, 'upper', [makeGroup('divine', '神威A', [{ id: 'old', name: '旧周妖盟', power: '999999999999999999999999' }])])
    const upper = makeCapture('w2-upper', 2, 'upper', [makeGroup('divine', '神威A', [
      { id: 'u1', name: '甲', power: '900719925474099300000', leader: '甲主' },
      { id: 'u2', name: '乙', power: '100' },
    ])])
    const lower = makeCapture('w2-lower', 2, 'lower', [makeGroup('elite', '精锐A', [
      { id: 'u1', name: '甲', power: '1' }, // 同盟跨半区重复时保留战力更高的记录
      { id: 'v1', name: '丙', power: '900719925474099200000' },
      { id: 'v2', name: '丁', power: '500' },
    ])])
    const unpublished = makeCapture('w3-draft', 3, 'lower', [makeGroup('elite', '精锐A', [{ id: 'draft', name: '草稿', power: '999999' }])], { status: 'pending_review', publishedAt: null })
    const finalCapture = makeCapture('w4-final', 4, 'final', [makeGroup('divine', '巅峰对决', [{ id: 'final', name: '决赛', power: '99999999' }])])
    const bounds: Record<string, { minSid: number | null; maxSid: number | null }> = {
      u1: { minSid: 1, maxSid: 1 },
      u2: { minSid: 5, maxSid: 6 },
      v1: { minSid: 3, maxSid: 3 },
    }
    const board = buildJiuyouZonePowerBoard([weekOne, upper, lower, unpublished, finalCapture], {
      zone: 1,
      eventMonth: '2026-08',
      resolveUnionRegionBounds: (unionId) => bounds[unionId],
      mountainNames: ['蓬莱山', '方丈山', '瀛洲山', '泰山', '华山', '嵩山'],
      guildPathResolver: (unionId) => unionId === 'u1' ? '/guild/cross/7/u1' : null,
    })
    expect(board).not.toBeNull()
    expect(board!.weekIndex).toBe(2)
    expect(board!.rows.map((row) => [row.rank, row.unionId, row.groupLabel, row.half])).toEqual([
      [1, 'u1', '神威A', 'upper'],
      [2, 'v1', '精锐A', 'lower'],
      [3, 'v2', '精锐A', 'lower'],
      [4, 'u2', '神威A', 'upper'],
    ])
    expect(board!.rows[0]).toMatchObject({ name: '甲', leaderName: '甲主', tier: 'divine', power: '900719925474099300000', guildPath: '/guild/cross/7/u1' })
    expect(board!.rows.some((row) => row.unionId === 'old' || row.unionId === 'draft' || row.unionId === 'final')).toBe(false)
    expect(board!.mountainRange).toEqual({ minSid: 1, maxSid: 6, startName: '蓬莱山', endName: '嵩山' })
  })

  it('merges same-week group retries without losing untouched groups or restoring removed members', () => {
    const original = makeCapture('a', 2, 'upper', [
      makeGroup('divine', '神威A', [
        { id: 'keep', name: '旧名', power: '1000' },
        { id: 'gone', name: '已移出', power: '5000' },
      ]),
      makeGroup('elite', '精锐A', [{ id: 'other', name: '未重采', power: '200' }]),
    ])
    const retry = makeCapture('b', 2, 'upper', [
      makeGroup('divine', '神威A', [
        { id: 'keep', name: '新名', power: '' },
        { id: 'new', name: '新盟', power: '400' },
      ]),
    ], { createdAt: '2026-08-02T03:00:00Z' })
    const board = buildJiuyouZonePowerBoard([retry, original], { zone: 1 })
    expect(board?.rows.map(row => [row.unionId, row.name, row.power])).toEqual([
      ['keep', '新名', '1000'], ['new', '新盟', '400'], ['other', '未重采', '200'],
    ])
  })

  it('lists all normal zones for the chosen month and selects the latest regular week per zone', () => {
    const groups = [makeGroup('elite', '精锐A', [{ id: 'z', name: '参赛盟', power: '99' }])]
    const captures = [
      makeCapture('older-zone', 2, 'lower', groups, { zone: 8 }),
      makeCapture('newer-zone', 3, 'upper', groups, { zone: 7 }),
      makeCapture('other-half', 3, 'lower', groups, { zone: 7 }),
      makeCapture('final', 4, 'final', groups, { zone: 1 }),
      makeCapture('pending', 4, 'upper', groups, { zone: 9, publishedAt: null }),
      makeCapture('bad-week', 5, 'upper', groups, { zone: 8 }),
      makeCapture('other-month', 4, 'upper', groups, { zone: 6, eventMonth: '2026-07' }),
    ]
    expect(buildJiuyouZonePowerBoard(captures, { zone: 8 })).toMatchObject({ availableZones: [7, 8], weekIndex: 2 })
    expect(buildJiuyouZonePowerBoard(captures, { zone: 7 })).toMatchObject({ availableZones: [7, 8], weekIndex: 3 })
    expect(buildJiuyouZonePowerBoard(captures, { zone: 1 })).toMatchObject({ availableZones: [7, 8], rows: [] })
    expect(buildJiuyouZonePowerBoard(captures, { zone: 7, eventMonth: '2026-06' })).toMatchObject({
      eventMonth: '2026-06', availableZones: [], rows: [],
    })
  })

  it('returns an empty board for a zone without published captures and null without a zone', () => {
    const board = buildJiuyouZonePowerBoard([], { zone: 4, eventMonth: '2026-08' })
    expect(board).toEqual({ zone: 4, eventMonth: '2026-08', availableZones: [], weekIndex: 0, mountainRange: null, rows: [] })
    expect(buildJiuyouZonePowerBoard([], {})).toBeNull()
  })
})
