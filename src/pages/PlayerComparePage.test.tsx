// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MeUser } from '../api/types'
import { guildData, memberUser, player, searchMember } from '../features/playerCompare/testSupport'
import { storageKey, writeLineup } from '../features/playerCompare/storage'

const h = vi.hoisted(() => ({ user: null as MeUser | null, params: new URLSearchParams(), search: vi.fn(), guild: vi.fn(), regions: vi.fn(), png: vi.fn(), blob: vi.fn() }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: h.user }) }))
vi.mock('../router', () => ({ useSearchParams: () => [h.params, vi.fn()], Link: ({ to, children, ...props }: { to: string; children?: ReactNode }) => <a href={to} {...props}>{children}</a> }))
vi.mock('../localData/client', () => ({ fetchLocalSearch: h.search, fetchOwnedCrossGuild: h.guild, fetchOwnedCrossRegions: h.regions }))
vi.mock('../features/playerCompare/export', async (original) => ({ ...await original<typeof import('../features/playerCompare/export')>(), downloadComparisonPng: h.png, downloadBlob: h.blob }))
import { PlayerComparePage } from './PlayerComparePage'

let container: HTMLDivElement, root: Root
const response = () => ({ q: '道友', scope: 'members', alliances: [], regions: [], memberTotal: 2,
  members: [searchMember(), searchMember({ playerId: 'public-b', name: '道友乙', damageBuff: '18793' })] })
