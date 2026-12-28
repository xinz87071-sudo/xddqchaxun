import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import vm from 'node:vm'
import { simulationAverages } from '../shared/mergeSimulation'

const own={regionId:101,unionId:'1010'}
const identity={bound:true,siteUser:{id:11,role:'member',region_id:101,union_id:'1010',alliance_name:'本盟'}}
const members=Array.from({length:6},(_,i)=>({id:'member_'+String(i).padStart(32,'0'),name:'玩家'+i,
  power:String(9007199254740992n+BigInt(i)),rate:i%5,own:i<2,unionName:['本盟','本盟','甲盟','甲盟','乙盟','乙盟'][i],
  unionId:i<2?'1010':i<4?'1011':'1020',peer:i>=4,serverLabel:'服'+i}))
const roster={readiness:{status:'ready',snapshotVersion:'a'.repeat(64),asOfDay:'2026-12-28',
  issues:[],counts:{reservedOwn:2,missingMembers:2}},members,currentQuota:[2,3,5,5]}
const finished={id:'last',status:'succeeded',target:own,result:{complete:true,month:0,holderCount:1,
  finalRoster:members.slice(0,2),timeline:[{date:'2026-12-28',month:0,holds:[members[0].id],events:[
    {type:'arrival',id:members[1].id,tier:2}],quotaAfter:[1,2,3,4],countsBefore:[0,0,0,0,1],countsAfter:[0,0,1,0,1]}]}}
