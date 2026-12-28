// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SimulationAnalysis, SimulationRoster } from '../../shared/mergeSimulation'
import { BrowserRouter } from '../router'
import { CrossMergePreview } from './CrossMergePreview'
import { simulationPlayers, simulationSummary, type MergePreview } from './mergeSimulationModel'

const side = (id:number) => ({
  id, nextRegionId:3-id, label:'山'+id, size:32, sourceRegionIds:[id+100], bandLabel:'32合区',
  minSid:32*id-31, maxSid:32*id, collectedAt:null, alliances:[{
    id:String(id), name:'盟'+id, unionId:String(id), sourceRegionId:id+100, totalPower:String(100+id),
    rank:1, memberCount:67, allianceTag:null,
  }],
})
const pair:MergePreview = {label:'64合预览 · 01',sides:[side(1),side(2)]}
const members = pair.sides.flatMap((s,sideIndex)=>Array.from({length:67},(_,i)=>({
  id:'member_'+String(i+sideIndex*100).padStart(32,'0'), name:(sideIndex?'乙':'甲')+i, serverLabel:'服'+s.id,
  power:String(9007199254740992n+BigInt(i*2+sideIndex)), unionId:String(s.id),
})))
const roster:SimulationRoster = {day:'2026-12-27',version:'a'.repeat(64),members}
const analysis:SimulationAnalysis = {
  forecast:true, supremeLine:'10000000000000',
  values:Object.fromEntries(members.map((m,i)=>[m.id,{rate:i%2 ? 4 : 0,mergedRate:3,
    damageBuff:i%2 ? 103 : 0,damageReduction:200,strongHeal:i%2 ? 55 : null,weakHeal:null}])),
}
let host:HTMLDivElement, root:Root
const find = (text:string) => [...host.querySelectorAll('button')].find(b=>b.textContent===text)
const click = async (text:string) => act(async () => { find(text)!.click() })
const press = async (selector:string) => act(async () => { host.querySelector<HTMLElement>(selector)!.click() })
const setInput = async (selector:string, text:string) => act(async () => {
  const el = host.querySelector<HTMLInputElement>(selector)!
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(el,text)
  el.dispatchEvent(new Event('input',{bubbles:true}))
})
const names = () => [...host.querySelectorAll('.ms-member strong')].map(m=>m.textContent)
const render = async (initialRegionId=2, canSimulate=true) => act(async () => {
  root.render(<BrowserRouter><CrossMergePreview pair={pair} close={vi.fn()} initialRegionId={initialRegionId}
    canSimulate={canSimulate} /></BrowserRouter>)
})
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })

it('does not query simulations when viewing the board and hides the entry without access', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch',fetch)
  await render(1,false)
  expect(find('模拟妖盟')).toBeUndefined()
  expect(host.querySelectorAll('.merge-ranking li')).toHaveLength(2)
  await render()
  await click('妖盟战力榜')
  expect(fetch).not.toHaveBeenCalled()
})

it('keeps the forecast switch for incomplete reference rosters and labels estimates', async () => {
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({...roster,analysis:{...analysis,missingMembers:75}})))
  await render()
  await click('模拟妖盟')
  await click('合区预估')
  expect(host.textContent).toContain('缺 75 人，按已核实成员估算')
  expect(host.textContent).not.toContain('仅显示本月实采评级')
})

it('does not show the generic insufficient-data warning when no grade can be estimated', async () => {
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({...roster,analysis:{...analysis,forecast:false}})))
  await render()
  await click('模拟妖盟')
  expect(host.textContent).not.toContain('合区参考数据不足')
  expect(host.querySelector('.ms-grades')).not.toBeNull()
  expect(find('合区预估')).toBeUndefined()
})