async function mount() { await act(async () => { root.render(<PlayerComparePage />) }) }
function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll('button')].find((item) => item.textContent?.trim() === text)
  expect(found, `button ${text}`).toBeTruthy(); return found!
}
function filterTrigger(label: string): HTMLButtonElement {
  const found = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
  expect(found, `filter ${label}`).toBeTruthy(); return found!
}
async function click(text: string) { await act(async () => { button(text).click() }) }
async function input(selector: string, value: string) {
  const element = container.querySelector<HTMLInputElement>(selector)!
  expect(element).toBeTruthy()
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function search(text = '道友') {
  await input('#pc-search', text)
  await act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
}
async function add(name: string) {
  const result = [...container.querySelectorAll<HTMLButtonElement>('.pc-result-list button')].find((item) => item.querySelector('strong')?.textContent === name)
  expect(result, name).toBeTruthy(); await act(async () => { result!.click() })
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  window.localStorage.clear(); window.sessionStorage.clear()
  h.user = memberUser({ role: 'admin' }); h.params = new URLSearchParams()
  h.search.mockReset().mockResolvedValue(response()); h.guild.mockReset().mockResolvedValue(guildData())
  h.regions.mockReset().mockResolvedValue({ rows: [], total: 0 }); h.png.mockReset().mockResolvedValue(undefined); h.blob.mockReset()
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('website player comparison interaction', () => {
  it('starts empty, does not enumerate data or auto-create history, and rejects empty search', async () => {
    await mount()
    expect(h.search).not.toHaveBeenCalled(); expect(h.guild).not.toHaveBeenCalled(); expect(h.regions).not.toHaveBeenCalled()
    expect(container.textContent).not.toMatch(/示例玩家|天黑路滑|一较高下/)
    await search('   ')
    expect(h.search).not.toHaveBeenCalled(); expect(container.textContent).toContain('请输入搜索关键词')
    expect(window.localStorage.getItem(storageKey(11))).toBeNull()
  })
  it('searches real API data, adds two players, and renders converted percentages and exact raw values', async () => {
    await mount(); await search(); await add('道友甲'); await add('道友乙')
    expect(h.search).toHaveBeenCalledWith('道友', 'members', 20, undefined, 0, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    const table = container.querySelector('table')!
    expect(table.textContent).toContain('1265.1%'); expect(table.textContent).toContain('1879.3%')
    expect(table.textContent).toContain('900719925474099312345.678901')
    expect(table.querySelectorAll('tbody tr')).toHaveLength(10)
    expect(container.querySelectorAll('.pc-player')).toHaveLength(2)
  })
  it('opens the shared member dialog from guild search and uses member cards', async () => {
    h.search.mockResolvedValueOnce({ q: '测试妖盟', scope: 'alliances', alliances: [{
      regionId: 19, regionName: '跨服19', unionId: 'union-a', serverId: 312929, name: '测试妖盟', rank: 1,
      totalPower: '100000000000000', memberCount: 65, leaderName: '道友甲', recordedAt: '2026-10-22T03:41:00Z',
    }], regions: [], members: [], memberTotal: 0 })
    await mount(); await click('搜妖盟'); await search('测试妖盟')
    const guild = container.querySelector<HTMLButtonElement>('.pc-guild-results button')
    expect(guild).toBeTruthy()
    await act(async () => guild!.click())
    expect(h.guild).toHaveBeenCalledWith(19, 'union-a', expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(container.querySelector('[role="dialog"] .pc-member-grid')).toBeTruthy()
    expect(container.querySelectorAll('[role="dialog"] .pc-member-card')).toHaveLength(1)
    expect(container.querySelector('.pc-selector > .pc-results')).toBeNull()
  })
  it('saves snapshots, deduplicates repeats, refreshes source data and compares two historical observations', async () => {
    await mount(); await search(); await add('道友甲'); await add('道友乙'); await click('保存选中快照'); await click('保存选中快照')
    expect(JSON.parse(window.localStorage.getItem(storageKey(11))!).snapshots).toHaveLength(2)
    const next = guildData(); next.meta.attrsCreatedAt = '2026-10-22T03:41:00Z'; next.members[0].damage_buff = 12751
    next.members.push({ ...next.members[0], id: 'public-b', role_name: '道友乙', damage_buff: 18793 })
    h.guild.mockResolvedValueOnce(next)
    await click('刷新数据'); await click('保存选中快照'); await click('历史对比')
    expect(h.guild).toHaveBeenCalledTimes(1) // two players in one guild are coalesced
    expect(JSON.parse(window.localStorage.getItem(storageKey(11))!).snapshots).toHaveLength(4)
    expect(container.querySelector('table')!.textContent).toContain('+10 个百分点')
    await click('交换 A / B'); expect(container.querySelector('table')!.textContent).toContain('-10 个百分点')
    await click('增伤 / 减伤'); expect(container.querySelectorAll('tbody tr')).toHaveLength(2)
    await click('导出图片')
    const exported = h.png.mock.calls[0][0]
    expect(exported.attrs).toHaveLength(2); expect(exported.historyPair).not.toBeNull()
    expect(exported.stats.players[0].values.damage_buff).toBe(1275.1)
  })
  it('keeps a directly selected history baseline instead of resetting to the fallback record', async () => {
    await mount(); await search(); await add('道友甲'); await click('保存选中快照')
    const next = guildData(); next.meta.attrsCreatedAt = '2026-10-22T03:41:00Z'; next.members[0].damage_buff = 12751
    h.guild.mockResolvedValueOnce(next)
    await click('刷新数据'); await click('保存选中快照'); await click('历史对比')

    const selects = [...container.querySelectorAll<HTMLSelectElement>('.pc-history-fields select')]
    expect(selects).toHaveLength(3)
    const baseline = selects[1]
    const comparison = selects[2]
    expect(baseline.disabled).toBe(false)
    const options = [...baseline.options].filter((option) => option.value)
    expect(options).toHaveLength(2)
    const selectedId = options[1].value
    await act(async () => {
      baseline.value = selectedId
      baseline.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(baseline.value).toBe(selectedId)
    expect(comparison.value).not.toBe(selectedId)
    expect(container.querySelector('table')?.textContent).toContain('-10 个百分点')
  })
  it('explains why the baseline control is unavailable with only one snapshot', async () => {
    await mount(); await search(); await add('道友甲'); await click('保存选中快照'); await click('历史对比')
    const baseline = container.querySelector<HTMLSelectElement>('select[aria-label="A 基准记录"]')!
    expect(baseline.disabled).toBe(true)
    expect(container.querySelector('.pc-history-help')?.textContent).toContain('只有 1 份历史快照')
  })
  it('focus filters persist and empty focus disables export rather than falling back to all attributes', async () => {
    await mount(); await search(); await add('道友甲'); await add('道友乙')
    const initiallyPressed = [...container.querySelectorAll<HTMLButtonElement>('.pc-favorite-toggle')].filter((el) => el.getAttribute('aria-pressed') === 'true')
    for (const el of initiallyPressed) await act(async () => el.click())
    await click('我的关注 · 0')
    expect(container.textContent).toContain('请选择关注属性'); expect(button('导出图片').disabled).toBe(true)
    const parry = container.querySelector<HTMLButtonElement>('.pc-favorite-toggle[data-attribute-key="parry"]')!
    expect(parry.getAttribute('aria-pressed')).toBe('false')
    await act(async () => parry.click())
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1)
    expect(JSON.parse(window.localStorage.getItem(storageKey(11))!).favorites).toEqual(['parry'])
    expect(parry.getAttribute('aria-pressed')).toBe('true')
  })
  it('loads own guild only on explicit selection and keeps unbound accounts off the API', async () => {
    await mount(); await click('我的妖盟')
    expect(h.guild).toHaveBeenCalledWith(19, 'union-a', expect.objectContaining({ signal: expect.any(AbortSignal) }))
    h.user = memberUser({ id: 12, role: 'admin', region_id: 0, union_id: '' }); await mount(); await click('我的妖盟')
    expect(h.guild).toHaveBeenCalledTimes(1); expect(container.textContent).toContain('绑定妖盟')
  })
  it('requires an alliance selection before showing matching guilds in the filter panel', async () => {
    h.regions.mockResolvedValue({
      total: 2,
      mountains: { minSid: 1, maxSid: 1055, names: [] },
      rows: [
        { id: 19, label: '跨服19', minSid: 100, maxSid: 1055, alliances: [{
          id: 'g', name: '测试妖盟', sourceRegionId: 19, unionId: 'union-a', memberCount: 65,
          allianceTag: { name: '九霄联盟', color: '#49a985' },
        }] },
        { id: 20, label: '跨服20', minSid: 200, maxSid: 205, alliances: [{
          id: 'h', name: '另一妖盟', sourceRegionId: 20, unionId: 'union-b', memberCount: 42,
          allianceTag: { name: '天门联盟', color: '#667eea' },
        }] },
      ],
    })
    await mount(); await click('按联盟选人')
    expect(h.regions).toHaveBeenCalledWith({ all: true }, expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(h.guild).not.toHaveBeenCalled()
    const alliance = filterTrigger('按联盟筛选')
    const guild = filterTrigger('按妖盟筛选')
    expect(alliance.textContent).toContain('请选择')
    expect(guild.disabled).toBe(true)
    await act(async () => alliance.click())
    const alliancePanel = container.querySelector<HTMLElement>('.pc-filter-popover')!
    expect(alliancePanel.textContent).toContain('100–1055 山头')
    const allianceOption = [...alliancePanel.querySelectorAll<HTMLElement>('.pc-filter-option')].find((item) => item.textContent?.includes('九霄联盟'))!
    await act(async () => allianceOption.querySelector('input')!.click()); await click('确定')
    expect(guild.disabled).toBe(false)
    await act(async () => guild.click())
    const guildPanel = container.querySelector<HTMLElement>('.pc-filter-popover')!
    expect(guildPanel.textContent).toContain('测试妖盟')
    expect(guildPanel.textContent).not.toContain('另一妖盟')
    await act(async () => [...guildPanel.querySelectorAll<HTMLElement>('.pc-filter-option')].find((item) => item.textContent?.includes('测试妖盟'))!.querySelector('input')!.click()); await click('确定')
    expect(h.guild).toHaveBeenCalledTimes(1); expect(container.querySelector('[role="dialog"] .pc-member-grid')!.textContent).toContain('道友甲')
    expect(container.querySelector('[role="dialog"]')).toBeTruthy()
    expect(container.querySelector('[role="dialog"]')?.textContent).toContain('测试妖盟')
  })
  it('stages multi-select alliance and guild filters and merges members from every confirmed guild', async () => {
    h.regions.mockResolvedValue({
      total: 2,
      mountains: { minSid: 1, maxSid: 1055, names: [] },
      rows: [
        { id: 19, label: '跨服19', minSid: 1, maxSid: 50, alliances: [{
          id: 'g', name: '测试妖盟', sourceRegionId: 19, unionId: 'union-a', memberCount: 65,
          allianceTag: { name: '九霄联盟', color: '#49a985' },
        }] },
        { id: 20, label: '跨服20', minSid: 51, maxSid: 100, alliances: [{
          id: 'h', name: '另一妖盟', sourceRegionId: 20, unionId: 'union-b', memberCount: 42,
          allianceTag: { name: '九霄联盟', color: '#49a985' },
        }] },
      ],
    })
    h.guild.mockImplementation(async (region: number, _union: string) => region === 19
      ? guildData()
      : guildData([{ ...guildData().members[0], id: 'public-b', role_name: '道友乙', server_id: 312930, server_label: '星辰山148服' }]))
    await mount(); await click('按联盟选人')
    const allianceTrigger = filterTrigger('按联盟筛选')
    expect(allianceTrigger.textContent).toContain('请选择')
    await act(async () => allianceTrigger.click())
    const alliancePanel = container.querySelector<HTMLElement>('.pc-filter-popover')!
    expect(alliancePanel.textContent).toContain('1–100 山头')
    const allianceOption = [...alliancePanel.querySelectorAll<HTMLElement>('.pc-filter-option')].find((item) => item.textContent?.includes('九霄联盟'))!
    await act(async () => allianceOption.querySelector('input')!.click())
    await click('取消')
    expect(container.querySelector('.pc-filter-popover')).toBeNull()
    expect(filterTrigger('按联盟筛选').textContent).toContain('请选择')

    await act(async () => filterTrigger('按联盟筛选').click())
    const alliancePanelAgain = container.querySelector<HTMLElement>('.pc-filter-popover')!
    await act(async () => [...alliancePanelAgain.querySelectorAll<HTMLElement>('.pc-filter-option')].find((item) => item.textContent?.includes('九霄联盟'))!.querySelector('input')!.click())
    await click('确定')
    expect(filterTrigger('按妖盟筛选').disabled).toBe(false)
    await act(async () => filterTrigger('按妖盟筛选').click())
    const guildPanel = container.querySelector<HTMLElement>('.pc-filter-popover')!
    expect(guildPanel.querySelectorAll('[data-filter-option-key]').length).toBe(2)
    await act(async () => (guildPanel.querySelector<HTMLInputElement>('[data-filter-option-key="19/union-a"] input')!).click())
    await click('清空')
    expect([...guildPanel.querySelectorAll<HTMLInputElement>('.pc-filter-option input')].every((input) => !input.checked)).toBe(true)
    await act(async () => (guildPanel.querySelector<HTMLInputElement>('[data-filter-option-key="20/union-b"] input')!).click())
    await act(async () => (guildPanel.querySelector<HTMLInputElement>('[data-filter-option-key="19/union-a"] input')!).click())
    await click('确定')
    expect(h.guild).toHaveBeenCalledTimes(2)
    expect(container.querySelector('[role="dialog"] h2')?.textContent).toBe('已选 2 个妖盟')
    expect(container.querySelector('[role="dialog"] .pc-member-grid')?.textContent).toContain('道友甲')
    expect(container.querySelector('[role="dialog"] .pc-member-grid')?.textContent).toContain('道友乙')
  })
  it('hydrates a member deep link into the existing tab-local lineup, not a separate demo roster', async () => {
    writeLineup(window.sessionStorage, 11, [player({ playerId: 'other', name: '已有玩家' })])
    h.params = new URLSearchParams({ region: '19', union: 'union-a', member: 'public-a' })
    await mount()
    expect(container.querySelectorAll('.pc-player')).toHaveLength(2)
    expect(container.textContent).toContain('已有玩家'); expect(container.textContent).toContain('道友甲')
    expect(h.guild).toHaveBeenCalledTimes(1)
  })
  it('cancels a pending guild read when the selected alliance changes and ignores its stale members', async () => {
    h.regions.mockResolvedValue({ total: 2, mountains: { minSid: 1, maxSid: 100, names: [] }, rows: [
      { id: 19, label: '跨服19', minSid: 1, maxSid: 50, alliances: [{ id: 'g', name: '测试妖盟', sourceRegionId: 19, unionId: 'union-a', allianceTag: { name: '九霄联盟', color: '#49a985' } }] },
      { id: 20, label: '跨服20', minSid: 51, maxSid: 100, alliances: [{ id: 'h', name: '另一妖盟', sourceRegionId: 20, unionId: 'union-b', allianceTag: { name: '天门联盟', color: '#667eea' } }] },
    ] })
    let finish!: (value: ReturnType<typeof guildData>) => void
    h.guild.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    await mount(); await click('按联盟选人')
    await act(async () => filterTrigger('按联盟筛选').click())
    let panel = container.querySelector<HTMLElement>('.pc-filter-popover')!
    await act(async () => [...panel.querySelectorAll<HTMLElement>('.pc-filter-option')].find((item) => item.textContent?.includes('九霄联盟'))!.querySelector('input')!.click()); await click('确定')
    await act(async () => filterTrigger('按妖盟筛选').click())
    panel = container.querySelector<HTMLElement>('.pc-filter-popover')!
    await act(async () => (panel.querySelector<HTMLInputElement>('[data-filter-option-key="19/union-a"] input')!).click()); await click('确定')
    const signal = h.guild.mock.calls[0][2].signal as AbortSignal
    await act(async () => filterTrigger('按联盟筛选').click())
    panel = container.querySelector<HTMLElement>('.pc-filter-popover')!
    await act(async () => [...panel.querySelectorAll<HTMLElement>('.pc-filter-option')].find((item) => item.textContent?.includes('天门联盟'))!.querySelector('input')!.click()); await click('确定')
    expect(signal.aborted).toBe(true)
    expect(filterTrigger('按妖盟筛选').textContent).toContain('请选择')
    expect(filterTrigger('按妖盟筛选').disabled).toBe(false)
    await act(async () => finish(guildData()))
    expect(container.querySelector('.pc-result-list')).toBeNull()
    expect(container.textContent).not.toContain('读取中…')
  })
  it('does not fetch for malformed deep links or for a non-member role', async () => {
    h.params = new URLSearchParams({ region: 'NaN', union: 'u', member: 'p' }); await mount()
    expect(container.textContent).toContain('无效的玩家对比入口'); expect(h.guild).not.toHaveBeenCalled()
    h.user = memberUser({ id: 12, role: 'user' }); await mount()
    expect(container.innerHTML).toBe(''); expect(h.search).not.toHaveBeenCalled()
  })
  it('isolates snapshots and lineup when the signed-in account changes', async () => {
    await mount(); await search(); await add('道友甲'); await click('保存选中快照')
    h.user = memberUser({ id: 12, role: 'admin' }); await mount()
    expect(container.querySelectorAll('.pc-player')).toHaveLength(0)
    expect(container.textContent).toContain('0 份快照')
    expect(JSON.parse(window.localStorage.getItem(storageKey(11))!).snapshots).toHaveLength(1)
    expect(window.localStorage.getItem(storageKey(12))).toBeNull()
  })
  it('reports quota failure and retries the same save without fabricating history', async () => {
    await mount(); await search(); await add('道友甲')
    const failed = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    await click('保存选中快照')
    expect(container.textContent).toContain('快照仅本页有效')
    expect(window.localStorage.getItem(storageKey(11))).toBeNull()
    failed.mockRestore(); await click('保存选中快照')
    expect(JSON.parse(window.localStorage.getItem(storageKey(11))!).snapshots).toHaveLength(1)
  })
  it('aborts pending data work on account switch and ignores a late response', async () => {
    let resolve!: (value: ReturnType<typeof response>) => void
    h.search.mockReturnValueOnce(new Promise((done) => { resolve = done }))
    await mount(); await search()
    const signal = h.search.mock.calls[0][5].signal as AbortSignal
    h.user = memberUser({ id: 12 }); await mount()
    expect(signal.aborted).toBe(true)
    await act(async () => resolve(response()))
    expect(container.querySelector('.pc-result-list')).toBeNull()
  })
  it('blocks duplicate image exports and cancels an in-progress export on account switch', async () => {
    let finish!: () => void
    h.png.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve }))
    await mount(); await search(); await add('道友甲'); await add('道友乙'); await click('导出图片')
    expect(button('生成中…').disabled).toBe(true)
    await act(async () => button('生成中…').click())
    expect(h.png).toHaveBeenCalledTimes(1)
    const signal = h.png.mock.calls[0][1] as AbortSignal
    h.user = memberUser({ id: 12 }); await mount(); expect(signal.aborted).toBe(true)
    await act(async () => finish())
    expect(container.textContent).not.toContain('已导出 PNG 图片')
  })
  it('clear lineup does not delete saved history, and deleting one snapshot is scoped and confirmed', async () => {
    await mount(); await search(); await add('道友甲'); await add('道友乙'); await click('保存选中快照'); await click('清空阵容'); await click('历史对比')
    expect(JSON.parse(window.localStorage.getItem(storageKey(11))!).snapshots).toHaveLength(2)
    const deleteButton = container.querySelector<HTMLButtonElement>('.pc-snapshot-manager button')!
    expect(deleteButton).toBeTruthy(); await act(async () => deleteButton.click())
    expect(window.confirm).toHaveBeenCalledTimes(1)
    expect(JSON.parse(window.localStorage.getItem(storageKey(11))!).snapshots).toHaveLength(1)
  })
})
