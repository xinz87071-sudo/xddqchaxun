import fs from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'
import { EXTRA_RANKING_ATTRIBUTE_MODES, RANKING_ATTRIBUTE_MODES } from '../src/localData/rankingAttributes'

const extraModule = { exports: {} }
vm.runInNewContext(fs.readFileSync(new URL('./services/extraAttributes.js', import.meta.url), 'utf8'), { module: extraModule })
const formatModule = { exports: {} as Record<string, (...args: unknown[]) => string> }
vm.runInNewContext(fs.readFileSync(new URL('./services/format.js', import.meta.url), 'utf8'), { module: formatModule })
const formatRawAttributeValue = formatModule.exports.formatRawAttributeValue

function fixture(respond?: (url: URL) => Promise<unknown>) {
  let page: any
  const requests: URL[] = []
  vm.runInNewContext(fs.readFileSync(new URL('./pages/rankings/rankings.js', import.meta.url), 'utf8'), {
    Page: (value: unknown) => { page = value },
    require: (name: string) => name.endsWith('/extraAttributes') ? extraModule.exports : name.endsWith('/api') ? { get: async (url: string) => {
      const params = new URL(url, 'http://fixture')
      requests.push(params)
      if (respond) return respond(params)
      return { limited: false, attributeMode: params.searchParams.get('attribute'), board: params.searchParams.get('board'), rows: [{ board: params.searchParams.get('board'), attributeMode: params.searchParams.get('attribute'), attributeFirst: 0, attributeSecond: 120, attributeSum: 120, avgDamageBuff: 999, avgBonusSum: 999 }] }
    } } : name.endsWith('/auth') ? { ensureLogin: async () => {} } : { formatAttrPercent: (value: number) => `${value / 10}%`, formatRawAttributeValue, formatPower: String, formatNumber: String },
  })
  page.setData = (patch: object, callback?: () => void) => { Object.assign(page.data, patch); callback?.() }
  return { page, requests }
}

