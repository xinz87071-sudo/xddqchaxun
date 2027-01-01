// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PlannerReadiness, PlannerResult } from '../../shared/alliancePlanner'
const h = vi.hoisted(() => ({ saved: vi.fn(), members: vi.fn(), start: vi.fn(), read: vi.fn(), cancel: vi.fn(), search: vi.fn(),
  setParams: vi.fn(), params: new URLSearchParams(), user: { id: 1, role: 'member', region_id: 101, union_id: 'test-a', alliance_name: '测试本盟' } as {
    id: number; role: string; region_id: number; union_id: string; alliance_name?: string } }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: h.user }) }))
vi.mock('../router', () => ({ useSearchParams: () => [h.params, h.setParams] }))
vi.mock('../localData/client', () => ({ fetchLocalSearch: h.search }))
vi.mock('../localData/alliancePlanner', () => ({ readSavedPlannerJob:h.saved, readPlannerMembers: h.members, startPlannerJob: h.start,
  readPlannerJob: h.read, cancelPlannerJob: h.cancel }))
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
  h.saved.mockReset().mockResolvedValue(null)
  h.members.mockReset().mockResolvedValue(response()); h.start.mockReset(); h.read.mockReset(); h.cancel.mockReset(); h.search.mockReset()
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
it('keeps partial rosters selectable but does not offer unknown own seats as vacancies', async () => {
  const data = response()
  data.readiness.counts = {...data.readiness.counts,missingMembers:3,unprovenPoints:2,reservedOwn:1}
  h.members.mockResolvedValue(data)
  await act(async () => root.render(<AlliancePlannerPage />))
  await chooseGuilds('test-b')
  await press('.pc-member-card')
  await click('完成')
  await input('#ap-capacity','1')
  expect(container.textContent).toContain('参考名单缺 3 人')
  expect(container.textContent).toContain('本盟另预留 1 个位置')
  expect(button('开始规划').disabled).toBe(true)
  await input('#ap-capacity','2')
  expect(container.textContent).toContain('另有 1 人需在后续月份降为云游后腾位')
  expect(button('开始规划').disabled).toBe(false)
  await press('.ap-protect-trigger'); await press('.pc-member-card'); await click('完成')
  expect(container.textContent).toContain('还差 1 个位置')
  expect(button('开始规划').disabled).toBe(true)
  await input('#ap-capacity','1')
  expect(container.textContent).toContain('还差 2 个位置。当前容量最多招募 0 人，接齐所选成员至少需要 3 个位置。')
  expect(button('开始规划').disabled).toBe(true)
  await input('#ap-capacity','3')
  expect(button('开始规划').disabled).toBe(false)
})

