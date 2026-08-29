import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./OwnGuildTrendPage.tsx', import.meta.url)), 'utf8')

describe('OwnGuildTrendPage controls', () => {
  it('uses a date range selector and keeps only semantic sortable table headers', () => {
    expect(source).not.toContain('guild-trend-sort-toolbar')
    expect(source).not.toContain('TrendSortToolbar')
    expect(source).not.toContain('统计月份')
    expect(source).toContain('统计区间')
    expect(source).not.toContain('type="date"')
    expect(source).not.toContain('<select')
    expect(source).toContain('AvailableTrendDatePicker')
    expect(source).toContain('availableDates')
    expect(source).toContain("view === 'bonus' ? (trend?.bonusAvailableDates || []) : (trend?.availableDates || [])")
    expect(source).toContain("view === 'bonus' ? (next.bonusAvailableDates || []) : (next.availableDates || [])")
    expect(source).toContain('resolveTrendDateRange')
    expect(source).toContain('startDate')
    expect(source).toContain('endDate')
    expect(source).toContain('onChange={(nextStartDate) => updateParams({ startDate: nextStartDate, endDate })}')
    expect(source).toContain('onChange={(nextEndDate) => updateParams({ startDate, endDate: nextEndDate })}')
    expect(source).toContain('aria-sort={active')
    expect(source).toContain('currentStrongSpirit')
    expect(source).toContain("sortPowerTrendRows(powerRows, powerSort)")
    expect(source).toContain("sortBonusTrendRows(bonusRows, bonusSort)")
    expect(source).toContain('PowerDeltaTrendHeader')
    expect(source).toContain('百分比优先')
    expect(source).toContain('战力优先')
    expect(source).toContain("displayMode === 'percent'")
    expect(source).not.toContain('有效样本 ${formatNumber(trend.power.sampleCount)} 人')
    expect(source).not.toContain('全体有效月度样本合计')
    expect(source).not.toContain('成员月度变化')
  })

  it('keeps the bonus summary cards free of secondary detail text', () => {
    const bonusSummary = source.slice(
      source.indexOf('<section className="guild-trend-section" aria-labelledby="guild-trend-bonus-title">'),
      source.indexOf('{bonusRows.length ?'),
    )

    expect(bonusSummary).not.toContain('detail=')
  })
})
