import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const pageRoot = path.dirname(fileURLToPath(import.meta.url))
const pageSource = fs.readFileSync(path.join(pageRoot, 'index.js'), 'utf8')
const pageView = fs.readFileSync(path.join(pageRoot, 'index.wxml'), 'utf8')
const pageStyles = fs.readFileSync(path.join(pageRoot, 'index.wxss'), 'utf8')

function loadPage(apiGet: (path: string) => Promise<unknown> = async () => ({ rows: [] })) {
  let definition: Record<string, any> | null = null
  const context: Record<string, any> = {
    Page: (page: Record<string, any>) => { definition = page },
    wx: {},
    module: { exports: {} },
    exports: {},
    require: (request: string) => {
      if (request.endsWith('/api')) {
        return { get: apiGet }
      }
      if (request.endsWith('/format')) {
        return {
          formatAttrPercent: (value: unknown) => `${Number(value) / 10}%`,
          formatNumber: (value: unknown) => String(value),
          formatPower: (value: unknown) => String(value),
        }
      }
      return {}
    },
  }
  vm.runInNewContext(pageSource, context)
  if (!definition) throw new Error('member detail page was not registered')
  return definition
}

describe('miniapp member bonus point comparison', () => {
  it('shows member history timestamps as calendar dates without hours or minutes', async () => {
    const page = loadPage(async () => ({
      rows: [{
        recorded_at: '2026-09-14T02:04:00+08:00',
        power: '65270000000000',
        role_level: 3476,
        damage_buff: 204680,
        damage_reduction: 207720,
      }],
    }))
    const instance: any = {
      ...page,
      _regionId: '407',
      _unionId: '3111542378',
      _memberId: 'member-1',
      data: {
        ...(page.data as Record<string, unknown>),
        member: {},
      },
      setData(patch: Record<string, unknown>, callback?: () => void) {
        this.data = { ...this.data, ...patch }
        callback?.()
      },
    }

    await instance.loadHistory(30)

    expect(instance.data.history[0].recordedAtText).toBe('2026-09-14')
    expect(instance.data.history[0].recordedAtText).not.toMatch(/\d{2}:\d{2}/)
  })

  it('moves from start selection to end comparison and resets on a third selection', () => {
    const page = loadPage()
    const instance: any = {
      ...page,
      data: {
        ...(page.data as Record<string, unknown>),
        bonusHistory: [
          { recorded_at: '2026-08-01T08:00:00+08:00', damageBuff: 1000, damageReduction: 2000 },
          { recorded_at: '2026-08-02T08:00:00+08:00', damageBuff: 1100, damageReduction: 1800 },
          { recorded_at: '2026-08-03T08:00:00+08:00', damageBuff: 1200, damageReduction: null },
        ],
      },
      setData(patch: Record<string, unknown>) {
        this.data = { ...this.data, ...patch }
      },
    }

    instance.selectBonusHistoryPoint(0)
    expect(instance.data.bonusSelection).toEqual({ startIndex: 0, endIndex: null })
    expect(instance.data.bonusComparison).toBeNull()

    instance.selectBonusHistoryPoint(1)
    expect(instance.data.bonusSelection).toEqual({ startIndex: 0, endIndex: 1 })
    expect(instance.data.bonusComparison.damageBuff.delta).toBe(100)
    expect(instance.data.bonusComparison.damageBuff.relativePercent).toBe(10)
    expect(instance.data.bonusComparison.damageReduction.delta).toBe(-200)
    expect(instance.data.bonusComparison.damageReduction.deltaText).toBe('-20%')

    instance.selectBonusHistoryPoint(2)
    expect(instance.data.bonusSelection).toEqual({ startIndex: 2, endIndex: null })
    expect(instance.data.bonusComparison).toBeNull()
  })

  it('keeps the current start when the next point is the same day or earlier', () => {
    const page = loadPage()
    const instance: any = {
      ...page,
      data: {
        ...(page.data as Record<string, unknown>),
        bonusHistory: [
          { recorded_at: '2026-08-01T08:00:00+08:00', damageBuff: 900, damageReduction: 2100 },
          { recorded_at: '2026-08-02T08:00:00+08:00', damageBuff: 1000, damageReduction: 2000 },
          { recorded_at: '2026-08-03T08:00:00+08:00', damageBuff: 1100, damageReduction: 1900 },
        ],
      },
      setData(patch: Record<string, unknown>) {
        this.data = { ...this.data, ...patch }
      },
    }

    instance.selectBonusHistoryPoint(1)
    instance.selectBonusHistoryPoint(1)
    expect(instance.data.bonusSelection).toEqual({ startIndex: 1, endIndex: null })
    expect(instance.data.bonusComparison).toBeNull()

    instance.selectBonusHistoryPoint(0)
    expect(instance.data.bonusSelection).toEqual({ startIndex: 1, endIndex: null })
    expect(instance.data.bonusComparison).toBeNull()

    instance.selectBonusHistoryPoint(2)
    expect(instance.data.bonusSelection).toEqual({ startIndex: 1, endIndex: 2 })
  })

  it('does not invent a comparison value when one endpoint is missing', () => {
    const page = loadPage()
    const instance: any = {
      ...page,
      data: {
        ...(page.data as Record<string, unknown>),
        bonusHistory: [
          { recorded_at: '2026-08-01T08:00:00+08:00', damageBuff: 1000, damageReduction: null },
          { recorded_at: '2026-08-02T08:00:00+08:00', damageBuff: null, damageReduction: 1800 },
        ],
      },
      setData(patch: Record<string, unknown>) {
        this.data = { ...this.data, ...patch }
      },
    }

    instance.selectBonusHistoryPoint(0)
    instance.selectBonusHistoryPoint(1)

    expect(instance.data.bonusComparison.damageBuff.delta).toBeNull()
    expect(instance.data.bonusComparison.damageReduction.delta).toBeNull()
    expect(instance.data.bonusComparison.damageBuff.deltaText).toBe('暂无完整数据')
    expect(instance.data.bonusComparison.damageReduction.deltaText).toBe('暂无完整数据')

    instance.clearBonusSelection()
    expect(instance.data.bonusSelection).toEqual({ startIndex: null, endIndex: null })
    expect(instance.data.bonusComparison).toBeNull()
  })

  it('places one direct-delta summary row above the bonus chart legend', () => {
    const bonusSection = pageView.slice(pageView.indexOf('member-history-card--bonus'))

    expect(pageSource).not.toContain("fillText(markerIndex === 0 ? '起点' : '终点'")
    expect(pageView).not.toContain('起点：')
    expect(pageView).not.toContain('终点：')
    expect(pageView).not.toContain('rangeText')
    expect(pageView).toContain('aria-label="清除选点"')
    expect(pageView).not.toContain('relativeText')
    expect(pageView).not.toContain('个百分点')
    expect(bonusSection.indexOf('member-bonus-comparison')).toBeLessThan(
      bonusSection.indexOf('member-history-legend'),
    )
    expect(pageView.match(/class="member-bonus-comparison__metric /g)).toHaveLength(2)
    expect(pageStyles).toMatch(/\.member-bonus-comparison\s*\{[^}]*display:\s*inline-flex/)
    expect(pageStyles).toMatch(/\.member-bonus-comparison\s*\{[^}]*width:\s*fit-content/)
    expect(pageStyles).toMatch(/\.member-bonus-comparison__metrics\s*\{[^}]*display:\s*flex/)
    expect(pageStyles).toMatch(/\.member-bonus-comparison__metrics\s*\{[^}]*justify-content:\s*flex-start/)
    expect(pageStyles).toMatch(/\.member-bonus-comparison__clear\s*\{[^}]*position:\s*static/)
    expect(pageStyles).toMatch(/\.member-bonus-comparison__clear\s*\{[^}]*border:\s*0/)
    expect(pageStyles).toMatch(/\.member-bonus-comparison__clear\s*\{[^}]*background:\s*transparent/)
    expect(pageStyles).toMatch(/\.member-bonus-comparison__metric\s*\{[^}]*display:\s*inline-flex/)
  })
})
