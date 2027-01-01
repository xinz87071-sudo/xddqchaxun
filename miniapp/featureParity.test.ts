import fs from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

function page(route: string, get = vi.fn(), identity: any = { bound: true, siteUser: { role: 'member' } }, wx = {}, exporter = {}) {
  let definition: any
  const format = { exports: {} }
  const read = (file: string) => fs.readFileSync(new URL(file, import.meta.url), 'utf8')
  vm.runInNewContext(read('./services/format.js'), { module: format })
  const crossRegionCards = { exports: {} }
  vm.runInNewContext(read('./services/crossRegionCards.js'), { module: crossRegionCards, require: () => format.exports })
  const playerCompareChart = { exports: {} }
  vm.runInNewContext(read('./services/playerCompareChart.js'), { module: playerCompareChart })
  const extraAttributes = { exports: {} }
  vm.runInNewContext(read('./services/extraAttributes.js'), { module: extraAttributes })
  const memberAttributes = { exports: {} }
  vm.runInNewContext(read('./services/memberAttributes.js'), {
    module: memberAttributes, exports: memberAttributes.exports,
    require: (name: string) => name.endsWith('/format') ? format.exports : extraAttributes.exports,
  })
  const deps: Record<string, object> = {
    api: { get, post: async (_path: string, body: unknown) => body },
    auth: { ensureLogin: async () => identity, readStoredIdentity: () => identity }, theme: { syncPage() {} }, format: format.exports,
    share: { createShareMessage: () => ({ title: '问鼎台', path: '/pages/index/index' }) }, mobileExport: exporter, crossRegionCards: crossRegionCards.exports, playerCompareChart: playerCompareChart.exports,
    extraAttributes: extraAttributes.exports, memberAttributes: memberAttributes.exports,
  }
  vm.runInNewContext(read(`./pages/${route}/index.js`), {
    Page: (value: object) => { definition = value }, wx,
    require: (name: string) => deps[name.split('/').at(-1)!],
  })
  return Object.assign(definition, {
    setData(update: object, next?: () => void) { Object.assign(this.data, update); next?.() },
  })
}

const event = (key: string) => ({ currentTarget: { dataset: { key } } })