it('uses the clicked B plane, exact top N and full merged order; unlimited accounts never post', async () => {
  const fetch = vi.fn(async () => Response.json({...roster,analysis}))
  vi.stubGlobal('fetch',fetch)
  await render()
  await click('模拟妖盟')
  expect(names()).toHaveLength(65)
  expect(names().at(0)).toBe('乙66')
  expect(names().at(-1)).toBe('乙2')
  await click('对面 A')
  expect(names()[0]).toBe('甲66')
  await setInput('.ms-controls input','2')
  await click('双位面合榜')
  expect(names()).toEqual(['乙66','甲66'])
  expect(host.querySelector('.ms-metrics')?.textContent).toContain('平均增伤5.15%')
  expect(host.querySelector('.ms-metrics')?.textContent).toContain('平均强疗5.5%1/2 人有数据')
  expect(host.querySelector('.ms-metrics')?.textContent).toContain('平均弱疗—')
  expect(host.querySelector('.ms-grades')?.textContent).toContain('云游 1')
  await click('合区预估')
  expect(host.querySelector('.ms-grades')?.textContent).toContain('巅峰 2')
  await press('.ms-member button')
  expect(names()).toEqual(['甲66'])
  expect(host.querySelector('.ms-grades')?.textContent).toContain('巅峰 1')
  await click('恢复战力前 2 人')
  expect(names()).toEqual(['乙66','甲66'])
  await setInput('.ms-controls input','201')
  expect(host.querySelector('[role=alert]')?.textContent).toContain('200')
  expect(fetch).toHaveBeenCalledOnce()
})

it('uses the shared multi-guild picker and bills only an explicit result, never a filter or edit', async () => {
  const fetch = vi.fn(async (_url:string,init:RequestInit) => init.method==='POST'
    ? Response.json({values:{},forecast:false,averages:[{key:'damageBuff',mean:21,count:2}]}) : Response.json(roster))
  vi.stubGlobal('fetch',fetch)
  await render(1)
  await click('模拟妖盟')
  expect(names()[0]).toBe('甲66')
  expect(host.querySelector('.ms-metrics')).toBeNull()
  await click('清空阵容')
  await press('.ms-pick .pc-filter-trigger')
  await press('[data-filter-option-key="1"] input')
  await press('[data-filter-option-key="2"] input')
  await click('确定')
  await setInput('.pc-member-dialog input','66')
  await press('.pc-member-card:nth-child(1)')
  await press('.pc-member-card:nth-child(2)')
  await click('完成')
  expect(names()).toEqual(['乙66','甲66'])
  expect(fetch).toHaveBeenCalledOnce()
  expect(fetch.mock.calls[0][0]).toBe('/local-data/cross/merge-simulation?regionId=1&peerId=2')
  expect(fetch.mock.calls[0][1].headers).not.toHaveProperty('x-wendingtai-visit')
  await click('查看模拟结果 · 1 积分')
  const post = fetch.mock.calls[1][1]
  expect(post.headers).toHaveProperty('x-wendingtai-visit')
  expect(JSON.parse(String(post.body))).toEqual({version:roster.version,ids:[members[133].id,members[66].id]})
  expect(host.querySelector('.ms-metrics')?.textContent).toContain('21%')
  await click('妖盟战力榜')
  await click('模拟妖盟')
  expect(names()).toEqual(['乙66','甲66'])
  expect(host.querySelector('.ms-metrics')?.textContent).toContain('21%')
  await press('.ms-member button')
  expect(names()).toEqual(['甲66'])
  expect(host.querySelector('.ms-metrics')).toBeNull()
  expect(find('查看模拟结果 · 1 积分')).toBeTruthy()
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('handles exhausted points and a stale roster without an automatic retry', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(roster))
    .mockResolvedValueOnce(Response.json({message:'积分已用完'},{status:429}))
    .mockResolvedValueOnce(Response.json({message:'成员名单已更新'},{status:409}))
    .mockResolvedValueOnce(Response.json({...roster,members:members.slice(0,1)}))
  vi.stubGlobal('fetch',fetch)
  await render(1)
  await click('模拟妖盟')
  await click('查看模拟结果 · 1 积分')
  expect(host.textContent).toContain('积分已用完')
  expect(fetch).toHaveBeenCalledTimes(2)
  await click('查看模拟结果 · 1 积分')
  expect(host.textContent).toContain('成员名单已更新')
  await click('重新载入名单')
  expect(names()).toEqual(['甲0'])
  expect(fetch.mock.calls[3][1].method).toBeUndefined()
  expect(fetch).toHaveBeenCalledTimes(4)
})

it('deduplicates IDs, not names, and never averages missing samples as zero', () => {
  const a = members[0], b = {...members[1], name:a.name}
  const selected = simulationPlayers(pair,[a,b,a,{...a,id:'other',unionId:'3'}])
  expect(selected).toHaveLength(2)
  const result = simulationSummary(selected,analysis)
  expect(result.total).toBe('18014398509481986')
  expect(result.average).toBe('9007199254740993')
  expect(result.averages.map(item=>item.mean)).toEqual([5.15,20,5.5,null])
  expect(simulationSummary(selected,{forecast:false,values:{}}).unknown).toBe(2)
})
