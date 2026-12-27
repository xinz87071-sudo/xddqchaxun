// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PlannerReadiness, PlannerResult } from '../../shared/alliancePlanner'
const h = vi.hoisted(() => ({ members: vi.fn(), start: vi.fn(), read: vi.fn(), cancel: vi.fn(), download: vi.fn(), search: vi.fn(),
  setParams: vi.fn(), params: new URLSearchParams(), user: { id: 1, role: 'member', region_id: 101, union_id: 'test-a', alliance_name: '测试本盟' } as {
    id: number; role: string; region_id: number; union_id: string; alliance_name?: string } }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: h.user }) }))
vi.mock('../router', () => ({ useSearchParams: () => [h.params, h.setParams] }))
vi.mock('../localData/client', () => ({ fetchLocalSearch: h.search }))
vi.mock('../localData/alliancePlanner', () => ({ readPlannerMembers: h.members, startPlannerJob: h.start,
  readPlannerJob: h.read, cancelPlannerJob: h.cancel, downloadPlannerJson: h.download }))
import { AlliancePlannerPage } from './AlliancePlannerPage'
const memberId = 'member_' + 'a'.repeat(32), candidateId = 'member_' + 'b'.repeat(32)
const target = { regionId: 101, unionId: 'test-a' }
const ready = (yes = true) => ({ status: yes ? 'ready' : 'blocked', dataState: 'ready', asOfDay: '2026-11-04', dataDay: '2026-11-04', ratingMonth: '2026-11', target,
  snapshotVersion: 'a'.repeat(64), counts: { ownMembers: 1, activeMembers: 2, ratedMembers: 2, completeGuilds: 1, expectedGuilds: 1 },
  populationEvidence: 'known-catalog-only', models: { growth: yes ? 'validated' : 'unavailable', rating: 'validated', rules: 'validated' },
  issues: yes ? [] : [{ code: 'growth_unavailable', message: '暂无已校验的本站成长模型' }] } as PlannerReadiness)
const response = (yes = true) => ({ readiness: ready(yes), currentQuota: [1,1,1,1], members: [
  { id: memberId, name: '合成成员', power: '9007199254740993123', rate: 4, own: true,
    unionId: 'test-a', unionName: '测试本盟', regionLabel: '合成山1-16', serverLabel: '合成山1服' },
  { id: candidateId, name: '合成候选', power: '100', rate: 0, own: false,
    unionId: 'test-b', unionName: '外盟乙', regionLabel: '合成山1-16', serverLabel: '合成山2服' }] })
const result: PlannerResult = { target, targetMode:'counts',hypotheticalTargets:true,quotaSource:'site',status: 'succeeded', complete: true, month: 0,
  timeline: [{ month: 0, date: '2026-11-04', holds: [], powers: {}, events: [],quotaBefore:[1,1,1,1],quotaAfter:[1,1,1,1],countsBefore:[1,0,0,0,0],countsAfter:[1,0,0,0,0] }],
  finalRoster: [{ id: memberId, name: '合成成员', power: '9007199254740993123' }], verification: { allTargetsPresent: true },
  holderCount: 0, holdPersonDays: 0, runtimeMs: 1, checked: 1, alternatives: [], optimality: { bestFound: true, globalOptimalityProven: false },
  assumptions: { holdGrowthPercentPer30Days: 1.5, controlledGrowthIsUserScenario: true, unusedGrowthIsAutomaticReserve: false },
  snapshotVersion: 'a'.repeat(64), asOfDay: '2026-11-04', modelVersion: 'synthetic', ruleVersion: 'synthetic-rule', reason: null }