describe('miniapp homepage feature parity', () => {
  it('registers both new homepage routes with complete page assets', () => {
    const app = JSON.parse(fs.readFileSync(new URL('./app.json', import.meta.url), 'utf8'))
    for (const route of ['pages/player-compare/index', 'pages/guild-trends/index']) {
      expect(app.pages).toContain(route)
      for (const extension of ['js', 'json', 'wxml', 'wxss']) expect(fs.existsSync(new URL(`./${route}.${extension}`, import.meta.url))).toBe(true)
    }
  })

  it.each([
    ['member', true, true, false],
    ['admin', false, true, false],
    ['member', false, true, false],
    ['user', false, false, false],
    ['member', false, true, true],
  ] as const)('links every guild detail to its own trend target (%s, own=%s, premium=%s, review=%s)', async (role, ownGuild, premium, reviewAccess) => {
    const route = { regionId: '408', unionId: '3100040043' }
    const navigateTo = vi.fn()
    const p = page('guild-detail', vi.fn().mockResolvedValue({ guild: { name: '妖盟甲' }, access: { premium, ownGuild } }),
      { bound: true, siteUser: { role }, reviewAccess }, { navigateTo }, { guildExportOptions: () => [] })
    p.drawCharts = vi.fn()
    p.loadHistory = vi.fn()
    p._regionId = Number(route.regionId)
    p._unionId = route.unionId
    await p.load()
    p.openGuildTrends()
    expect(navigateTo).toHaveBeenCalledWith({
      url: '/pages/guild-trends/index?fromDetail=1&regionId=408&unionId=3100040043',
    })
  })

  it('keeps the detail target when reloading trend data and goes back to the same detail page', async () => {
    const get = vi.fn().mockResolvedValue({ guildName: '妖盟甲' })
    const navigateBack = vi.fn()
    const p = page('guild-trends', get, { bound: true, siteUser: { role: 'member' } }, { navigateBack })
    await p.onLoad({ fromDetail: '1', regionId: '408', unionId: '3100040043' })
    p._range = { startDate: '2026-12-01', endDate: '2026-12-05' }
    await p.reload()
    expect(get.mock.calls).toEqual([
      ['/api/mini/data/guild/trends?regionId=408&unionId=3100040043'],
      ['/api/mini/data/guild/trends?regionId=408&unionId=3100040043&startDate=2026-12-01&endDate=2026-12-05'],
    ])
    p.backToGuild()
    expect(navigateBack).toHaveBeenCalledWith({ delta: 1 })
  })

  it('compares up to four unique players, real dates, and exports the visible columns', async () => {
    const shareCsv = vi.fn()
    const shareComparisonImage = vi.fn()
    const get = vi.fn(async (path: string) => path.includes('/history?') ? { rows: [
      { recorded_at: '2026-12-01T00:00:00Z', damage_buff: 101, source_kind: 'prior-day' },
      { recorded_at: '2026-12-02T09:00:00Z', damage_buff: 102 },
      { recorded_at: '2026-12-02T10:00:00Z', damage_buff: 104 },
      { recorded_at: '2026-12-03T10:00:00Z', damage_buff: 108 },
    ] } : { access: { premium: true }, guild: { name: '本盟' }, members: [{ id: 'm-1', role_name: '甲', damage_buff: 108 }] })
    const p = page('player-compare', get, undefined, {}, { shareCsv, shareComparisonImage })
    await p.onLoad({ regionId: 1, unionId: '31', memberId: 'm-1' })
    expect(p.data.players.map((row: any) => row.name)).toEqual(['甲'])
    expect(p.data.rows).toEqual([])
    p.addPlayer(p.data.players[0])
    expect(p.data.players).toHaveLength(1)
    for (let i = 2; i <= 5; i++) p.addPlayer({ key: `1/31/m-${i}`, name: `成员${i}`, values: { damage_buff: 100 + i } })
    expect(p.data.players).toHaveLength(4)
    expect(p.data.columns).toHaveLength(4)
    expect(p.data.chartPlayers).toHaveLength(4)
    expect(p.data.chartPlayers[0].leading).toBe(1)
    p.focusChartPlayer({ detail: { key: p.data.chartPlayers[2].key } })
    expect(p.data.chartPlayers[2].focused).toBe(true)
    await p.exportResult({ currentTarget: { dataset: { kind: 'csv' } } })
    expect(shareCsv.mock.calls[0]?.[1]?.[0]).toEqual(['属性', '甲', '成员2', '成员3', '成员4'])
    p.switchComparison(event('history'))
    await p.loadHistory(0)
    expect(p.data.dates).toEqual(['2026-12-02', '2026-12-03'])
    expect(p.data.rows[0].values.map((row: any) => row.text)).toEqual(['10.4%', '10.8%'])
    expect(p.data.chartPlayers.map((player: any) => player.name)).toEqual(['A · 2026-12-02', 'B · 2026-12-03'])
    expect(p.data.rows[0].values.every((value: any) => !value.leader)).toBe(true)
    await p.exportResult({ currentTarget: { dataset: { kind: 'image' } } })
    expect(shareComparisonImage.mock.calls[0]?.[1]).toEqual(['属性', 'A · 2026-12-02', 'B · 2026-12-03', '变化 B − A'])
    expect(shareComparisonImage.mock.calls[0]?.[2][0].at(-1)).toBe('+0.4 个百分点')
  })

  it('shows extended attributes from guild and history maps with exact percent and integer units', async () => {
    const get = vi.fn(async (path: string) => path.includes('/history?')
      ? { rows: [
        { recorded_at: '2026-12-02T09:00:00Z', damage_buff: 102, extra_attributes: { dodge: '1234', beast_suppress: '80' } },
        { recorded_at: '2026-12-03T10:00:00Z', damage_buff: 108, extra_attributes: { dodge: '1254', beast_suppress: '100' } },
      ] }
      : { access: { premium: true }, guild: { name: '本盟' }, members: [
        { id: 'm-1', role_name: '甲', damage_buff: 108, extra_attributes: { dodge: '1250', beast_suppress: '90' } },
      ] })
    const p = page('player-compare', get)
    await p.onLoad({ regionId: 1, unionId: '31', memberId: 'm-1' })
    const extra = p.data.players[0]
    p.addPlayer({ ...extra, key: '1/31/m-2', name: '乙', values: { damage_buff: 100, extraAttributes: { dodge: '1000', beast_suppress: '70' } } })
    p.chooseGroup(event('battle'))
    expect(p.data.rows.map((row: any) => row.key)).toEqual(['stun', 'crit', 'combo', 'counter', 'dodge', 'lifesteal'])
    const dodge = p.data.rows.find((row: any) => row.key === 'dodge')
    expect(dodge.label).toBe('闪避')
    expect(dodge.values.map((value: any) => value.text)).toEqual(['125.0%', '100.0%'])
    p.chooseGroup(event('beast'))
    expect(p.data.rows.find((row: any) => row.key === 'beast_suppress').values.map((value: any) => value.text)).toEqual(['90', '70'])
    expect(p.data.rows[0].values[0].leader).toBe(true)
    p.switchComparison(event('history'))
    await p.loadHistory(0)
    expect(p.data.rows.map((row: any) => row.key)).toEqual(['beast_suppress', 'resist_beast_suppress', 'beast_inspire', 'resist_beast_inspire'])
    expect(p.data.rows[0].values.map((value: any) => value.text)).toEqual(['80', '100'])
    p.chooseGroup(event('battle'))
    expect(p.data.rows.find((row: any) => row.key === 'dodge').values.map((value: any) => value.text)).toEqual(['123.4%', '125.4%'])
    expect(p.data.rows.find((row: any) => row.key === 'dodge').delta).toBe('+2 个百分点')
    expect(p.data.rows.find((row: any) => row.key === 'crit').delta).toBe('—')
    const options = p.data.favoriteSections.flatMap((section: any) => section.options)
    expect(options.some((item: any) => item.key === 'attack')).toBe(false)
    expect(new Set(options.map((item: any) => item.key)).size).toBe(54)
    p.chooseGroup(event('common'))
    expect(p.data.rows).toHaveLength(10)
    p.chooseGroup(event('all'))
    expect(p.data.rows).toHaveLength(54)
    p.pickGroup({ detail: { value: p.data.customGroups.findIndex((g: any) => g.key === 'beast') } })
    expect(p.data.rows[0].delta).toBe('+20')
  })

  it('does not let a review identity export comparison data', async () => {
    const exporter = { shareCsv: vi.fn() }
    const p = page('player-compare', vi.fn(), { bound: true, reviewAccess: true, siteUser: { role: 'member' } }, {}, exporter)
    await p.onLoad()
    p.data.rows = [{ label: '增伤', values: [] }]
    await p.exportResult({ currentTarget: { dataset: { kind: 'csv' } } })
    expect(p.data.canExport).toBe(false)
    expect(exporter.shareCsv).not.toHaveBeenCalled()
  })

  it('renders the website comparison legend, radar, relative bars, and ranked value table', () => {
    const componentConfig = JSON.parse(fs.readFileSync(new URL('./components/player-compare-chart/index.json', import.meta.url), 'utf8'))
    const componentView = fs.readFileSync(new URL('./components/player-compare-chart/index.wxml', import.meta.url), 'utf8')
    const pageConfig = JSON.parse(fs.readFileSync(new URL('./pages/player-compare/index.json', import.meta.url), 'utf8'))
    const pageView = fs.readFileSync(new URL('./pages/player-compare/index.wxml', import.meta.url), 'utf8')
    expect(componentConfig.component).toBe(true)
    expect(pageConfig.usingComponents['player-compare-chart']).toBe('/components/player-compare-chart/index')
    expect(pageView).toContain('<player-compare-chart')
    expect(pageView).toContain('bind:focus="focusChartPlayer"')
    expect(componentView).toContain('<canvas wx:if="{{rows.length >= 3 && rows.length <= 12}}" type="2d"')
    expect(componentView).toContain('pc-legend-chip')
    expect(componentView).toContain('pc-meter-track')
    expect(componentView).toContain('领先项数')
    expect(componentView).toContain('属性相对条图')
  })

  it('opens the shared cross-server alliance grid directly and selects members by source guild', async () => {
    const tag = { name: '长生联盟', color: '#008800' }
    const first = {
      id: 400, label: '前段跨服', minSid: 21, maxSid: 32,
      alliances: [
        { unionId: '31', name: '长生甲', allianceTag: tag, sourceRegionId: 401, totalPower: '9007199254740992' },
        { unionId: '32', name: '异色同名', allianceTag: { ...tag, color: '#000088' }, sourceRegionId: 401 },
        { unionId: '33', name: '无标签妖盟', sourceRegionId: 401, totalPower: '100' },
      ],
    }
    const second = { id: 420, label: '后段跨服', minSid: 33, maxSid: 44,
      alliances: [{ unionId: '35', name: '长生乙', allianceTag: tag, sourceRegionId: 421, totalPower: '9007199254740993' }] }
    const get = vi.fn(async (path: string) => {
      if (path === '/api/mini/data/cross/regions?limit=100') return { rows: [first], total: 2 }
      if (path === '/api/mini/data/cross/regions?limit=100&offset=1') return { rows: [second], total: 2 }
      if (path === '/api/mini/data/cross/421/union/35') return { access: { premium: true }, guild: { name: '长生乙' }, members: [{ id: 'm-1', role_name: '道友' }] }
      if (path === '/api/mini/data/cross/401/union/33') return { access: { premium: true }, guild: { name: '无标签妖盟' }, members: [{ id: 'm-2', role_name: '未分组道友' }] }
      throw new Error(`Unexpected request: ${path}`)
    })
    const p = page('player-compare', get)
    await p.onLoad()
    const loading = p.chooseMode(event('region'))
    expect(p.data.regionPickerOpen).toBe(true)
    expect(p.data.regionLoading).toBe(true)
    await loading
    expect(p.data.allianceTags).toEqual(expect.arrayContaining([expect.objectContaining({ name: tag.name, summary: '21-44山头 · 2盟' })]))
    p.toggleRegionAlliance(event('none'))
    p.continueToRegionGuilds()
    expect(p.data.regionGuilds.map((row: any) => row.name)).toEqual(['无标签妖盟'])
    expect(p.data.regionGuilds[0].powerText).toBe('100')
    p.toggleRegionGuild(event('401/33'))
    await p.continueToRegionMembers()
    expect(p.data.regionStep).toBe('members')
    expect(p.data.regionMemberGroups.map((group: any) => group.guild.name)).toEqual(['无标签妖盟'])
    p.addCandidate(event('401/33/m-2'))
    expect(p.data.players.map((row: any) => row.name)).toEqual(['未分组道友'])
    p.backToRegionGuilds()
    expect(p.data.regionPickerOpen).toBe(true)
    expect(p.data.regionGuilds.map((row: any) => row.name)).toEqual(['无标签妖盟'])
    const compareView = fs.readFileSync(new URL('./pages/player-compare/index.wxml', import.meta.url), 'utf8')
    expect(compareView).toContain('class="pc-member-grid"')
    expect(compareView).toContain('class="pc-member-option"')
    expect(compareView).toContain('<text class="pc-member-name">{{item.name}}</text>')
    const memberDialog = compareView.slice(compareView.indexOf('<view wx:elif="{{chooser}}"'))
    expect(memberDialog).not.toContain('{{item.guild}}')
    expect(fs.readFileSync(new URL('./pages/player-compare/index.wxss', import.meta.url), 'utf8')).toContain('.pc-empty-hint { color: var(--fg-secondary); font-size: 20rpx;')
    expect(get.mock.calls.map(([url]) => url)).toEqual([
      '/api/mini/data/cross/regions?limit=100', '/api/mini/data/cross/regions?limit=100&offset=1', '/api/mini/data/cross/401/union/33',
    ])
    for (const route of ['player-compare', 'cross']) {
      const markup = fs.readFileSync(new URL(`./pages/${route}/index.wxml`, import.meta.url), 'utf8')
      expect(markup).toContain(route === 'cross' ? 'is="cross-alliance-options"' : 'is="cross-alliance-multi-options"')
      expect(markup).toContain('cross-alliance-options.wxml')
    }
  })

  it('selects multiple alliances and power-sorted guilds, then compares members across them', async () => {
    const firstTag = { name: '长生联盟', color: '#008800' }
    const secondTag = { name: '青云联盟', color: '#000088' }
    const regions = [
      { id: 400, label: '前段跨服', minSid: 21, maxSid: 32, alliances: [
        { unionId: '31', name: '长生甲', allianceTag: firstTag, sourceRegionId: 401, totalPower: '9007199254740992' },
        { unionId: '32', name: '青云甲', allianceTag: secondTag, sourceRegionId: 401, totalPower: '9007199254740993' },
      ] },
      { id: 420, label: '后段跨服', minSid: 33, maxSid: 44, alliances: [
        { unionId: '35', name: '长生乙', allianceTag: firstTag, sourceRegionId: 421, totalPower: '9007199254740994' },
        { unionId: '36', name: '未选联盟妖盟', allianceTag: { name: '火云联盟', color: '#880000' }, sourceRegionId: 421, totalPower: '99999999999999999' },
      ] },
    ]
    const get = vi.fn(async (path: string) => {
      if (path === '/api/mini/data/cross/regions?limit=100') return { rows: regions, total: regions.length }
      if (path === '/api/mini/data/cross/421/union/35') return {
        access: { premium: true }, guild: { name: '长生乙' },
        members: [{ id: 'm-1', role_name: '乙道友', latest_power: '200', damage_buff: '130', parry: '600' }],
      }
      if (path === '/api/mini/data/cross/401/union/31') return {
        access: { premium: true }, guild: { name: '长生甲' },
        members: [{ id: 'm-2', role_name: '甲道友', latest_power: '100', damage_buff: '110', parry: '700' }],
      }
      throw new Error(`Unexpected request: ${path}`)
    })
    const p = page('player-compare', get)
    await p.onLoad()
    await p.chooseMode(event('region'))
    const allianceKeys = p.data.allianceTags.map((row: any) => row.key)
    p.toggleRegionAlliance({ currentTarget: { dataset: { key: allianceKeys.find((key: string) => key.startsWith('长生联盟')) } } })
    p.toggleRegionAlliance({ currentTarget: { dataset: { key: allianceKeys.find((key: string) => key.startsWith('青云联盟')) } } })
    expect(p.data.selectedAllianceKeys).toHaveLength(2)
    p.continueToRegionGuilds()
    expect(p.data.regionStep).toBe('guilds')
    expect(p.data.regionGuilds.map((row: any) => row.name)).toEqual(['长生乙', '青云甲', '长生甲'])
    expect(p.data.regionGuilds.map((row: any) => row.key)).toEqual(['421/35', '401/32', '401/31'])
    p.toggleRegionGuild(event('421/35'))
    p.toggleRegionGuild(event('401/31'))
    expect(p.data.selectedGuildKeys).toEqual(['421/35', '401/31'])
    await p.continueToRegionMembers()
    expect(p.data.regionStep).toBe('members')
    expect(p.data.regionMemberGroups.map((group: any) => group.guild.name)).toEqual(['长生乙', '长生甲'])
    expect(p.data.regionMemberGroups.flatMap((group: any) => group.members.map((row: any) => row.name))).toEqual(['乙道友', '甲道友'])
    p.addCandidate(event('421/35/m-1'))
    p.addCandidate(event('401/31/m-2'))
    expect(p.data.players.map((row: any) => row.name)).toEqual(['乙道友', '甲道友'])
    expect(p.data.chartPlayers.map((row: any) => row.name)).toEqual(['乙道友', '甲道友'])
    expect(p.data.rows.find((row: any) => row.key === 'damage_buff').values.map((row: any) => row.leader)).toEqual([true, false])
    p.doneRegionMemberSelection()
    expect(p.data.regionPickerOpen).toBe(false)
    expect(get.mock.calls.map(([url]) => url)).toEqual([
      '/api/mini/data/cross/regions?limit=100',
      '/api/mini/data/cross/421/union/35',
      '/api/mini/data/cross/401/union/31',
    ])
  })

  it('does not reopen or populate the region picker after it is closed during loading', async () => {
    let complete!: (reply: object) => void
    const get = vi.fn(() => new Promise<object>(resolve => { complete = resolve }))
    const p = page('player-compare', get)
    await p.onLoad()
    const pending = p.chooseMode(event('region'))
    p.closeRegionPicker()
    complete({ rows: [], total: 0 })
    await pending
    expect(p.data.regionPickerOpen).toBe(false)
    expect(p.data.regionLoading).toBe(false)
  })

  it('retries an unavailable alliance list without using a global keyword search', async () => {
    const get = vi.fn()
      .mockRejectedValueOnce(new Error('network unavailable'))
      .mockResolvedValueOnce({ rows: [], total: 0 })
    const p = page('player-compare', get)
    await p.onLoad()
    await p.chooseMode(event('region'))
    expect(p.data.regionPickerOpen).toBe(true)
    expect(p.data.regionError).toBe('联盟列表读取失败，请重试')
    await p.openAlliancePicker()
    expect(p.data.regionError).toBe('')
    expect(p.data.allianceTags).toEqual([])
    expect(get.mock.calls.map(([url]) => url)).toEqual(Array(2).fill('/api/mini/data/cross/regions?limit=100'))
  })

  it('matches website trend modes, selectable attributes, missing samples, and calendar ranges', async () => {
    const get = vi.fn(async (path: string) => path === '/api/mini/preferences/attribute-trend'
      ? { identityId: 4, accountId: 8, columns: null } : ({ guildName: '测试妖盟', memberCount: 3,
      startDate: path.includes('view=bonus') || path.includes('startDate=2026-12-02') ? '2026-12-02' : '2026-12-01', endDate: '2026-12-05',
      availableDates: ['2026-12-01','2026-12-05'], bonusAvailableDates: ['2026-12-02','2026-12-04','2026-12-05'],
      power: { rows: [{ name: '低', powerDelta: '9007199254740992', powerDeltaPercent: 12 }, { name: '高', powerDelta: '9007199254740993', powerDeltaPercent: 3 }] },
      bonus: { rows: [
        { name: '高', attributes: { damage_buff: { current: '130', delta: '20' }, damage_reduction: { current: '60', delta: null }, parry: { current: '9007199254740993', delta: '2' } } },
        { name: '低', attributes: { damage_buff: { current: '140', delta: '0' }, damage_reduction: { current: '62', delta: '10' }, parry: { current: '9007199254740992', delta: '0' } } },
        { name: '缺样本', attributes: { damage_buff: { current: '80', delta: null }, damage_reduction: { current: '50', delta: '0' } } },
      ] },
    }))
    const p = page('guild-trends', get, { identityId: 4, bound: true, siteUser: { id: 8 } })
    const dataset = (data: object) => ({ currentTarget: { dataset: data } })
    await p.onLoad()
    expect(p.data.rows[0].cells.find((c: any) => c.key === 'powerDelta').text).toBe('+12%')
    p.changePowerMode(dataset({ mode: 'power' }))
    p.changeSort(dataset({ key: 'powerDelta' }))
    p.changeSort(dataset({ key: 'powerDelta' }))
    expect(p.data.rows.map((row: any) => row.cells[0].text)).toEqual(['高', '低'])
    await p.changeView(dataset({ view: 'bonus' }))
    expect(p.data.startDate).toBe('2026-12-02')
    expect(p.data.cards.slice(0, 3).map((card: any) => card.value)).toEqual(['2 / 3 人', '+1%', '+0.5%'])
    expect(p.data.rows.map((row: any) => row.cells.find((c: any) => c.key === 'damage_buff.delta').text)).toEqual(['+2%', '0', '—'])
    p.toggleAttribute(dataset({ key: 'parry.current' }))
    p.changeSort(dataset({ key: 'parry.current' }))
    expect(p.data.rows.map((row: any) => row.cells[0].text)).toEqual(['低', '高', '缺样本'])
    p.toggleAttribute(dataset({ key: 'parry.current' }))
    expect(p.data.rows.map((row: any) => row.cells[0].text)).toEqual(['高', '低', '缺样本'])
    p.openCalendar(dataset({ endpoint: 'start' }))
    expect(p.data.calendar.days.filter((d: any) => d.selectable).map((d: any) => d.date)).toEqual(['2026-12-02', '2026-12-04'])
    await p.selectDate(dataset({ date: '2026-12-03' }))
    await p.selectDate(dataset({ date: '2026-12-04' }))
    expect(p.data.calendar).toBeNull()
    const paths = get.mock.calls.map(([path]) => path)
    expect(paths.filter(path => path.startsWith('/api/mini/data/'))).toEqual(['/api/mini/data/guild/trends','/api/mini/data/guild/trends?view=bonus','/api/mini/data/guild/trends?startDate=2026-12-04&endDate=2026-12-05'])
    expect(paths.filter(path => path === '/api/mini/preferences/attribute-trend')).toHaveLength(1)
  })
})