function harness(route:string, current:object=identity) {
  const api={get:vi.fn(),post:vi.fn(),request:vi.fn(),newVisit:()=> 'fixture-visit',token:()=> 'test',pointsError:()=>''}
  const wx={showToast:vi.fn(),switchTab:vi.fn(),navigateTo:vi.fn()}
  const modules: Record<string,any>={api,auth:{ensureLogin:async()=>current,readStoredIdentity:()=>current},share:{createShareMessage:()=>({})}}
  const read=(file:string)=>fs.readFileSync(new URL(file,import.meta.url),'utf8')
  const require=(name:string)=>modules[name.split('/').at(-1)!]
  for(const name of ['format','plannerApi','plannerModel','miniMerge']) {
    const mod={exports:{}}
    vm.runInNewContext(read('./services/'+name+'.js'),{module:mod,require,wx})
    modules[name]=mod.exports
  }
  let page:any
  vm.runInNewContext(read('./pages/'+route+'/index.js'),{Page:(p:any)=>{page=p},require,wx,setTimeout,clearTimeout})
  page.setData=(patch:object)=>Object.assign(page.data,patch)
  return {page,api,wx,modules}
}
const tap=(dataset:object)=>({currentTarget:{dataset}})
describe('mini planning and simulation',()=>{
  it('hides member actions for review and points-only identities without calling any planner endpoint',async()=>{
    for(const user of [{...identity,reviewAccess:true},{bound:false},{bound:true,siteUser:{role:'user'}}]) {
      const {page,api}=harness('alliance-planner',user)
      await page.onLoad(own)
      expect(page.data.allowed).toBe(false)
      expect(api.get).not.toHaveBeenCalled()
    }
  })
  it('restores the last result, picks across guilds, reserves missing seats and submits only selected ids',async()=>{
    const {page,api}=harness('alliance-planner')
    api.get.mockImplementation(async url=>url.includes('/saved')?{job:finished}:roster)
    await page.onLoad({})
    try {
      expect(page.data.result.arrivals).toBe(1)
      expect(page.data.result.timeline[0].rows[1].text).toContain('精锐')
      expect(page.data.form.occupied).toBe(4)
      page.openPicker(tap({kind:'named'}))
      expect(page.data.picker.options.map((o:any)=>o.name)).toEqual(['乙盟','甲盟'])
      page.pickRow(tap({id:members[5].id}))
      page.pickGuild(tap({index:1}))
      page.pickRow(tap({id:members[2].id}))
      page.pickConfirm()
      page.openPicker(tap({kind:'protect'}))
      expect(page.data.picker.rows).toHaveLength(2)
      page.pickRow(tap({id:members[0].id}))
      page.pickConfirm()
      page.field({...tap({key:'capacity'}),detail:{value:'5'}})
      expect(page.data.form.reason).toContain('还差 1 个位置')
      page.field({...tap({key:'capacity'}),detail:{value:'6'}})
      expect(page.data.form.reason).toBe('')
      expect(page.data.result.id).toBe('last')
      api.post.mockResolvedValue({id:'abc',status:'running'})
      await page.start()
      expect(api.post).toHaveBeenCalledTimes(1)
      expect(api.post.mock.calls[0][1]).toEqual({snapshotVersion:roster.readiness.snapshotVersion,mode:'named',counts:[0,0,0,0,0],
        namedIds:[members[5].id,members[2].id],protectedIds:[members[0].id],capacity:6,currentQuota:null,holdGrowthPercent:1.5})
      api.request.mockResolvedValue({id:'abc',status:'cancelled'})
      await page.poll(true)
      expect(api.request.mock.calls[0][1].method).toBe('DELETE')
      expect(page.data.result.id).toBe('last')
    } finally {page.onUnload()}
  })
  it('uses Web-compatible exact settlement dates, optional quotas, and no hidden search-budget setting',async()=>{
    const {page,api,modules}=harness('alliance-planner')
    const model=modules.plannerModel
    expect(model.dateChoices('2026-12-28')).toEqual({min:'2026-12-29',initial:'2027-01-01',max:'2027-12-31'})
    api.get.mockImplementation(async url=>url.includes('/saved')?{job:null}:{...roster,readiness:{...roster.readiness,merge:{date:'2027-01-16'}}})
    await page.onLoad(own)
    await page.choose(own,'本盟','2027-01-16')
    expect(api.get.mock.calls.at(-1)?.[0]).toContain('mergeDate=2027-01-16')
    expect(api.get.mock.calls.at(-1)?.[0]).not.toContain('mergeMonth')
    expect(modules.plannerApi.query({...own,mergeMonth:'2027-01'},[1,2,3,4])).toContain('mergeMonth=2027-01&quota=1,2,3,4')
    page.acceptSelection('named',[members[4].id])
    expect(page.data.form.reason).toBe('')
    page.toggleQuota()
    page.field({...tap({key:'quota',index:0}),detail:{value:'1'}})
    expect(page.data.form.reason).toContain('重新预检')
    expect(model.planBody(page.data)).not.toHaveProperty('budgetMs')
    page.onUnload()
  })
  it('retries a timed-out future roster only once, retaining valid recruits and protection on date changes',async()=>{
    const {page,api}=harness('alliance-planner')
    let attempts=0
    api.get.mockImplementation(async url=>{
      if(url.includes('/saved')) return {job:null}
      if(url.includes('mergeDate=2027-01-16') && !attempts++) throw {response:{status:408,data:{error:'planner_timeout'}}}
      const date=new URL('https://fixture.invalid'+url).searchParams.get('mergeDate')
      return {...roster,readiness:{...roster.readiness,merge:{date}}}
    })
    await page.onLoad(own)
    await page.choose(own,'本盟','2027-01-15')
    page.acceptSelection('named',[members[2].id,'gone'])
    page.acceptSelection('protect',[members[0].id])
    await page.choose(own,'本盟','2027-01-16')
    expect(attempts).toBe(2)
    expect(page.data.named).toEqual([members[2].id])
    expect(page.data.protectedIds).toEqual([members[0].id])
    expect(page.data.form.reason).toBe('')
    expect(api.post).not.toHaveBeenCalled()
    page.onUnload()
  })
  it('renders saved merge grades, holds and power tracking without counting missing seats as members',()=>{
    const {modules}=harness('alliance-planner')
    const id=members[1].id
    const result=modules.plannerModel.planResult({...finished,
      tracking:{day:'2026-12-30',powers:{[id]:'210'},inGuild:[]},
      result:{...finished.result,month:1,merge:{offset:1,size:64,local:'A',peer:'B',month:'2027-01',prefixes:[4,13,28,43]},
        timeline:[...finished.result.timeline,{...finished.result.timeline[0],date:'2027-01-01',month:1,events:[],reserveReleases:{[id]:'40'}}],
        advice:{coverage:{reservedOwn:2},limits:[{id,date:'2027-01-01',month:1,startPower:'150',cap:'200'}]}}},members)
    expect(result.ranks).toContain('巅峰第5–13名')
    expect(result.timeline[1].label).toBe('合区重评')
    expect(result.released).toBe(true)
    expect(result.limits[0].progress).toBe('实测 210 · 已超 10')
    expect(result.roster).toHaveLength(2)
    expect(result.coverage.reservedOwn).toBe(2)
  })
  it('does not allow a delayed response to replace a more recent guild',async()=>{
    const {page,api}=harness('alliance-planner')
    let release!:(r:unknown)=>void
    const pending=new Promise(r=>{release=r})
    api.get.mockImplementation(async url=>url.includes('saved')?{job:null}:url.includes('1010')?pending:roster)
    const first=page.onLoad(own)
    await vi.waitFor(()=>expect(api.get).toHaveBeenCalled())
    await page.choose({regionId:102,unionId:'1020'},'新盟','')
    release({...roster,members:[]})
    await first
    expect(page.data.target.unionId).toBe('1020')
    expect(page.data.form.occupied).toBe(4)
    page.onUnload()
  })
  it('reads the board free, uses the clicked side, and bills only a deliberate analysis; grades never trigger a POST', async()=>{
    const {page,api}=harness('merge-preview',{bound:false})
    const sides=[101,102].map((id,i)=>({id,label:'区域'+id,alliances:[{sourceRegionId:id,unionId:i?'1020':'1011',name:'盟'+i,totalPower:String(10-i),memberCount:2}]}))
    api.get.mockResolvedValueOnce({sides,label:'64合预览 · 01'}).mockResolvedValueOnce({members,version:'v',day:'2026-12-28'})
    await page.onLoad({regionId:'102'})
    expect(api.get).toHaveBeenCalledTimes(1)
    await page.switchView(tap({view:'sim'}))
    expect(page.data.summary.members.map((m:any)=>m.name)).toEqual(['玩家5','玩家4'])
    page.selectScope(tap({scope:2}))
    expect(page.data.summary.members).toHaveLength(4)
    expect(api.post).not.toHaveBeenCalled()
    api.post.mockResolvedValue({forecast:true,values:Object.fromEntries(members.map(m=>[m.id,{rate:4,mergedRate:3}])),
      averages:simulationAverages([120,125,125.5].map(damageBuff=>({rate:4,mergedRate:3,damageBuff})))})
    await page.analyze()
    page.changeRating(tap({value:'forecast'}))
    expect(page.data.summary.grades[1].count).toBe(4)
    expect(page.data.summary.metrics[0]).toMatchObject({value:'12.35%',count:3})
    expect(api.post).toHaveBeenCalledTimes(1)
    expect(api.post.mock.calls[0][2].visit).toBe('fixture-visit')
    page.remove(tap({id:members[3].id}))
    expect(page.data.analyzed).toBe(false)
    page.onUnload()
  })
  it('computes exact top 65 and matches the website for rated and unrated players without treating unknowns as cloud',()=>{
    const {modules}=harness('merge-preview')
    const model=modules.miniMerge
    const people=Array.from({length:70},(_,i)=>({...members[0],id:String(i),side:0,power:String(9007199254740992n+BigInt(i))})).sort(modules.plannerModel.byPower)
    const team=model.teamFor(people,0,65,null)
    expect(team[0].id).toBe('69')
    expect(team[64].id).toBe('5')
    const stats=model.summarize(team,{forecast:true,values:{69:{rate:0,mergedRate:4,strongHeal:0},68:{rate:4,mergedRate:null,strongHeal:110}}},true)
    expect(stats.unknown).toBe(64)
    expect(stats.grades[0].count).toBe(1)
    expect(stats.grades[4].count).toBe(0)
    expect(stats.metrics[2]).toMatchObject({value:'5.50%',count:2})
  })
})