describe('miniapp attribute ranking modes', () => {
  it('formats raw combat attributes without numeric coercion or a percent suffix', () => {
    expect(formatRawAttributeValue('0')).toBe('0')
    expect(formatRawAttributeValue('900719925474099312345.067890123')).toBe('900719925474099312345.067890123')
    expect(formatRawAttributeValue(null)).toBe('—')
  })

  it('handles native checkbox-group changes with all exclusive and none combinable', () => {
    const { page } = fixture()
    page.data.memberAccess = true
    page.data.allianceTags = [{ key: 'A', name: '联盟甲' }, { key: 'B', name: '联盟乙' }]
    page.toggleAllianceFilter()
    page.changeAllianceCheckboxes({ detail: { value: ['all', 'A'] } })
    expect(page.data.draftAlliances).toEqual(['A'])
    expect(page.data.allAllianceChecked).toBe(false)
    expect(page.data.allianceTags[0].checked).toBe(true)
    page.changeAllianceCheckboxes({ detail: { value: ['A', 'none'] } })
    expect(page.data.noneAllianceChecked).toBe(true)
    page.changeAllianceCheckboxes({ detail: { value: ['A', 'none', 'all'] } })
    expect(page.data.draftAlliances).toEqual(['all'])
    expect(page.data.allianceTags.every((tag: { checked: boolean }) => !tag.checked)).toBe(true)
  })
  it('stages multiple alliances until confirm and preserves attribute sorting', async () => {
    const { page, requests } = fixture()
    page.data.memberAccess = true
    page.data.attributeMode = 'heal'
    page.data.sort = 'buff'
    page.data.direction = 'asc'
    page.toggleAllianceFilter()
    for (const alliance of ['A', 'B', 'none']) page.selectAlliance({ currentTarget: { dataset: { alliance } } })
    expect(requests).toHaveLength(0)
    expect(page.data.allianceFilterOpen).toBe(true)
    await page.confirmAlliances()
    expect(requests[0].searchParams.getAll('alliance')).toEqual(['A', 'B', 'none'])
    expect(requests[0].searchParams.get('attribute')).toBe('heal')
    expect(requests[0].searchParams.get('sort')).toBe('buff')
    expect(requests[0].searchParams.get('direction')).toBe('desc')
    expect(page.data.selectedAllianceLabel).toBe('已选 3 项')
    expect(page.data.allianceFilterOpen).toBe(false)
    page.toggleAllianceFilter()
    page.clearAlliances()
    page.toggleAllianceFilter()
    page.toggleAllianceFilter()
    expect(page.data.draftAlliances).toEqual(['A', 'B', 'none'])
    page.clearAlliances()
    await page.confirmAlliances()
    expect(requests.at(-1)?.searchParams.getAll('alliance')).toEqual(['all'])
  })
  it('matches website modes and requests paired heal values without treating zero as missing', async () => {
    const { page, requests } = fixture()
    page.data.memberAccess = true
    page.data.board = 'alliance_avg_bonus'
    page.data.sort = 'buff'
    page.data.direction = 'asc'
    await page.selectAttributeMode({ currentTarget: { dataset: { mode: 'heal' } } })
    expect(page.data.attributeModes.map((mode: { key: string; kind: string; label: string; first?: string; second?: string; sum?: string; unit: string }) => ({
      key: mode.key,
      kind: mode.kind,
      label: mode.label,
      first: mode.first,
      second: mode.second,
      sum: mode.sum,
      unit: mode.unit,
    }))).toEqual(RANKING_ATTRIBUTE_MODES.map(mode => ({
      key: mode.key,
      kind: mode.kind,
      label: mode.label,
      first: 'first' in mode ? mode.first : undefined,
      second: 'second' in mode ? mode.second : undefined,
      sum: 'sum' in mode ? mode.sum : undefined,
      unit: mode.unit,
    })))
    expect(requests[0].searchParams.get('attribute')).toBe('heal')
    expect(requests[0].searchParams.get('sort')).toBe('sum')
    expect(requests[0].searchParams.get('direction')).toBe('desc')
    expect(page.data.rows[0]).toMatchObject({ firstLabel: '平均强疗', secondLabel: '平均弱疗', firstText: '0%', secondText: '12%', primaryMetric: '12%' })
    expect(page.data.showBonusSort).toBe(true)
    expect(page.data.showPairedSort).toBe(true)
  })

  it.each([
    ['parry', '格挡', '抗格挡'],
    ['armor', '破甲', '抗破甲'],
  ])('rounds %s to two decimals without losing integer digits on member and alliance-average boards', async (mode, firstLabel, secondLabel) => {
    const first = '0'
    const second = '900719925474099312345.067890123'
    const sum = '123456789012345678901234567890.000123'
    const { page, requests } = fixture(url => {
      const board = url.searchParams.get('board')!
      const attributeMode = url.searchParams.get('attribute')!
      return Promise.resolve({
        limited: false,
        board,
        attributeMode,
        rows: [{
          board,
          attributeMode,
          attributeFirst: first,
          attributeSecond: second,
          attributeSum: sum,
          damageBuff: '444',
          damageReduction: '555',
          bonusSum: '999',
          avgDamageBuff: '666',
          avgDamageReduction: '777',
          avgBonusSum: '888',
        }],
      })
    })
    page.data.memberAccess = true

    for (const board of ['leader_bonus', 'alliance_avg_bonus']) {
      page.data.board = board
      await page.selectAttributeMode({ currentTarget: { dataset: { mode } } })
      expect(requests.at(-1)?.searchParams.get('attribute')).toBe(mode)
      expect(requests.at(-1)?.searchParams.get('board')).toBe(board)
      expect(page.data.rows[0]).toMatchObject({
        firstLabel: `${board === 'alliance_avg_bonus' ? '平均' : ''}${firstLabel}`,
        secondLabel: `${board === 'alliance_avg_bonus' ? '平均' : ''}${secondLabel}`,
        firstText: first,
        secondText: '900719925474099312345.07',
        primaryMetric: '123456789012345678901234567890',
      })
      for (const value of [page.data.rows[0].firstText, page.data.rows[0].secondText, page.data.rows[0].primaryMetric]) {
        expect(value).not.toContain('%')
      }
    }
  })

  it.each(['parry', 'armor'])('does not substitute legacy damage values for missing %s values', async (mode) => {
    const { page } = fixture(url => Promise.resolve({
      limited: false,
      board: url.searchParams.get('board'),
      attributeMode: mode,
      rows: [{
        board: url.searchParams.get('board'),
        attributeMode: mode,
        attributeFirst: null,
        attributeSecond: null,
        attributeSum: null,
        damageBuff: '111',
        damageReduction: '222',
        bonusSum: '333',
        avgDamageBuff: '444',
        avgDamageReduction: '555',
        avgBonusSum: '666',
      }],
    }))
    page.data.memberAccess = true
    page.data.board = 'leader_bonus'
    await page.selectAttributeMode({ currentTarget: { dataset: { mode } } })
    expect(page.data.rows[0]).toMatchObject({ firstText: '—', secondText: '—', primaryMetric: '—' })
  })

  it('requests and renders scalar world and spinal levels for the member attribute board', async () => {
    const { page, requests } = fixture(url => Promise.resolve({
      limited: false,
      board: 'leader_bonus',
      attributeMode: url.searchParams.get('attribute'),
      rows: [{
        board: 'leader_bonus',
        attributeMode: url.searchParams.get('attribute'),
        attributeValue: url.searchParams.get('attribute') === 'spinal' ? 7 : 0,
        playerName: '测试成员',
        allianceName: '测试妖盟',
      }],
    }))
    page.data.memberAccess = true
    page.data.board = 'leader_bonus'

    await page.selectAttributeMode({ currentTarget: { dataset: { mode: 'universe' } } })
    expect(requests[0].searchParams.get('attribute')).toBe('universe')
    expect(page.data.rows[0]).toMatchObject({
      isScalar: true,
      scalarLabel: '小世界',
      scalarText: '0级',
      primaryMetric: '0级',
    })
    expect(page.data.showBonusSort).toBe(true)
    expect(page.data.showPairedSort).toBe(false)
    expect(page.data.visibleAttributeModes.map((mode: { key: string }) => mode.key)).toEqual(RANKING_ATTRIBUTE_MODES.map(mode => mode.key))

    await page.selectAttributeMode({ currentTarget: { dataset: { mode: 'spinal' } } })
    expect(requests[1].searchParams.get('attribute')).toBe('spinal')
    expect(page.data.rows[0]).toMatchObject({ scalarLabel: '神脊', scalarText: '7阶', primaryMetric: '7阶' })
  })

  it('keeps scalar modes out of the alliance average attribute board', async () => {
    const { page } = fixture()
    page.data.memberAccess = true
    page.data.board = 'alliance_avg_bonus'
    page.data.attributeMode = 'universe'
    await page.load()
    expect(page.data.attributeMode).toBe('damage')
    expect(page.data.visibleAttributeModes.map((mode: { key: string }) => mode.key)).toEqual(
      RANKING_ATTRIBUTE_MODES.filter(mode => mode.kind !== 'scalar').map(mode => mode.key),
    )
    expect(page.data.showPairedSort).toBe(true)
  })

  it('selects and renders extra attributes on member and alliance boards', async () => {
    const { page, requests } = fixture(url => {
      const board = url.searchParams.get('board')!
      const attributeMode = url.searchParams.get('attribute')!
      return Promise.resolve({
        limited: false,
        board,
        attributeMode,
        rows: [{
          board,
          attributeMode,
          attributeValue: attributeMode === 'attack' ? '900719925474099312345' : '19050',
          playerName: '测试成员',
          allianceName: '测试妖盟',
        }],
      })
    })
    page.data.memberAccess = true
    page.data.board = 'leader_bonus'
    await page.selectExtraGroup({ currentTarget: { dataset: { group: 'battle' } } })
    expect(requests.at(-1)?.searchParams.get('attribute')).toBe('stun')
    await page.selectAttributeMode({ currentTarget: { dataset: { mode: 'dodge' } } })
    expect(page.data.attributeMode).toBe('dodge')
    expect(page.data.showPairedSort).toBe(false)
    expect(page.data.rows[0]).toMatchObject({
      isScalar: true,
      scalarLabel: '闪避',
      primaryMetric: '1,905%',
    })
    await page.selectAttributeMode({ currentTarget: { dataset: { mode: 'attack' } } })
    expect(page.data.rows[0]).toMatchObject({
      scalarLabel: '攻击',
      primaryMetric: '900719925474099312345',
    })

    page.data.board = 'alliance_avg_bonus'
    await page.selectAttributeMode({ currentTarget: { dataset: { mode: 'dodge' } } })
    expect(page.data.rows[0]).toMatchObject({
      scalarLabel: '闪避',
      primaryMetric: '1,905%',
      showAvgExtra: true,
      showAvgBonus: false,
    })
    expect(EXTRA_RANKING_ATTRIBUTE_MODES).toHaveLength(48)
  })
  it('ignores older responses after a rapid mode switch', async () => {
    const pending = new Map<string, (value: unknown) => void>()
    const { page } = fixture(url => new Promise(resolve => pending.set(url.searchParams.get('attribute')!, resolve)))
    page.data.memberAccess = true
    page.data.board = 'leader_bonus'
    const heal = page.selectAttributeMode({ currentTarget: { dataset: { mode: 'heal' } } })
    await vi.waitFor(() => expect(pending.has('heal')).toBe(true))
    const spirit = page.selectAttributeMode({ currentTarget: { dataset: { mode: 'spirit' } } })
    await vi.waitFor(() => expect(pending.has('spirit')).toBe(true))
    pending.get('spirit')!({ limited: false, attributeMode: 'spirit', rows: [{ board: 'leader_bonus', attributeFirst: 20, attributeSecond: 30, attributeSum: 50 }] })
    await spirit
    pending.get('heal')!({ limited: false, attributeMode: 'heal', rows: [{ board: 'leader_bonus', attributeFirst: 900, attributeSecond: 900, attributeSum: 1800 }] })
    await heal
    expect(page.data.attributeMode).toBe('spirit')
    expect(page.data.rows[0]).toMatchObject({ firstLabel: '强灵', primaryMetric: '5%' })
  })

  it('keeps member sorting descending when the same field is selected again', async () => {
    const { page, requests } = fixture()
    page.data.memberAccess = true
    page.data.board = 'leader_bonus'
    await page.selectAttributeMode({ currentTarget: { dataset: { mode: 'spirit' } } })
    expect(page.data.rows[0].firstLabel).toBe('强灵')
    expect(page.data.showBonusSort).toBe(true)
    await page.selectSort({ currentTarget: { dataset: { sort: 'buff' } } })
    expect(requests.at(-1)?.searchParams.get('sort')).toBe('buff')
    expect(requests.at(-1)?.searchParams.get('direction')).toBe('desc')
    await page.selectSort({ currentTarget: { dataset: { sort: 'buff' } } })
    expect(requests.at(-1)?.searchParams.get('sort')).toBe('buff')
    expect(requests.at(-1)?.searchParams.get('direction')).toBe('desc')
  })

  it('supports the alliance average attribute growth board with selectable days', async () => {
    const { page, requests } = fixture(url => {
      const board = url.searchParams.get('board')!
      const attributeMode = url.searchParams.get('attribute')!
      return Promise.resolve({
        limited: false,
        board,
        attributeMode,
        growthDays: Number(url.searchParams.get('days')),
        rows: [{
          board,
          attributeMode,
          growthDays: Number(url.searchParams.get('days')),
          attributeFirst: attributeMode === 'damage' ? '400' : null,
          attributeSecond: attributeMode === 'damage' ? '-40' : null,
          attributeSum: attributeMode === 'damage' ? '360' : null,
          attributeValue: attributeMode === 'damage'
            ? '360'
            : attributeMode === 'attack'
              ? '900719925474099312345'
              : attributeMode === 'universe'
                ? '114.453125'
                : '-0.25',
        }],
      })
    })
    page.data.memberAccess = true
    page.data.board = 'alliance_avg_bonus_growth'
    expect(page.data.boards.map((board: { key: string; label: string }) => `${board.key}:${board.label}`)).toContain('alliance_avg_bonus_growth:妖盟平均属性增幅榜')

    await page.load()
    expect(requests[0].searchParams.get('board')).toBe('alliance_avg_bonus_growth')
    expect(requests[0].searchParams.get('attribute')).toBe('damage')
    expect(requests[0].searchParams.get('days')).toBe('30')
    expect(page.data.showGrowthControls).toBe(true)
    expect(page.data.showBonusSort).toBe(true)
    expect(page.data.showPairedSort).toBe(true)
    expect(page.data.showTrimControls).toBe(true)
    expect(page.data.growthDayOptions).toHaveLength(5)
    expect(page.data.growthDayOptions.find((item: { value: number }) => item.value === 30).optionClass).toContain('ranking-option--active')
    expect(page.data.rows[0]).toMatchObject({
      showGrowthPaired: true,
      showGrowthScalar: false,
      primaryMetric: '+36%',
      growthFirstLabel: '近30日 平均增伤增幅',
      growthFirstText: '+40%',
      growthSecondLabel: '平均减伤增幅',
      growthSecondText: '-4%',
    })

    await page.selectGrowthDays({ currentTarget: { dataset: { days: '7' } } })
    expect(requests.at(-1)?.searchParams.get('days')).toBe('7')
    expect(page.data.growthDays).toBe(7)
    expect(page.data.rows[0].growthFirstLabel).toBe('近7日 平均增伤增幅')

    await page.selectAttributeMode({ currentTarget: { dataset: { mode: 'dodge' } } })
    expect(requests.at(-1)?.searchParams.get('attribute')).toBe('dodge')
    expect(requests.at(-1)?.searchParams.get('days')).toBe('7')
    expect(page.data.showPairedSort).toBe(false)
    expect(page.data.rows[0]).toMatchObject({
      showGrowthPaired: false,
      showGrowthScalar: true,
      primaryMetric: '-0.03%',
      growthScalarLabel: '近7日 平均闪避增幅',
    })

    await page.selectAttributeMode({ currentTarget: { dataset: { mode: 'attack' } } })
    expect(page.data.rows[0]).toMatchObject({
      showGrowthScalar: true,
      primaryMetric: '+900719925474099312345',
      growthScalarLabel: '近7日 平均攻击增幅',
    })

    await page.selectAttributeMode({ currentTarget: { dataset: { mode: 'universe' } } })
    expect(requests.at(-1)?.searchParams.get('attribute')).toBe('universe')
    expect(page.data.rows[0]).toMatchObject({
      showGrowthScalar: true,
      primaryMetric: '+114.45级',
      growthScalarLabel: '近7日 平均小世界增幅',
    })

    page.data.attributeMode = 'damage'
    page.data.board = 'alliance_avg_bonus'
    await page.load()
    expect(requests.at(-1)?.searchParams.get('days')).toBeNull()
    expect(page.data.showGrowthControls).toBe(false)
  })

  it('uses the selected attribute as the primary metric for alliance and member boards', async () => {
    const { page } = fixture(url => Promise.resolve({
      limited: false,
      attributeMode: 'damage',
      rows: [{
        board: url.searchParams.get('board'),
        attributeMode: 'damage',
        attributeFirst: 10,
        attributeSecond: 90,
        attributeSum: 100,
      }],
    }))
    page.data.memberAccess = true
    page.data.board = 'alliance_avg_bonus'
    page.data.sort = 'buff'
    page.data.direction = 'desc'
    await page.load()
    expect(page.data.rows[0].primaryMetric).toBe('1%')

    page.data.board = 'leader_bonus'
    page.data.sort = 'reduction'
    await page.load()
    expect(page.data.rows[0].primaryMetric).toBe('9%')
  })
})