describe('Jiuyou share scope', () => {
  const capture = { eventMonth: '2026-11', weekIndex: 4, zone: 2, half: 'final', groups: [
    { label: '神威10组', tier: 'divine', settled: true, alliances: [] },
    { label: '神威2组', tier: 'divine', settled: true, alliances: [] },
  ] }
  const response = { capture, navigation: { eventMonth: capture.eventMonth, weekIndex: 4, periods: [{ eventMonth: capture.eventMonth, weeks: [4], finalWeeks: [4] }], rows: [{ zone: 2, half: 'final' }] } }
  it('round trips the selected final group and preserves an explicitly shared initial view', async () => {
    const get = vi.fn(async () => response)
    const pageScrollTo = vi.fn()
    const src = page('jiuyou', get)
    Object.assign(src.data, { capture, loading: false, eventMonth: '2026-11', view: 'groups', weekIndex: 4, zone: 2, half: 'final', groupLabel: '神威10组', resultView: 'seed' })
    const payload = src.onShareAppMessage()
    const url = new URL(payload.path, 'https://fixture.invalid')
    expect(url.pathname).toBe('/pages/jiuyou/index')
    const query = Object.fromEntries(url.searchParams)
    const dst = page('jiuyou', get, undefined, {
      getEnterOptionsSync: () => ({ path: url.pathname, query }),
      pageScrollTo,
      createSelectorQuery() {
        const measurement = {
          selectAll: () => ({ boundingClientRect: () => measurement }),
          select: () => ({ boundingClientRect: () => measurement }),
          selectViewport: () => ({ scrollOffset: () => measurement }),
          exec: (callback: (results: unknown[]) => void) => callback([[{ top: 120 }, { top: 380 }], { scrollTop: 0 }, { bottom: 800 }]),
        }
        return measurement
      },
    })
    await dst.onLoad(query)
    dst.onShow()
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenLastCalledWith('/api/mini/data/jiuyou?eventMonth=2026-11&weekIndex=4&zone=2&half=final')
    expect(dst.data).toMatchObject({ groupLabel: '神威10组', selectedGroupIndex: 1, resultView: 'seed', finalPhase: true })
    expect(dst.data.visibleGroups).toMatchObject([
      { label: '神威2组', resultView: 'settled' },
      { label: '神威10组', resultView: 'seed' },
    ])
    expect(pageScrollTo).toHaveBeenCalledTimes(1)
    expect(pageScrollTo.mock.calls[0][0].scrollTop).toBeGreaterThan(120)
    dst.onPageScroll({ scrollTop: 0 })
    const afterScroll = new URL(dst.onShareAppMessage().path, 'https://fixture.invalid').searchParams
    expect(afterScroll.get('group')).toBe('神威2组')
    expect(afterScroll.get('result')).toBe('settled')
  })
  it('ignores invalid share parameters and falls back when a once-valid capture is unavailable', async () => {
    const get = vi.fn(async () => response)
    const invalid = page('jiuyou', get)
    await invalid.onLoad({ jy: '1', view: 'groups', eventMonth: '2026-11', weekIndex: '99', zone: '99', half: 'final' })
    expect(get).toHaveBeenLastCalledWith('/api/mini/data/jiuyou?zone=1&half=upper')
    const stale = page('jiuyou', get)
    await stale.onLoad({ jy: '1', view: 'groups', eventMonth: '2026-09', weekIndex: '4', zone: '2', half: 'final', group: '旧组' })
    expect(get).toHaveBeenLastCalledWith('/api/mini/data/jiuyou?zone=1&half=upper')
  })
})


