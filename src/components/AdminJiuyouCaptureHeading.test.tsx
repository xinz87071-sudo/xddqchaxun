import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { JiuyouCapture, JiuyouGroupCapture, JiuyouHalf } from '../localData/types'
import { filterAdminJiuyouCaptures } from './adminJiuyouFilters'
import { AdminJiuyouCaptureHeading } from './AdminJiuyouPanel'

const panelSource = fs.readFileSync(fileURLToPath(new URL('./AdminJiuyouPanel.tsx', import.meta.url)), 'utf8')

function groupFixture(options: { groupId: number; settled?: boolean; size?: number }): JiuyouGroupCapture {
  const size = options.size ?? 12
  return {
    gameType: 2,
    groupId: options.groupId,
    groupLabel: `神威${options.groupId}`,
    tier: 'divine',
    alliances: Array.from({ length: size }, (_, index) => ({
      seedRank: index + 1,
      unionId: `fixture-union-${options.groupId}-${index + 1}`,
      name: `fixture alliance ${index + 1}`,
      leaderName: `fixture leader ${index + 1}`,
      power: '1000',
      score: null,
      overallRank: null,
      finalRank: options.settled ? index + 1 : null,
      weeklyPoints: options.settled ? 12 - index : null,
    })),
  }
}

function captureFixture(options: {
  groups: JiuyouGroupCapture[]
  half?: JiuyouHalf
  hasSettledScores?: boolean
  publishedAt?: string | null
}): JiuyouCapture {
  return {
    id: 'fixture-capture',
    eventMonth: '2026-10',
    weekIndex: 2,
    resultWeekIndex: 0,
    createdAt: '2026-10-09T01:00:00.000Z',
    publishedAt: options.publishedAt ?? null,
    reviewedAt: null,
    status: options.publishedAt ? 'confirmed' : 'pending_review',
    zone: 8,
    half: options.half ?? 'upper',
    detectedZone: 8,
    detectedHalf: options.half ?? 'upper',
    primaryGameType: 2,
    primaryGroupId: options.groups[0]?.groupId ?? 100001,
    hasSettledScores: options.hasSettledScores ?? false,
    groups: options.groups,
  }
}

function renderHeading(capture: JiuyouCapture) {
  return renderToStaticMarkup(<AdminJiuyouCaptureHeading capture={capture} />)
}

