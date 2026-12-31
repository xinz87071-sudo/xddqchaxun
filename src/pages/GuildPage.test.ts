import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'GuildPage.tsx'),
  'utf8',
)

describe('GuildPage member display', () => {
  it('uses the shared member section without manual rating edits', () => {
    expect(source).toContain('<GuildMemberSection')
    expect(source).not.toContain('setCrossGuildManualRatings')
    expect(source).not.toContain('manualRatingManagement')
    expect(source).not.toContain('manualRatingEditor')
    expect(source).toContain('rating_has_quota')
    expect(source).not.toContain('当前使用：')
    expect(source).not.toContain('超额')
  })

  it('uses the existing colored rating badges in the overview summary', () => {
    const start = source.indexOf('<div className="guild-overview__rating">')
    const summary = source.slice(start, source.indexOf('</section>', start))
    for (const [tone, label] of [['s', '至尊'], ['a', '巅峰'], ['b', '精锐'], ['c', '逍遥']]) {
      expect(summary).toContain(`<span className="badge badge-${tone}">${label}</span>`)
    }
    expect(summary.match(/className="guild-grade-list__item"/g)).toHaveLength(4)
    expect(summary).toContain('ratingHasQuota')
    expect(summary).toContain('会员可见')
  })
})

describe('GuildPage shared guild comparison', () => {
  it('loads members and matching-range power history into one comparison state', () => {
    expect(source).toContain('interface GuildComparisonState')
    expect(source).toContain('regionId: number')
    expect(source).toContain('unionId: string')
    expect(source).toContain('history: PowerHistoryRow[]')
    expect(source).toContain('historyDays: number')
    expect(source).toContain('fetchOwnedCrossGuild(region, targetUnionId, { visit })')
    expect(source).toContain('fetchLocalCrossPowerHistory(region, targetUnionId, days, { visit })')
    expect(source).toContain('setComparison({')
    expect(source).toContain('history: comparisonHistory')
  })

  it('refreshes the selected comparison history when the day range changes', () => {
    expect(source).toContain('comparison.historyDays === days')
    expect(source).toContain('fetchLocalCrossPowerHistory(comparison.regionId, comparison.unionId, days, { visit: comparison.visit })')
    expect(source).toContain('comparison?.historyDays === days ? comparison.history : []')
    expect(source).toContain('historyDays: days')
  })

  it('uses the same compare and cancel action in power history and member distribution', () => {
    expect(source).toContain('onAction={isLocalCrossGuild ? handleComparisonAction : undefined}')
    expect(source).toContain('primary={{ name: guild.name, data: chartData }}')
    expect(source).toContain("comparison={comparison ? { name: comparison.guild.name, data: comparisonChartData } : null}")
  })
})

describe('guild trend entry', () => {
  it('links to the full trend view for premium and points-enabled cross-guild details', () => {
    expect(source).toContain('const canViewGuildTrend = isLocalCrossGuild && premiumAccess && (hasPremiumAccess(user?.role) || user?.personalPointsAvailable === true)')
    expect(source).toContain("const guildTrendPath = (user?.role === 'admin' || !currentIsOwnGuild)")
    expect(source).toContain('regionId=${encodeURIComponent(regionId)}')
    expect(source).toContain('unionId=${encodeURIComponent(unionId)}')
    expect(source).toContain('{canViewGuildTrend && (')
    expect(source).not.toContain('/guild/trends?view=bonus&regionId=')
  })
})

describe('guild activity overview entry', () => {
  it('shows the overview button only when the server grants per-guild access', () => {
    expect(source).toContain('setCanOpenOverview(data.access?.canOpenOverview === true)')
    expect(source).toContain('{isLocalCrossGuild && canOpenOverview && (')
    expect(source).toContain('/overview`')
    expect(source).toContain('妖盟概览')
  })
})

describe('guild alliance planner entry', () => {
  it('does not offer the planner entry for a guild without any displayed rating', () => {
    expect(source).toContain("{memberAccess && canViewGuildTrend && guild.has_rating === true && (")
  })
})

describe('guild supreme lines route', () => {
  it('loads and renders supreme lines only for premium local and cross guild details', () => {
    expect(source).toContain('fetchGuildSupremeLines')
    expect(source).toContain('if (!memberAccess || !isLocalOutputsGuild || guildLoadedKey !== supremeLinesKey')
    const overview = source.slice(source.indexOf('<section className="guild-overview"'), source.indexOf('<div className="guild-overview__rating">'))
    const stats = overview.slice(overview.indexOf('<dl className="guild-overview__stats">'), overview.indexOf('</dl>'))
    expect(stats).toContain('{premiumAccess && memberAccess && isLocalOutputsGuild && (')
    expect(stats).toContain('<GuildSupremeLines')
    expect(source.match(/<GuildSupremeLines\b/g)).toHaveLength(1)
  })

  it('keys data by route, user and reload and clears values after a failed request', () => {
    expect(source).toContain('cross:${localCrossRegionId}:${unionId}')
    expect(source).toContain('remote:${guildId}')
    expect(source).toContain('setGuildLoadedKey(guildRequestKey)')
    expect(source).toContain(':user:${user?.id ?? \'anonymous\'}:${user?.role ?? \'none\'}:reload:${reloadKey}')
    expect(source).toContain('supremeLinesState?.key === supremeLinesKey')
    expect(source).toContain("data: null, error: '至尊线加载失败，请稍后重试。'")
  })
})