describe('Jiuyou forecast and zone board', () => {
  const base = {
    capture: { eventMonth: '2026-12', weekIndex: 3, zone: 1, half: 'upper',
      groups: [{ label: '神威A', tier: 'divine', alliances: [{ name: '本周名单', seedRank: 1 }] }] },
    navigation: { eventMonth: '2026-12', weekIndex: 3, periods: [{ eventMonth: '2026-12', weeks: [1, 2, 3, 4], finalWeeks: [4] }],
      rows: [{ zone: 1, half: 'upper' }, { zone: 1, half: 'lower' }] },
    monthly: { rows: [] },
  }
  const forecast = { eventMonth: '2026-12', fromWeek: 3, targetWeek: 4, zone: 1, half: 'upper',
    groups: [{ label: '精锐A', tier: 'elite', members: [{ seed: 1, name: '下周名单', power: '888', guildPath: '/guild/cross/7/abc' }] }] }
  const tab = (view: string) => ({ currentTarget: { dataset: { view } } })
  it('uses the published forecast, links to guilds and shares the selected week without showing current groups', async () => {
    const get = vi.fn().mockResolvedValue({ ...base, forecast })
    const navigateTo = vi.fn()
    const p = page('jiuyou', get, undefined, { navigateTo })
    await p.onLoad()
    await p.changeView(tab('forecast'))
    expect(get.mock.lastCall?.[0]).toContain('view=forecast&weekIndex=3&zone=1&half=upper')
    expect(p.data.visibleGroups[0].alliances[0]).toMatchObject({ name: '下周名单', seedRank: 1 })
    expect(p.data.selectedWeekLabel).toBe('第 4 周预测')
    expect(p.data.weekOptions).toHaveLength(3)
    const url = new URL(p.onShareAppMessage().path, 'https://fixture.invalid')
    expect(url.searchParams.get('view')).toBe('forecast')
    const target = page('jiuyou', get)
    await target.onLoad(Object.fromEntries(url.searchParams))
    expect(target.data.selectedGroupLabel).toBe('精锐A')
    p.openGuild({ currentTarget: { dataset: { guildPath: p.data.visibleGroups[0].alliances[0].guildPath } } })
    expect(navigateTo).toHaveBeenCalledWith({ url: '/pages/guild-detail/index?regionId=7&unionId=abc' })
    await p.changeView(tab('groups'))
    expect(p.data.visibleGroups[0].alliances[0].name).toBe('本周名单')
  })
  it('drops missing or mismatched predictions and never offers a fifth week from the final', async () => {
    const get = vi.fn().mockResolvedValue(base)
    const p = page('jiuyou', get)
    await p.onLoad()
    Object.assign(p.data, { half: 'final', finalPhase: true, weekIndex: 4 })
    await p.changeView(tab('forecast'))
    expect(p.data.weekIndex).toBe(3)
    expect(p.data.finalPhase).toBe(false)
    expect(p.data.visibleGroups).toEqual([])
    for (const wrong of [{ half: 'lower' }, { zone: 2 }, { fromWeek: 2 }, { eventMonth: '2026-11' }]) {
      get.mockResolvedValueOnce({ ...base, forecast: { ...forecast, ...wrong } })
      await p.load()
      expect(p.data.visibleGroups).toEqual([])
    }
  })
  it('keeps a shared older zone when the latest week only has another zone and switches boards', async () => {
    const get = vi.fn().mockImplementation(async (path: string) => {
      const zone = Number(new URL(path, 'https://fixture.invalid').searchParams.get('zone'))
      return { ...base, capture: null, zonePower: { zone, eventMonth: '2026-12', availableZones: [1, 8],
        weekIndex: zone === 8 ? 2 : 3, rows: [{ rank: 1, name: '参赛盟' + zone, half: 'lower', power: '7500' }] } }
    })
    const p = page('jiuyou', get)
    await p.onLoad({ jy: '1', view: 'power', eventMonth: '2026-12', zone: '8' })
    expect(p.data.zoneOptions.map((option: any) => option.value)).toEqual(['1', '8'])
    expect(p.data.selectedZoneLabel).toBe('第 8 战区')
    expect(p.data.zoneBoard).toMatchObject({ zone: 8, weekIndex: 2, range: '山头范围暂缺' })
    expect(p.onShareAppMessage().path).toContain('view=power&zone=8')
    p.selectZone({ detail: { value: '0' } })
    await vi.waitFor(() => expect(p.data.zoneBoard?.rows[0].name).toBe('参赛盟1'))
    expect(p.data.selectedZoneLabel).toBe('第 1 战区')
  })

  it('loads the available zone after a month change and keeps refresh valid on an empty board', async () => {
    const empty = { zone: 1, eventMonth: '2026-12', availableZones: [8], rows: [] }
    const get = vi.fn()
      .mockResolvedValueOnce({ ...base, zonePower: empty })
      .mockResolvedValueOnce({ ...base, zonePower: { ...empty, zone: 8, rows: [{ name: '第八战区', power: '9' }] } })
      .mockResolvedValue({ ...base, zonePower: { ...empty, zone: 8, availableZones: [] } })
    const p = page('jiuyou', get)
    await p.onLoad({ jy: '1', view: 'power', eventMonth: '2026-12', zone: '1' })
    expect(get).toHaveBeenCalledTimes(2)
    expect(get.mock.lastCall?.[0]).toContain('view=power&zone=8')
    expect(p.data.zoneBoard.zone).toBe(8)
    await p.load()
    expect(p.data.zoneBoard).toBeNull()
    await p.load()
    expect(get.mock.lastCall?.[0]).toContain('view=power&zone=8')
  })

  it('requests zone power without a half filter and ignores a late forecast', async () => {
    let finish!: (value: unknown) => void
    const get = vi.fn().mockResolvedValueOnce(base).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce({ ...base, zonePower: { zone: 1, eventMonth: '2026-12', weekIndex: 3,
        rows: [{ rank: 1, half: 'lower', name: '参赛盟', groupLabel: '神威B', power: '7500' }] } })
    const p = page('jiuyou', get)
    await p.onLoad()
    const pending = p.changeView(tab('forecast'))
    await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    await p.changeView(tab('power'))
    expect(get.mock.lastCall?.[0]).toBe('/api/mini/data/jiuyou?eventMonth=2026-12&view=power&zone=1')
    finish({ ...base, forecast })
    await pending
    expect(p.data.zoneBoard.rows[0]).toMatchObject({ name: '参赛盟', halfLabel: '下半区' })
    expect(p.data.visibleGroups).toEqual([])
  })
})