let root: Root, container: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); h.params = new URLSearchParams(); h.setParams.mockReset()
  h.user = { id: 1, role: 'member', region_id: 101, union_id: 'test-a', alliance_name: '测试本盟' }
  h.members.mockReset().mockResolvedValue(response()); h.start.mockReset(); h.read.mockReset(); h.cancel.mockReset(); h.download.mockReset(); h.search.mockReset()
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container)
})
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals() })
const button = (text: string) => [...container.querySelectorAll('button')].find(b => b.textContent === text)!
const click = async (text: string) => act(async () => { button(text).click() })
const press = async (selector: string) => act(async () => container.querySelector<HTMLElement>(selector)!.click())
const chooseGuilds = async (...keys: string[]) => {
  await press('.pc-filter-trigger')
  for (const key of keys) await press(`[data-filter-option-key="${key}"] input`)
  await click('确定')
}
const input = async (id: string, value: string) => act(async () => {
  const el = container.querySelector<HTMLInputElement>(id)!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
})
it('shows actual blockers, defaults controlled growth to 1.5, and never starts on mount', async () => {
  h.members.mockResolvedValue(response(false))
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(container.textContent).toContain('暂无已校验的本站成长模型')
  expect(container.querySelector<HTMLInputElement>('#ap-hold')?.value).toBe('1.5')
  expect(button('开始规划').disabled).toBe(true)
  expect(h.start).not.toHaveBeenCalled()
  expect(h.members.mock.calls[0][0]).toEqual(target)
})
it('explains collected-rating eligibility and never submits missing-rating data even with validated models', async () => {
  const readiness = { ...ready(), status: 'blocked', dataState: 'blocked',
    issues: [{ code: 'rating_missing', message: '缺少当月真实游戏评级' }] } as PlannerReadiness
  h.members.mockResolvedValue({ readiness, currentQuota: [1,1,1,1], members: [] })
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(container.textContent).toContain('仅已采集当月有效游戏评级的妖盟可计算')
  expect(container.textContent).toContain('人工评级不能代替采集评级')
  await click('按评级人数')
  await input('#ap-count-0', '1')
  expect(button('开始规划').disabled).toBe(true)
  await click('开始规划')
  expect(h.start).not.toHaveBeenCalled()
  expect(container.querySelectorAll('.ap-member')).toHaveLength(0)
})
it('submits public selections, polls a real job contract and exports the verified result', async () => {
  vi.useFakeTimers()
  h.start.mockResolvedValue({ id: 'test-job', target, status: 'running' })
  h.read.mockResolvedValue({ id: 'test-job', target, status: 'succeeded', result })
  await act(async () => root.render(<AlliancePlannerPage />))
  await click('按评级人数')
  await input('#ap-count-0', '1')
  await act(async () => container.querySelector<HTMLInputElement>(`input[aria-label="保护 合成成员"]`)!.click())
  await click('开始规划')
  expect(h.start.mock.calls[0][0]).toMatchObject({ counts: [1,0,0,0,0], protectedIds: [memberId], holdGrowthPercent: 1.5, snapshotVersion: 'a'.repeat(64) })
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(container.textContent).toContain('独立回放通过')
  expect(container.textContent).toContain('9007199254740993123')
  expect(container.textContent).toContain('不保证全局最优')
  await click('导出 JSON')
  expect(h.download.mock.calls[0][0]).toEqual(result)
})
it('uses named candidates against the explicitly selected target', async () => {
  h.params = new URLSearchParams('regionId=999&unionId=foreign')
  const data = response()
  data.members[0] = { ...data.members[0], unionId: 'foreign', unionName: '当前目标' }
  data.members[1] = { ...data.members[1], unionId: 'test-a', unionName: '测试本盟' }
  h.members.mockResolvedValue(data)
  h.start.mockResolvedValue({ id: 'job', target: { regionId: 999, unionId: 'foreign' }, status: 'blocked', issues: [] })
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(button('按成员点名').getAttribute('aria-pressed')).toBe('true')
  expect(container.textContent).toContain('点名至少 1 位成员')
  expect(container.querySelector('.ap-roster')?.textContent).not.toContain('合成候选')
  await press('.pc-filter-trigger')
  expect(container.querySelector('.pc-filter-options')?.textContent).not.toContain('当前目标')
  expect(container.querySelector('.pc-filter-options')?.textContent).toContain('测试本盟合成山1-16 · 1 个成员')
  await press('.pc-filter-option input')
  await click('确定')
  expect(container.querySelector('.pc-member-card .badge-d')?.textContent).toBe('云游')
  expect(container.querySelector('.pc-member-card')?.textContent).toContain('合成山2服 · 测试本盟')
  await press('.pc-member-card')
  await click('完成')
  expect(button('开始规划').disabled).toBe(false)
  await click('开始规划')
  expect(h.start.mock.calls[0][0]).toMatchObject({ mode: 'named', counts: [0,0,0,0,0], namedIds: [candidateId] })
  expect(h.start.mock.calls[0][1]).toEqual({ regionId: 999, unionId: 'foreign' })
})
it('searches guilds with the site search mechanism and switches target on selection', async () => {
  vi.useFakeTimers()
  h.user = { id: 2, role: 'member', region_id: 0, union_id: '' }
  h.search.mockResolvedValue({ alliances: [{ regionId: 202, unionId: '3100010202', name: '合成目标盟', regionName: '测试区', serverId: 310001, rank: 1,
    totalPower: '100', memberCount: 12, leaderName: '盟主', recordedAt: '2026-11-04T00:00:00Z' }] })
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(h.members).not.toHaveBeenCalled()
  expect(container.textContent).toContain('搜索并选择一个妖盟')
  await input('#ap-guild-search', '目标')
  expect(container.textContent).toContain('搜索妖盟中')
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  expect(h.search).toHaveBeenCalledWith('目标', 'alliances', 20, undefined, 0, expect.objectContaining({ signal: expect.any(AbortSignal) }))
  expect(container.textContent).toContain('合成目标盟')
  await act(async () => container.querySelector<HTMLButtonElement>('.ap-guild-option')!.click())
  expect(h.setParams).toHaveBeenCalledWith({ regionId: '202', unionId: '3100010202' })
  expect(h.members.mock.calls.at(-1)?.[0]).toEqual({ regionId: 202, unionId: '3100010202' })
})
it('shows a search empty state only after a search returned no guilds', async () => {
  vi.useFakeTimers()
  h.user = { id: 2, role: 'member', region_id: 0, union_id: '' }
  h.search.mockResolvedValue({ alliances: [] })
  await act(async () => root.render(<AlliancePlannerPage />))
  await input('#ap-guild-search', '不存在的盟')
  await act(async () => { await vi.advanceTimersByTimeAsync(300) })
  expect(container.textContent).toContain('未找到匹配妖盟')
})
it('shows the selected guild label from the bound guild or search pick', async () => {
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(container.textContent).toContain('当前规划妖盟')
  expect(container.textContent).toContain('测试本盟')
})
it('never invents unknown quotas and requires a new preflight after manual input', async () => {
  h.members.mockResolvedValueOnce({ readiness: ready(false), currentQuota: null, members: [] })
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(container.querySelector<HTMLInputElement>('#ap-quota-0')?.value).toBe('')
  for (let i = 0; i < 4; i++) await input(`#ap-quota-${i}`, String(i + 1))
  await click('重新预检')
  expect(h.members.mock.calls.at(-1)?.[1]).toEqual([1,2,3,4])
})
it('cancels an active task and displays cancellation without a fake completion', async () => {
  h.start.mockResolvedValue({ id: 'job', target, status: 'running' })
  h.cancel.mockResolvedValue({ id: 'job', target, status: 'cancelled' })
  await act(async () => root.render(<AlliancePlannerPage />))
  await click('按评级人数')
  await input('#ap-count-0', '1'); await click('开始规划'); await click('取消任务')
  expect(h.cancel.mock.calls[0][0]).toBe('job')
  expect(container.textContent).toContain('已取消')
  expect(container.textContent).not.toContain('独立回放通过')
})
it('renders a bounded roster batch and can reveal more without losing selections', async () => {
  const data = response()
  data.members = Array.from({ length: 205 }, (_, i) => ({ ...data.members[1], id: 'member_' + String(i).padStart(32, '0'), name: `合成${i}` }))
  h.members.mockResolvedValue(data)
  await act(async () => root.render(<AlliancePlannerPage />))
  await chooseGuilds('test-b')
  expect(container.querySelectorAll('.pc-member-card')).toHaveLength(100)
  await press('.pc-member-card')
  await click('显示更多成员')
  expect(container.querySelectorAll('.pc-member-card')).toHaveLength(200)
  expect(container.querySelector('.pc-member-card')?.getAttribute('aria-pressed')).toBe('true')
})
it('keeps same-name players distinct, sorts exact powers, and applies guild changes only on confirmation', async () => {
  const data = response()
  data.members[1].power = '9007199254740993123'
  data.members.push({ ...data.members[1], id: 'member_' + 'c'.repeat(32), rate: 2, power: '9007199254740993124',
    unionId: 'test-c', unionName: '外盟丙', serverLabel: '合成山8服' })
  h.members.mockResolvedValue(data)
  await act(async () => root.render(<AlliancePlannerPage />))
  await chooseGuilds('test-b', 'test-c')
  expect(container.querySelector('.pc-member-dialog h2')?.textContent).toBe('已选 2 个妖盟')
  expect(container.querySelector('.pc-member-card')?.textContent).toContain('外盟丙')
  expect(container.querySelector('.pc-member-card .badge-b')?.textContent).toBe('精锐')
  await press('.pc-member-card')
  await input('[aria-label="筛选妖盟成员"]', '外盟乙')
  expect(container.querySelectorAll('.pc-member-card')).toHaveLength(1)
  await press('.pc-member-card')
  await click('完成')
  expect(container.querySelectorAll('.ap-recruits button')).toHaveLength(2)
  await press('.pc-filter-trigger'); await click('清空'); await click('取消')
  expect(container.querySelectorAll('.ap-recruits button')).toHaveLength(2)
  await chooseGuilds('test-c')
  expect(container.querySelectorAll('.pc-member-card')).toHaveLength(1)
  expect(container.querySelector('.pc-member-card')?.getAttribute('aria-pressed')).toBe('true')
  await click('完成')
  expect(container.querySelector('.ap-recruits')?.textContent).not.toContain('外盟丙')
  await press('.ap-recruits button')
  expect(button('开始规划').disabled).toBe(true)
  await press('.pc-filter-trigger'); await click('清空'); await click('确定')
  expect(container.querySelector('.pc-member-dialog')).toBeNull()
  expect(container.querySelector('.pc-filter-trigger')?.textContent).toContain('请选择')
})
it('resets selection, protection and open dialog when switching planning targets', async () => {
  await act(async () => root.render(<AlliancePlannerPage />))
  await press('[aria-label="保护 合成成员"]')
  await chooseGuilds('test-b')
  await press('.pc-member-card')
  h.params = new URLSearchParams('regionId=102&unionId=other')
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(container.querySelector('.pc-member-dialog')).toBeNull()
  expect(container.querySelector('.ap-recruits')).toBeNull()
  expect(container.querySelector<HTMLInputElement>('[aria-label="保护 合成成员"]')?.checked).toBe(false)
  expect(button('开始规划').disabled).toBe(true)
})
it('allows a full target to plan and accounts for protected cloud members separately', async () => {
  const data = response()
  data.currentQuota = [2,3,5,5]
  data.members = Array.from({ length: 130 }, (_, i) => ({
    ...data.members[i < 65 ? 0 : 1], id: 'member_' + String(i).padStart(32, '0'),
    name: `道友${i}`, rate: i < 23 || i >= 65 ? 0 : 2,
  }))
  h.members.mockResolvedValue(data)
  await act(async () => root.render(<AlliancePlannerPage />))
  await chooseGuilds('test-b')
  expect(container.querySelectorAll('.pc-member-card')).toHaveLength(65)
  await press('.pc-member-card')
  await click('完成')
  expect(container.textContent).toContain('本盟 65 人 · 招募 1 人 · 需腾位 1 人 · 当前未保护云游 23 人')
  await press('[aria-label="保护 道友0"]')
  expect(container.textContent).toContain('当前未保护云游 22 人')
  expect(button('开始规划').disabled).toBe(false)
})
it('drops invalidated recruits on recheck and never limits recruitment to the comparison page’s four slots', async () => {
  const data = response()
  data.members.push(...Array.from({ length: 4 }, (_, i) => ({ ...data.members[1], id: 'member_' + String(i).repeat(32) })))
  h.members.mockResolvedValueOnce(data)
  await act(async () => root.render(<AlliancePlannerPage />))
  await chooseGuilds('test-b')
  for (const card of container.querySelectorAll<HTMLButtonElement>('.pc-member-card')) await act(async () => card.click())
  await click('完成')
  expect(container.querySelectorAll('.ap-recruits button')).toHaveLength(5)
  await click('重新预检')
  expect(container.querySelectorAll('.ap-recruits button')).toHaveLength(1)
  await click('继续选人')
  expect(container.querySelector('.pc-member-card')?.getAttribute('aria-pressed')).toBe('true')
  await press('.pc-member-card'); await click('完成')
  expect(button('开始规划').disabled).toBe(true)
})