describe('AdminJiuyouCaptureHeading', () => {
  it('summarizes the complete group list as unsettled, settled, or partially settled', () => {
    const noSettledGroups = captureFixture({
      groups: [groupFixture({ groupId: 100001 }), groupFixture({ groupId: 100002, size: 11 })],
    })
    const allSettled = captureFixture({
      groups: [groupFixture({ groupId: 200001, settled: true }), groupFixture({ groupId: 200002, settled: true })],
    })
    const partiallySettled = captureFixture({
      groups: [
        groupFixture({ groupId: 300001, settled: true }),
        groupFixture({ groupId: 300002 }),
        groupFixture({ groupId: 300003, settled: true, size: 11 }),
      ],
    })

    expect(renderHeading(noSettledGroups)).toContain('未结算')
    expect(renderHeading(allSettled)).toContain('已结算')
    expect(renderHeading(partiallySettled)).toContain('部分结算（完整 2/3 组）')
  })

  it.each([1, 8, 11])('shows a fully ranked %i-alliance roster as settled', (size) => {
    const capture = captureFixture({ groups: [groupFixture({ groupId: 350001, settled: true, size })] })
    const markup = renderHeading(capture)
    expect(markup).toContain('aria-label="结算状态：已结算"')
    expect(markup).not.toContain('部分结算')
    expect(markup).not.toContain('部分结果')
  })

  it('settles an eleven-group capture when all results are present in its three short groups', () => {
    const capture = captureFixture({
      half: 'lower',
      groups: Array.from({ length: 11 }, (_, index) => groupFixture({
        groupId: 360001 + index,
        settled: true,
        size: index >= 5 && index <= 7 ? 11 : 12,
      })),
    })
    expect(renderHeading(capture)).toContain('aria-label="结算状态：已结算"')
    expect(filterAdminJiuyouCaptures([capture], {
      eventMonth: capture.eventMonth,
      weekIndex: capture.weekIndex,
      zone: null,
      settlement: 'unsettled',
    })).toEqual([])
  })

  it('does not infer settlement from publication or hasSettledScores and keeps an empty capture unsettled', () => {
    const publishedWithoutAValidSettledGroup = captureFixture({
      publishedAt: '2026-10-09T02:00:00.000Z',
      hasSettledScores: true,
      groups: [groupFixture({ groupId: 400001, settled: true, size: 11 })],
    })
    const emptyCaptureWithHistoricalScoreFlag = captureFixture({
      hasSettledScores: true,
      groups: [],
    })
    publishedWithoutAValidSettledGroup.groups[0].alliances[10].finalRank = null

    expect(renderHeading(publishedWithoutAValidSettledGroup)).toContain('部分结果（完整 0/1 组）')
    expect(renderHeading(emptyCaptureWithHistoricalScoreFlag)).toContain('未结算')
    expect(renderHeading(emptyCaptureWithHistoricalScoreFlag)).not.toContain('已结算</span>')
  })

  it('keeps showing full-capture partial settlement when the visible groups are unsettled-filtered', () => {
    const capture = captureFixture({
      groups: [groupFixture({ groupId: 450001, settled: true }), groupFixture({ groupId: 450002 })],
    })
    const filtered = filterAdminJiuyouCaptures([capture], {
      eventMonth: capture.eventMonth,
      weekIndex: capture.weekIndex,
      zone: null,
      settlement: 'unsettled',
    })

    expect(filtered).toHaveLength(1)
    expect(filtered[0].groups).toHaveLength(1)
    expect(renderHeading(filtered[0].capture)).toContain('部分结算（完整 1/2 组）')
  })

  it('treats a valid final capture as settled without weekly points or the aggregate score flag', () => {
    const settledFinalGroup = groupFixture({ groupId: 475001, settled: true })
    settledFinalGroup.alliances = settledFinalGroup.alliances.map((alliance) => {
      const withoutWeeklyPoints = { ...alliance }
      delete withoutWeeklyPoints.weeklyPoints
      return withoutWeeklyPoints
    })
    const capture = captureFixture({
      half: 'final',
      hasSettledScores: false,
      groups: [settledFinalGroup],
    })
    const markup = renderHeading(capture)

    expect(markup).toContain('<strong>第 8 战区 · 九幽决赛</strong>')
    expect(markup).toContain('已结算')
  })

  it('distinguishes a few result rows from both all-null groups and a complete unique 12-rank group', () => {
    const allNull = captureFixture({ groups: [groupFixture({ groupId: 490001 })] })
    const oneResult = groupFixture({ groupId: 490002 })
    oneResult.alliances[0].weeklyPoints = 4
    const partial = captureFixture({ groups: [oneResult] })
    const complete = captureFixture({ groups: [groupFixture({ groupId: 490003, settled: true })] })

    expect(renderHeading(allNull)).toContain('未结算')
    expect(renderHeading(partial)).toContain('部分结果（完整 0/1 组）')
    expect(renderHeading(complete)).toContain('已结算')
  })

  it('ignores out-of-range and non-positive weekly point rows when identifying partial results', () => {
    const outOfRange = groupFixture({ groupId: 490004 })
    outOfRange.alliances[0].weeklyPoints = 13
    const zero = groupFixture({ groupId: 490005 })
    zero.alliances[0].weeklyPoints = 0

    expect(renderHeading(captureFixture({ groups: [outOfRange] }))).toContain('未结算')
    expect(renderHeading(captureFixture({ groups: [zero] }))).toContain('未结算')
  })

  it.each([
    ['upper', '上半区'],
    ['lower', '下半区'],
    ['final', '九幽决赛'],
  ] as const)('places the status after the %s capture heading and aggregates all groups', (half, halfLabel) => {
    const capture = captureFixture({
      half,
      // The primary/first group is settled, but the card must summarize both.
      groups: [groupFixture({ groupId: 500001, settled: true }), groupFixture({ groupId: 500002 })],
    })
    const markup = renderHeading(capture)
    const captureHeading = `<strong>第 8 战区 · ${halfLabel}</strong>`
    const headingIndex = markup.indexOf(captureHeading)
    const statusIndex = markup.indexOf('部分结算（完整 1/2 组）')

    expect(headingIndex).toBeGreaterThanOrEqual(0)
    expect(statusIndex).toBeGreaterThan(headingIndex)
    expect(markup).toContain('aria-label="结算状态：部分结算（完整 1/2 组）"')
  })

  it('keeps the card wired to the full capture and leaves the date line structure unchanged', () => {
    expect(panelSource).toContain('<AdminJiuyouCaptureHeading capture={capture} />')
    expect(panelSource).toContain('<small>{capture.eventMonth} 第 {capture.weekIndex} 周 · {formatDate(capture.createdAt, true)}</small>')
    expect(panelSource).toContain('capture.groups.filter(isAdminJiuyouGroupSettled)')
  })
})