it('restores the last successful guild before preflight and keeps it on edits, failed preflight and cancelled replan', async () => {
  const previous = { regionId:102, unionId:'last' }
  h.saved.mockResolvedValue({id:'old', status:'succeeded', target:previous, result:{...result,target:previous}})
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(h.members).toHaveBeenCalledTimes(1)
  expect(h.members.mock.calls[0][0]).toEqual(previous)
  expect(h.saved).toHaveBeenCalledTimes(1)
  expect(container.textContent).toContain('上次合盟方案')
  await input('#ap-capacity','80')
  await click('按评级人数')
  await input('#ap-count-1','1')
  expect(container.textContent).toContain('上次合盟方案')
  h.start.mockResolvedValue({id:'attempt',status:'cancelled',target:previous})
  await click('开始规划')
  expect(container.textContent).toContain('已取消')
  await click('查看上次成功方案')
  h.members.mockRejectedValueOnce(new Error('预检出错'))
  await click('重新预检')
  expect(container.textContent).toContain('预检出错')
  expect(container.textContent).toContain('上次合盟方案')
  expect(container.querySelector('.ap-metrics')?.textContent).toContain('预计合盟后总战力 900.71京')
  expect(container.querySelector('.ap-result')?.textContent).not.toContain('9007199254740993123')
  expect(button('导出 JSON')).toBeUndefined()
  h.user = { ...h.user, id:2 }
  h.saved.mockResolvedValue(null)
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(container.querySelector('.ap-result')).toBeNull()
})
it('uses explicit URL scope, shows a measured cap overrun and identifies the first critical rank', async () => {
  h.params = new URLSearchParams({regionId:'101',unionId:'test-a'})
  const step = { ...result.timeline[0], month:1,date:'2026-12-01',holds:[memberId] }
  h.saved.mockResolvedValue({ id:'old', status:'succeeded', target,
    result:{ ...result, month:1, holderCount:1, timeline:[...result.timeline, step],
      advice:{referenceCount:90, personalCount:60, populationConfirmed:false, prefixes:[4,13,28,43],
        coverage:{completeGuilds:2,expectedGuilds:2,excludedGuilds:1},
        nearCount:1, near:[{id:memberId,month:1,low:14,high:14}], scenarios:{personal:'changed'},
        limits:[{id:memberId,month:1,date:step.date,startPower:'1000',plannedPower:'1100',cap:'1200',personalPower:'1500'}]} },
    tracking:{day:'2026-11-10',expected:1,inGuild:[memberId],powers:{[memberId]:'1201'}} })
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(h.saved.mock.calls[0][0]).toEqual(target)
  expect(container.textContent).not.toMatch(/跟踪至|需复核：|已确认入盟|请重新规划/)
  expect(container.querySelector('.ap-cap-line .ap-alert')?.textContent).toContain('超出 1')
  expect(container.textContent).toContain('不卡预计')
  await click('展开明细')
  expect(container.textContent).toContain('巅峰第 5–13 名')
  expect(container.textContent).toContain('精锐第 14–28 名')
  expect(container.textContent).toContain('逍遥第 29–43 名')
  expect(container.textContent).toContain('合成成员（第 1 次月初，第 14 名）')
  expect(container.textContent).toContain('未纳入停用妖盟 1 个')
})
it('shows a future roster retry and lets the user recover without starting a plan', async () => {
  await act(async () => root.render(<AlliancePlannerPage />))
  let rejectRetry!: (error: Error) => void
  h.members.mockImplementationOnce((_target, _quota, _signal, onRetry) => {
    onRetry()
    return new Promise((_,reject) => { rejectRetry = reject })
  })
  await click('未来合区')
  expect(container.textContent).toContain('首次预检超时，正在重新读取两个位面的成员')
  expect(button('重新预检').disabled).toBe(true)
  await act(async () => rejectRetry(new Error('成员预检超时，请点击「重新预检」。')))
  expect(container.textContent).toContain('预检未完成，尚未开始规划。')
  expect(button('重新预检').disabled).toBe(false)
  expect(button('开始规划').disabled).toBe(true)
  await click('重新预检')
  expect(container.textContent).not.toContain('预检超时')
  expect(h.start).not.toHaveBeenCalled()
})
it('does not blame individual missing powers when the roster itself is unavailable', async () => {
  h.members.mockResolvedValue({readiness:{...ready(),status:'blocked',dataState:'blocked',
    counts:{...ready().counts,unprovenPoints:3},issues:[{code:'roster_mismatch',message:'来源不符'}]},members:[],currentQuota:null})
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(container.querySelector('#ap-start-reason')?.textContent).toContain('名册暂不可用')
  expect(button('开始规划').disabled).toBe(true)
})
it('does not trap the user in empty manual quotas when a roster is pending', async () => {
  h.members.mockResolvedValueOnce({readiness:{...ready(),status:'blocked',dataState:'blocked',issues:[
    {code:'pool_incomplete',message:'已知妖盟目录或成员列表尚不完整'},
    {code:'stale_snapshot',message:'所选范围缺少当天完整快照'},
    {code:'roster_mismatch',message:'成员、战力或实测来源存在缺失或冲突'},
  ]},members:[],currentQuota:null})
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(container.textContent).not.toMatch(/已知妖盟目录|所选范围缺少|实测来源存在|少涨战力的 90%|按账号和妖盟保留/)
  expect(container.querySelector<HTMLInputElement>('.ap-check input')?.checked).toBe(false)
  expect(button('重新预检').disabled).toBe(false)
  expect(button('开始规划').disabled).toBe(true)
  await click('重新预检')
  await chooseGuilds('test-b')
  expect(container.querySelector('.pc-member-card')).not.toBeNull()
})
it('previews a real-size shared sample, keeps eligible recruits on a date change and isolates the simulation', async () => {
  const estimate = {observed:120,low:56,middle:58,high:60,lowerPower:'1000',power:'1200',upperPower:'1500'}
  const pair = {size:64, local:'位面甲',peer:'位面乙'}
  h.members.mockImplementation(async t => t.mergeMonth ? {
    ...response(), readiness:{ ...ready(), target:t, dataDay:'2026-11-03', merge:{...pair,month:t.mergeMonth,date:t.mergeDate,offset:t.mergeDate?3:1},estimate },
    members:[response().members[0],{...response().members[1], peer:true}],
  } : response())
  const future = {...target,mergeMonth:'2027-01',mergeDate:'2027-01-16'}
  h.start.mockResolvedValue({id:'simulation',status:'succeeded',target:future,
    result:{...result,target:future,targetMode:'named',hypotheticalTargets:false,
      merge:{...pair,month:future.mergeMonth,date:future.mergeDate,offset:3,estimate,prefixes:[0,1,1,2]}}})
  await act(async () => root.render(<AlliancePlannerPage />))
  await click('未来合区')
  expect(h.members.mock.calls.at(-1)?.[0]).toEqual({...target,mergeMonth:'2026-12'})
  expect(button('按评级人数')).toBeUndefined()
  const mergeHeader = container.querySelector('.ap-merge')?.textContent
  expect(mergeHeader).toContain('64 合区模拟')
  expect(mergeHeader).not.toMatch(/共享区域实采至尊|预估保留|参考线/)
  await chooseGuilds('test-b')
  expect(container.querySelector('.pc-member-card')?.textContent).toContain('对面')
  await press('.pc-member-card')
  await click('完成')
  expect(container.querySelector('[aria-label="合区日期"]')?.textContent).toContain('2026-12-01')
  await press('[aria-label="合区日期"]')
  await press('[aria-label="上一个月"]')
  expect(container.querySelector<HTMLButtonElement>('[aria-label="2026-11-04"]')?.disabled).toBe(true)
  expect(container.querySelector<HTMLButtonElement>('[aria-label="2026-11-05"]')?.disabled).toBe(false)
  await press('[aria-label="下一个月"]')
  await press('[aria-label="下一个月"]')
  await press('[aria-label="2027-01-16"]')
  expect(container.querySelector('[aria-label="合区日期月历"]')).toBeNull()
  expect(h.saved.mock.calls.at(-1)?.[0]).toEqual(future)
  expect(h.members.mock.calls.at(-1)?.[0]).toEqual(future)
  await click('开始规划')
  expect(h.start.mock.calls[0][0]).toMatchObject({mode:'named',namedIds:[candidateId]})
  expect(h.start.mock.calls[0][1]).toEqual(future)
  expect(container.querySelector('.ap-result')?.textContent).toContain('取第 58 名')
  expect(container.querySelector('.ap-result')?.textContent).toContain('2027-01-16')
  await click('当前跨服')
  expect(h.members.mock.calls.at(-1)?.[0]).toEqual(target)
  expect(container.querySelector('.ap-result')).toBeNull()
  expect(button('开始规划').disabled).toBe(true)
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
  h.members.mockResolvedValue({ readiness, currentQuota: null, members: [] })
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(container.textContent).toContain('缺少当月真实游戏评级')
  await click('按评级人数')
  await input('#ap-count-0', '1')
  expect(button('开始规划').disabled).toBe(true)
  await click('开始规划')
  expect(h.start).not.toHaveBeenCalled()
  expect(container.querySelector<HTMLButtonElement>('.ap-protect-trigger')?.disabled).toBe(true)
  expect(container.querySelector('.pc-member-dialog')).toBeNull()
})
it('submits public selections and displays the verified result without raw digits or a JSON action', async () => {
  vi.useFakeTimers()
  h.start.mockResolvedValue({ id: 'test-job', target, status: 'running' })
  h.read.mockResolvedValue({ id: 'test-job', target, status: 'succeeded', result })
  await act(async () => root.render(<AlliancePlannerPage />))
  await click('按评级人数')
  await input('#ap-count-0', '1')
  await press('.ap-protect-trigger')
  await press('.pc-member-card')
  await click('完成')
  await click('开始规划')
  expect(h.start.mock.calls[0][0]).toMatchObject({ counts: [1,0,0,0,0], protectedIds: [memberId], holdGrowthPercent: 1.5, snapshotVersion: 'a'.repeat(64) })
  expect(h.start.mock.calls[0][0]).not.toHaveProperty('budgetMs')
  await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
  expect(container.textContent).not.toContain('独立回放通过')
  expect(container.querySelector('tbody tr td:last-child')?.textContent).toBe('900.71京')
  expect(container.textContent).not.toContain('不保证全局最优')
  expect(container.textContent).not.toContain('名额来源')
  expect(container.textContent).not.toContain('synthetic-rule')
  expect(button('导出 JSON')).toBeUndefined()
})
async function showPlan(plan: PlannerResult) {
  h.start.mockResolvedValue({ id: 'result-job', target, status: plan.status, result: plan })
  await act(async () => root.render(<AlliancePlannerPage />))
  await click('按评级人数')
  await input('#ap-count-0', '1')
  await click('开始规划')
  return container.querySelector<HTMLElement>('.ap-result')!
}
it('renders the five rating shares in site order using the verified 68-person roster', async () => {
  const counts = [9, 8, 14, 13, 24]
  const view = await showPlan({ ...result, finalRoster: Array.from({ length: 68 }, (_, i) => ({
    id: String(i), name: `成员${i}`, power: String(500 - i),
  })), timeline: [{ ...result.timeline[0], countsBefore: counts, countsAfter: counts }] })
  const after = view.querySelectorAll('.ap-distribution')[1]
  expect(after.textContent).toContain('共 68 人')
  const segments = [...after.querySelectorAll<HTMLElement>('.ap-grade-bar span')]
  expect(segments.map(s => Number(s.style.flexGrow))).toEqual(counts)
  expect(segments.map(s => s.style.backgroundColor)).toEqual(['s','a','b','c','d'].map(t => `var(--rating-fill-${t})`))
  expect(view.querySelector('.ap-result-fold')?.hasAttribute('open')).toBe(false)
  await press('.ap-result-fold summary')
  expect(view.querySelector('.ap-result-fold')?.hasAttribute('open')).toBe(true)
})
it('compares actual and planned grades and preserves the order of transfers and arrivals', async () => {
  const step = result.timeline[0]
  const view = await showPlan({ ...result, month: 1, holderCount: 1, holdPersonDays: 27,
    timeline: [
      { ...step, countsBefore: [0,0,0,0,1], countsAfter: [0,0,0,0,1] },
      { ...step, month: 1, date: '2026-12-01', holds: [memberId], countsBefore: [0,0,0,1,0], countsAfter: [1,0,1,0,0],
        quotaAfter: [2,0,2,0], events: [
          { type: 'retire', id: 'old', label: '离盟成员' },
          { type: 'quota', from: 1, to: 0, count: 1 },
          { type: 'arrival', id: 'new', label: '新成员', tier: 0 },
          { type: 'quota', from: 3, to: 2, count: 1 },
          { type: 'arrival', id: 'next', label: '另一位', tier: 2 },
        ] },
    ], finalRoster: [{ id: 'new', name: '新成员', power: '9007199254740993123' },
      { id: 'next', name: '另一位', power: '9007199254740993124' }] })
  const [before, after] = view.querySelectorAll('.ap-distribution')
  expect(before.textContent).toContain('共 1 人')
  expect(after.textContent).toContain('共 2 人')
  expect([...after.querySelectorAll('.ap-grade-legend li')].map(item => item.textContent))
    .toEqual(['至尊1','巅峰0','精锐1','逍遥0','云游0'])
  expect([...after.querySelectorAll<HTMLElement>('.ap-grade-bar span')].map(item => item.style.flexGrow)).toEqual(['1','1'])
  expect(view.textContent).toContain('模拟招募')
  expect(view.textContent).toContain('2026-12-01')
  expect(view.querySelectorAll('.ap-step')).toHaveLength(2)
  const actions = view.querySelectorAll('.ap-step')[1].querySelectorAll('.ap-event')
  expect([...actions].map(e => e.querySelector('strong')?.textContent)).toEqual(['卡增长','退盟','调档','入盟','调档','入盟'])
  expect(actions[0].textContent).toContain('合成成员')
  expect(actions[3].querySelector('.ap-tier')?.textContent).toBe('至尊')
  expect(view.querySelector('.ap-step-quota')).toBeNull()
  await click('展开明细')
  expect(view.querySelectorAll('.ap-step-quota')).toHaveLength(2)
  expect(view.querySelectorAll('.ap-step-quota')[1].textContent).toContain('至尊1 → 2')
  expect(view.querySelector('.ap-step .ap-distribution')?.textContent).toContain('共 1 人')
  await click('收起明细')
  expect(view.querySelector('.ap-step-quota')).toBeNull()
  expect(view.querySelector('tbody tr')?.textContent).toContain('另一位')
  expect(view.querySelector('tbody tr td:last-child')?.textContent).toBe('900.71京')
  expect(view.querySelector('tbody small')).toBeNull()
  expect(view.querySelector('.ap-metrics')?.textContent).toContain('预计合盟后总战力 1801.43京')
})
it('sums only the final roster before formatting, without double counting arrivals or rounding through Number', async () => {
  const view = await showPlan({ ...result, finalRoster: [
    { id:memberId, name:'留盟', power:'9999999999999998' },
    { id:candidateId, name:'新入盟', power:'1' },
  ], timeline:[{...result.timeline[0], powers:{ [memberId]:'9999999999999998',old:'30000000000000',[candidateId]:'1' },
    events:[{type:'retire',id:'old',label:'退盟成员'}, {type:'arrival',id:candidateId,label:'新入盟',tier:4}]}] })
  expect(view.querySelector('.ap-metrics')?.textContent).toContain('预计合盟后总战力 9999.99万亿')
  expect(view.textContent).not.toContain('9999999999999998')
})
it('does not suggest a removed export action when saving fails', async () => {
  h.start.mockResolvedValue({ id:'unsaved', target, status:'succeeded', result, saveFailed:true })
  await act(async () => root.render(<AlliancePlannerPage />))
  await click('按评级人数')
  await input('#ap-count-0','1')
  await click('开始规划')
  expect(container.querySelector('.ap-result [role=alert]')?.textContent).toContain('未能保存')
  expect(container.textContent).not.toContain('导出 JSON')
})
it('labels the inserted rating event without counting it as another month start', async () => {
  const view = await showPlan({...result,month:3,merge:{month:'2026-12',date:'2026-12-16',offset:2,
    size:32,local:'A',peer:'B',prefixes:[2,5,10,15]},
    timeline:['2026-11-04','2026-12-01','2026-12-16','2027-01-01'].map((date,month)=>({...result.timeline[0],month,date}))})
  expect([...view.querySelectorAll('.ap-step-date')].map(cell=>cell.textContent))
    .toEqual(['当前2026-11-04','第 1 次月初2026-12-01','合区重评2026-12-16','第 2 次月初2027-01-01'])
})
it('shows a continued hold after admission, then releases once and counts only final power', async () => {
  const step = result.timeline[0]
  const view = await showPlan({...result, month:2, holderCount:1,
    assumptions:{...result.assumptions, unusedGrowthIsAutomaticReserve:true, reserveRecoveryPercent:90},
    timeline:[step,
      {...step, month:1, date:'2026-12-01', holds:[candidateId], events:[{type:'arrival',id:candidateId,label:'合成候选',tier:4}]},
      {...step, month:2, date:'2027-01-01', holds:[candidateId], reserveReleases:{[candidateId]:'150000000'}}],
    finalRoster:[{id:candidateId,name:'合成候选',power:'1150000000'}]})
  const steps = view.querySelectorAll('.ap-step')
  expect(steps[1].textContent).toContain('入盟后继续卡增长')
  expect(steps[1].textContent).not.toContain('释放储备')
  expect(steps[2].textContent).toContain('释放储备')
  expect(steps[2].textContent).toContain('1.5亿')
  expect(view.querySelector('.ap-total-power')?.textContent).toContain('11.5亿')
  expect(view.querySelector('.ap-total-power')?.textContent).toContain('含释放')
  expect(container.textContent).not.toContain('少涨战力的 90% 计入储备')
  expect(container.textContent).not.toContain('少涨的战力不计入储备')
})
it('keeps an old stored plan at its original power without simulating a release', async () => {
  const view = await showPlan({...result, holderCount:1, month:1, timeline:[result.timeline[0],
    {...result.timeline[0], month:1, date:'2026-12-01', holds:[memberId]}]})
  expect(view.textContent).toContain('旧方案未计入储备')
  expect(view.querySelector('.ap-total-power')?.textContent).toContain('900.71京')
  expect(view.querySelector('.ap-total-power')?.textContent).not.toContain('含释放')
  expect(view.querySelector('.ap-event-release')).toBeNull()
})
it('does not count uncertain grades twice or turn unavailable ratings into zeroes', async () => {
  const view = await showPlan({ ...result, timeline: [{ ...result.timeline[0], countsBefore: null, countsAfter: [1,1,0,0,0] }] })
  const [before, after] = view.querySelectorAll('.ap-distribution')
  expect(before.textContent).toContain('暂无评级数据')
  expect(after.textContent).toContain('共 1 人')
  expect(after.textContent).toContain('可能计入多个档位')
  expect(view.querySelector('.ap-grade-bar')).toBeNull()
  expect(view.textContent).not.toContain('NaN')
})
it('does not present a limited attempt as an empty final roster', async () => {
  const view = await showPlan({ ...result, complete: false, status: 'limited', verification: null, month: null,
    timeline: [], finalRoster: [], reason: '可调整目标人数后再试。' })
  expect(view.textContent).toContain('可调整目标人数后再试。')
  expect(view.querySelector('.ap-distribution, .ap-metrics, .ap-step, table')).toBeNull()
  expect(button('导出 JSON')).toBeUndefined()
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
  expect(container.querySelector('.ap-current')?.textContent).toContain('当前目标')
  expect(container.querySelector('.ap-selector')?.textContent).not.toContain('999')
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
  expect(container.querySelector('#ap-guild-search')?.getAttribute('aria-label')).toBe('搜索妖盟')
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
  expect(container.querySelector('.ap-readiness, label[for="ap-guild-search"]')).toBeNull()
  for (const removed of ['估计群体成长', '搜索并选择任意妖盟', '区服 101 · 妖盟 test-a', '读取自本站当前快照', '快照日期', '成长模型：']) {
    expect(container.textContent).not.toContain(removed)
  }
})
it('keeps settings in the target panel and shows the four site quotas in rating colors, including zero', async () => {
  h.members.mockResolvedValue({ ...response(), currentQuota: [2,3,5,0] })
  await act(async () => root.render(<AlliancePlannerPage />))
  const panel = container.querySelector('.ap-mode')!.closest('.ap-panel')!
  expect(panel.querySelector('#ap-capacity')).not.toBeNull()
  expect(panel.querySelector('#ap-hold')).not.toBeNull()
  expect(panel.querySelector('.ap-actions')).not.toBeNull()
  expect(container.querySelector('#ap-budget, .ap-settings')).toBeNull()
  expect(container.textContent).not.toMatch(/规划设置|搜索预算/)
  expect(panel.querySelector('.ap-quotas input')).toBeNull()
  expect(['s','a','b','c'].map(tone => panel.querySelector(`.ap-quotas .badge-${tone}`)?.textContent))
    .toEqual(['至尊2','巅峰3','精锐5','逍遥0'])
})
it('keeps verified manual values separate from site quotas and never carries them to the next guild', async () => {
  h.members.mockResolvedValueOnce({ ...response(), currentQuota: [2,3,5,0] })
    .mockResolvedValueOnce({ ...response(), currentQuota: [9,3,5,0] })
  await act(async () => root.render(<AlliancePlannerPage />))
  await click('按评级人数')
  await input('#ap-count-0', '1')
  await press('.ap-check input')
  expect(container.querySelectorAll('.ap-quotas input')).toHaveLength(4)
  expect(container.querySelector<HTMLInputElement>('#ap-quota-3')?.value).toBe('0')
  await input('#ap-quota-0', '9')
  expect(button('开始规划').disabled).toBe(true)
  expect(container.textContent).toContain('名额已变更，请重新预检')
  await click('重新预检')
  expect(h.members.mock.calls.at(-1)?.[1]).toEqual([9,3,5,0])
  expect(button('开始规划').disabled).toBe(false)
  await press('.ap-check input')
  expect(container.querySelector('.ap-quotas .badge-s')?.textContent).toBe('至尊2')
  expect(button('开始规划').disabled).toBe(true)
  await press('.ap-check input')
  await input('#ap-quota-0', '8')
  h.params = new URLSearchParams('regionId=102&unionId=other')
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(container.querySelector('.ap-quotas input')).toBeNull()
  expect(container.querySelector('.ap-quotas .badge-s')?.textContent).toBe('至尊1')
})
it('never invents unknown quotas and requires a new preflight after manual input', async () => {
  h.members.mockResolvedValueOnce({ readiness: ready(false), currentQuota: null, members: [] })
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(container.querySelector<HTMLInputElement>('#ap-quota-0')?.value).toBe('')
  for (let i = 0; i < 4; i++) await input(`#ap-quota-${i}`, String(i + 1))
  await click('重新预检')
  expect(h.members.mock.calls.at(-1)?.[1]).toEqual([1,2,3,4])
})
it('polls an assigned queue position without resubmitting and can cancel before execution',async()=>{
  vi.useFakeTimers()
  h.start.mockResolvedValue({id:'waiting',target,status:'running',queuePosition:3})
  h.read.mockResolvedValue({id:'waiting',target,status:'running',queuePosition:1})
  h.cancel.mockResolvedValue({id:'waiting',target,status:'cancelled'})
  await act(async()=>root.render(<AlliancePlannerPage/>))
  await click('按评级人数')
  await input('#ap-count-0','1')
  await click('开始规划')
  expect(container.textContent).toContain('当前排在第 3 位')
  expect(button('开始规划').disabled).toBe(true)
  await act(async()=>{await vi.advanceTimersByTimeAsync(1000)})
  expect(container.textContent).toContain('当前排在第 1 位')
  await click('取消任务')
  await act(async()=>{await vi.advanceTimersByTimeAsync(4000)})
  expect(container.textContent).toContain('已取消')
  expect(h.start).toHaveBeenCalledOnce()
  expect(h.read).toHaveBeenCalledOnce()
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
it('opens only the target roster, searches by name or server and preserves protection across reopen', async () => {
  const data = response()
  data.members.push({ ...data.members[0], id: 'member_' + 'z'.repeat(32), name: '第二位', serverLabel: '合成山8服', power: '20000', rate: 0 })
  h.members.mockResolvedValue(data)
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(container.querySelector('.pc-member-dialog')).toBeNull()
  expect(container.textContent).not.toContain('合成成员')
  await press('.ap-protect-trigger')
  expect(container.querySelector('.pc-member-dialog h2')?.textContent).toBe('本盟成员保护')
  expect(container.querySelectorAll('.pc-member-card')).toHaveLength(2)
  expect(container.querySelector('.pc-member-card')?.textContent).toContain('合成成员至尊')
  expect(container.querySelector('.pc-member-dialog')?.textContent).not.toContain('合成候选')
  await press('.pc-member-card')
  await input('[aria-label="筛选妖盟成员"]', '山8服')
  expect(container.querySelector('.pc-member-card')?.textContent).toContain('第二位云游')
  await press('.pc-member-card')
  await click('完成')
  expect(container.querySelector('.ap-protect-trigger')?.textContent).toContain('已保护 2 / 2 人')
  await press('.ap-protect-trigger')
  expect(container.querySelectorAll('.pc-member-card[aria-pressed="true"]')).toHaveLength(2)
  await input('[aria-label="筛选妖盟成员"]', '第二位')
  await press('.pc-member-card')
  await press('.pc-member-dialog-close')
  expect(container.querySelector('.ap-roster')?.textContent).not.toContain('第二位')
  await press('.ap-roster .ap-recruits button')
  expect(container.querySelector('.ap-protect-trigger')?.textContent).toContain('已保护 0 / 2 人')
  expect(h.members).toHaveBeenCalledTimes(1)
})
it('resets selection, protection and open dialog when switching planning targets', async () => {
  await act(async () => root.render(<AlliancePlannerPage />))
  await chooseGuilds('test-b')
  await press('.pc-member-card')
  await click('完成')
  await press('.ap-protect-trigger')
  await press('.pc-member-card')
  h.params = new URLSearchParams('regionId=102&unionId=other')
  await act(async () => root.render(<AlliancePlannerPage />))
  expect(container.querySelector('.pc-member-dialog')).toBeNull()
  expect(container.querySelector('.ap-recruits')).toBeNull()
  expect(container.querySelector('.ap-protect-trigger')?.textContent).toContain('已保护 0 / 1 人')
  expect(button('开始规划').disabled).toBe(true)
})
it('allows retiring members who become cloud later and blocks only true capacity shortages', async () => {
  const data = response()
  data.currentQuota = [2,3,4,6]
  data.members = Array.from({length:8}, (_,i) => ({
    ...data.members[i<5 ? 0 : 1], id:'member_' + String(i).padStart(32,'0'), name:'道友' + i,
    unionId: i<5 ? 'test-a' : 'test-b', unionName: i<5 ? '测试本盟' : '外盟乙',
    own: i<5, rate: i<5 ? (i === 0 ? 0 : 2) : 0,
  }))
  h.members.mockResolvedValue(data)
  await act(async () => root.render(<AlliancePlannerPage />))
  await input('#ap-capacity','6')
  await chooseGuilds('test-b')
  for (const card of container.querySelectorAll<HTMLButtonElement>('.pc-member-card')) await act(async () => card.click())
  await click('完成')
  expect(container.textContent).toContain('本盟 5 人 · 招募 3 人 · 需腾位 2 人 · 当前未保护云游 1 人 · 另有 1 人需在后续月份降为云游后腾位')
  expect(button('开始规划').disabled).toBe(false)
  await input('#ap-capacity','4')
  expect(container.textContent).toContain('另有 3 人需在后续月份降为云游后腾位')
  expect(button('开始规划').disabled).toBe(false)
  await press('.ap-protect-trigger')
  for (const card of container.querySelectorAll<HTMLButtonElement>('.pc-member-card')) await act(async () => card.click())
  await click('完成')
  expect(container.textContent).toContain('还差 4 个位置。当前容量最多招募 0 人')
  await input('#ap-capacity','6')
  expect(container.textContent).toContain('还差 2 个位置')
  expect(container.textContent).toContain('最多招募 1 人')
  expect(container.textContent).toContain('8')
  expect(button('开始规划').disabled).toBe(true)
  await click('开始规划')
  expect(h.start).not.toHaveBeenCalled()
  await input('#ap-capacity','8')
  expect(button('开始规划').disabled).toBe(false)
  expect(container.textContent).not.toContain('还差')
})
it.each([
  ['planner_invalid_result','未通过校验'],
  ['planner_unavailable','暂时不可用'],
  ['planner_invalid_input','参数'],
  ['planner_output_limit','分批'],
  ['planner_snapshot_changed','重新预检'],
])('explains %s without asking for an unrelated preflight', async (error, message) => {
  h.start.mockResolvedValue({id:'fail',status:'failed',target,error})
  await act(async () => root.render(<AlliancePlannerPage />))
  await chooseGuilds('test-b'); await press('.pc-member-card'); await click('完成')
  await click('开始规划')
  const text = container.querySelector('.ap-result .ap-error')?.textContent
  expect(text).toContain(message)
  if (error !== 'planner_snapshot_changed') expect(text).not.toContain('重新预检')
  await click('重新预检')
  expect(container.querySelector('.ap-result .ap-error')).toBeNull()
  expect(h.start).toHaveBeenCalledTimes(1)
  expect(button('开始规划').disabled).toBe(false)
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
  await press('.ap-protect-trigger')
  expect(container.querySelectorAll('.pc-member-card')).toHaveLength(65)
  await press('.pc-member-card')
  await click('完成')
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

it('sends the selected release date and keeps post-completion ratings separate from completion',async()=>{
  h.saved.mockResolvedValue({id:'old',status:'succeeded',target,result:{...result,
    postRatings:[{date:'2026-12-01',counts:[1,0,0,0,0],totalPower:'9007199254740993123',
      reserveReleases:{},reserveBalance:{[memberId]:'100'}}]}})
  h.start.mockResolvedValue({id:'attempt',status:'cancelled',target})
  await act(async()=>root.render(<AlliancePlannerPage/>))
  expect(container.textContent).toContain('合盟后两期推演')
  expect(container.textContent).toContain('剩余储备 100')
  expect(container.textContent).toContain('当前即可完成')
  await click('按评级人数')
  await input('#ap-count-1','1')
  await input('.ap-release-grid input','101')
  expect(button('开始规划').disabled).toBe(true)
  await input('.ap-release-grid input','40')
  await click('开始规划')
  expect(h.start.mock.calls[0][0].releaseByDate).toEqual({'2026-12-01':40})
})
