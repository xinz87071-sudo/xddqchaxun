import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import vm from 'node:vm'
import { parseSimulationLine, simulationAverages, simulationRate } from '../shared/mergeSimulation'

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
  const get=vi.fn()
  const api={get,getCancelable:vi.fn((...args:unknown[])=>({promise:get(...args),abort:vi.fn()})),
    post:vi.fn(),request:vi.fn(),newVisit:()=> 'fixture-visit',token:()=> 'test',pointsError:()=>''}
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
      page.pickRow(tap({id:members[1].id}))
      page.pickConfirm()
      page.field({...tap({key:'capacity'}),detail:{value:'3'}})
      expect(page.data.form.reason).toContain('还差 3 个位置，当前最多招募 0 人')
      page.field({...tap({key:'capacity'}),detail:{value:'5'}})
      expect(page.data.form.reason).toContain('还差 1 个位置')
      page.field({...tap({key:'capacity'}),detail:{value:'6'}})
      expect(page.data.form.reason).toBe('')
      expect(page.data.result.id).toBe('last')
      api.post.mockResolvedValue({id:'abc',status:'running',queuePosition:3})
      await page.start()
      expect(page.data.jobStatus).toContain('第 3 位')
      expect(page.data.canCancel).toBe(true)
      api.request.mockResolvedValueOnce({id:'abc',status:'running'})
      await page.poll(false)
      expect(page.data.jobStatus).toContain('正在推演')
      expect(api.post).toHaveBeenCalledTimes(1)
      expect(api.post.mock.calls[0][1]).toEqual({snapshotVersion:roster.readiness.snapshotVersion,mode:'named',counts:[0,0,0,0,0],
        namedIds:[members[5].id,members[2].id],protectedIds:[members[0].id,members[1].id],capacity:6,currentQuota:null,holdGrowthPercent:1.5})
      api.request.mockResolvedValue({id:'abc',status:'cancelled'})
      await page.poll(true)
      expect(api.request.mock.calls.at(-1)?.[1].method).toBe('DELETE')
      expect(page.data.result.id).toBe('last')
    } finally {page.onUnload()}
  })
  it('allows future shrinkage but counts protected occupants above the target in the shortage',()=>{
    const {modules}=harness('alliance-planner')
    const rows=members.slice(0,4).map((m,i)=>({...m,own:i<3,rate:i<3?2:0}))
    const form={target:own,ready:{...roster.readiness,counts:{reservedOwn:0}},quota:roster.currentQuota,
      mode:'named',named:[rows[3].id],capacity:'2',hold:'1.5',protectedIds:[]}
    expect(modules.plannerModel.planState(form,rows)).toMatchObject({reason:'',retire:2,available:0,potentialRetire:3})
    const protectedIds=rows.slice(0,3).map(m=>m.id)
    expect(modules.plannerModel.planState({...form,protectedIds},rows).reason).toContain('还差 2 个位置，当前最多招募 0 人')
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
  it('plots end-of-period ratings in tier order, not quotas or reserved seats, even across a mid-month merge',()=>{
    const {modules}=harness('alliance-planner')
    const step=finished.result.timeline[0]
    const timeline=[
      {...step,events:[],countsBefore:[0,0,0,1,1],countsAfter:[0,0,0,1,1]},
      {...step,month:1,date:'2027-01-01',events:[{type:'quota',from:0,to:1}],countsAfter:[0,0,1,0,1]},
      {...step,month:2,date:'2027-01-16',events:[{type:'retire',id:members[0].id}],countsAfter:[0,1,0,0,0]},
      {...step,month:3,date:'2027-02-01',countsAfter:[1,1,0,0,0]},
    ]
    const result=modules.plannerModel.planResult({result:{...finished.result,timeline,month:3,
      merge:{offset:2,date:'2027-01-16'},advice:{coverage:{reservedOwn:2}}}},members)
    expect(result.gradeTrend.map((s:any)=>[s.label,s.total])).toEqual([
      ['当前',2],['第 1 次月初',2],['合区重评',1],['第 2 次月初',2]])
    expect(result.gradeTrend[2]).toMatchObject({merge:true,date:'2027-01-16',note:''})
    expect(result.gradeTrend[0].grades.map((g:any)=>[g.label,g.rate,g.count])).toEqual([
      ['至尊',4,0],['巅峰',3,0],['精锐',2,0],['逍遥',1,1],['云游',0,1]])
    expect(result.timeline.at(-1).grades).toEqual(result.after)
    expect(result.gradeTrend.at(-1).grades).toEqual(result.after)
  })
  it('distinguishes before and after on day zero and keeps gaps and overlapping estimates separate from zero',()=>{
    const {modules}=harness('alliance-planner')
    const step=finished.result.timeline[0]
    const plan=(timeline:object[])=>modules.plannerModel.planResult({result:{...finished.result,timeline}},members)
    expect(plan([step]).gradeTrend.map((p:any)=>[p.label,p.total])).toEqual([['规划前',1],['当前',2]])
    expect(plan([{...step,countsBefore:null}]).gradeTrend).toEqual([])
    const result=plan([step,{...step,date:'2027-01-01',month:1,countsAfter:null,events:[]},
      {...step,date:'2027-02-01',month:2,countsAfter:[1,1,0,0,1],events:[]}])
    expect(result.gradeTrend[2]).toMatchObject({grades:[],note:'暂无评级数据'})
    expect(result.timeline[2].total).toBe(2)
    expect(result.gradeTrend[3].note).toContain('多个档位')
    expect(result.timeline[2].note).toBe(result.gradeTrend[3].note)
    const missingStart=plan([{...step,countsAfter:null},{...step,date:'2027-01-01',month:1,events:[]}])
    expect(missingStart.gradeTrend.map((p:any)=>p.grades.length)).toEqual([5,0,5])
    const year=plan(Array.from({length:13},(_,month)=>({...step,month,events:[],countsBefore:step.countsAfter,
      date:new Date(Date.UTC(2026,11+month,1)).toISOString().slice(0,10)})))
    expect(year.gradeTrend[0].axis).toBe('26.12')
    expect(year.gradeTrend.at(-1).axis).toBe('27.12')
  })
  it('draws the five lines without bridging a missing period, selects dates by touch or picker and focuses a tier',()=>{
    const {modules}=harness('alliance-planner')
    const step=finished.result.timeline[0]
    const timeline=[step,{...step,date:'2027-01-01',month:1,countsAfter:null,events:[]},
      {...step,date:'2027-02-01',month:2,countsAfter:[1,0,0,1,0],events:[]}]
    const points=modules.plannerModel.planResult({result:{...finished.result,timeline}},members).gradeTrend
    const lines:string[]=[]
    const ctx:any={scale:vi.fn(),clearRect:vi.fn(),fillText:vi.fn(),beginPath:vi.fn(),moveTo:vi.fn(),
      lineTo:()=>lines.push(ctx.strokeStyle),stroke:vi.fn(),setLineDash:vi.fn(),arc:vi.fn(),fill:vi.fn()}
    const node={getContext:()=>ctx}
    const query={in:()=>query,select:()=>query,fields:()=>query,
      exec:(cb:Function)=>cb([{node,width:280,height:165,left:24}])}
    const wx={createSelectorQuery:()=>query,getWindowInfo:()=>({pixelRatio:2})}
    let spec:any
    vm.runInNewContext(fs.readFileSync(new URL('./components/planner-grade-trend/index.js',import.meta.url),'utf8'),
      {Component:(c:any)=>{spec=c},wx})
    const chart:any={...spec.methods,data:{...spec.data,points},
      setData(patch:object,cb?:()=>void){Object.assign(this.data,patch);cb?.()}}
    spec.lifetimes.ready.call(chart)
    expect(node).toMatchObject({width:560,height:330})
    expect(chart.data.selected).toBe(3)
    for(const g of points[0].grades) expect(lines.filter(c=>c===g.color)).toHaveLength(1)
    chart.onTouch({touches:[{clientX:25}]})
    expect(chart.data.selected).toBe(0)
    chart.onTouch({touches:[{x:278}]})
    expect(chart.data.selected).toBe(3)
    chart.onPick({detail:{value:'2'}})
    expect(chart.data.selected).toBe(2)
    chart.onFocus(tap({index:0}))
    expect(chart.data.focus).toBe(0)
    chart.onFocus(tap({index:0}))
    expect(chart.data.focus).toBe(-1)
    chart.data.points=points.slice(0,2)
    chart.refresh()
    expect(chart.data.selected).toBe(1)
    spec.lifetimes.detached.call(chart)
  })
  it('does not allow a delayed response to replace a more recent guild',async()=>{
    const {page,api}=harness('alliance-planner')
    let release!:(r:unknown)=>void
    const pending=new Promise(r=>{release=r})
    api.get.mockImplementation(async url=>url.includes('saved')?{job:null}:url.includes('1010')?pending:roster)
    const first=page.onLoad(own)
    await vi.waitFor(()=>expect(api.get).toHaveBeenCalled())
    await page.choose({regionId:102,unionId:'1020'},'新盟','')
    expect(api.getCancelable.mock.results[0].value.abort).toHaveBeenCalledOnce()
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
  it('filters before ranking and limits point-paid picks to the confirmed guilds on either side',async()=>{
    const {page,api}=harness('merge-preview',{bound:false})
    const sides=[101,102].map((id,i)=>({id,size:32,label:'区域'+id,alliances:(i?['1020']:['1010','1011']).map(unionId=>({
      sourceRegionId:id,unionId,name:'盟'+unionId,totalPower:unionId,memberCount:2,
    }))}))
    api.get.mockResolvedValueOnce({sides,label:'64合预览'}).mockResolvedValueOnce({members,version:'v',day:'2026-12-28'})
    await page.onLoad({regionId:'102'})
    await page.switchView(tap({view:'sim'}))
    const toggle=(id:string)=>page.toggleGuild(tap({index:page.data.guildPicker.findIndex((g:any)=>g.id===id)}))
    const names=()=>page.data.summary.members.map((m:any)=>m.name)
    page.openGuildFilter()
    toggle('1010')
    page.closeGuildFilter()
    expect(names()).toEqual(['玩家5','玩家4'])
    page.openGuildFilter()
    toggle('1010')
    toggle('1011')
    page.confirmGuilds()
    expect(names()).toEqual(['玩家3','玩家2','玩家1','玩家0'])
    expect(page.data.listed).toBe(4)
    expect(page.data.available).toBe(4)
    page.setTop({detail:{value:'3'}})
    expect(names()).toEqual(['玩家3','玩家2','玩家1'])
    page.selectPlayers()
    expect(page.data.picker.options.map((g:any)=>g.id)).toEqual(['1011','1010'])
    page.pickRow(tap({id:members[3].id}))
    page.pickConfirm()
    expect(names()).toEqual(['玩家2','玩家1'])
    page.restoreTop()
    expect(names()).toEqual(['玩家3','玩家2','玩家1'])
    page.openGuildFilter()
    toggle('1011')
    page.confirmGuilds()
    expect(names()).toEqual(['玩家1','玩家0'])
    expect(api.post).not.toHaveBeenCalled()
    api.post.mockResolvedValue({forecast:true,allowCustomLine:true,supremeLine:'9007300000000000',
      values:Object.fromEntries(members.slice(0,2).map(m=>[m.id,{rate:2,mergedRate:3,lineBands:{first:[null,null,null]}}]))})
    await page.analyze()
    expect(api.post.mock.calls[0][1].ids).toEqual([members[1].id,members[0].id])
    page.changeRating(tap({value:'forecast'}))
    expect(page.data.editable).toBe(true)
    expect(page.data.editingLine).toBe(false)
    page.editLine()
    expect(page.data.editingLine).toBe(true)
    page.setLine({detail:{value:'8.67'}})
    page.finishLine()
    expect(page.data.editingLine).toBe(false)
    expect(page.data.lineInput).toBe('8.67')
    expect(page.data.summary.grades[0].count).toBe(2)
    page.changeRating(tap({value:'current'}))
    expect(page.data.summary.grades[2].count).toBe(2)
    page.changeRating(tap({value:'forecast'}))
    page.selectPlayers()
    expect(page.data.picker.rows[0].grade).toBe('至尊')
    page.pickClose()
    page.editLine()
    page.setLine({detail:{value:'-1'}})
    expect(page.data.invalidLine).toBe(true)
    page.finishLine()
    expect(page.data.lineInput).toBe('8.67')
    expect(page.data.invalidLine).toBe(false)
    page.resetLine()
    expect(page.data.lineInput).toBe('')
    expect(page.data.summary.grades[1].count).toBe(2)
    page.clearGuilds()
    expect(names()).toEqual(['玩家5','玩家4'])
    expect(page.data.analyzed).toBe(false)
    expect(api.post).toHaveBeenCalledTimes(1)
  })

  it('matches the web custom cutoff and unresolved tie handling exactly',()=>{
    const {modules}=harness('merge-preview')
    const merge=modules.miniMerge
    for (const raw of ['8.67','0.01','9007.21','1e3','-1','0.00','2.999','']) {
      expect(merge.parseSimulationLine(raw)).toBe(parseSimulationLine(raw))
    }
    const v: Parameters<typeof simulationRate>[0]={rate:0,mergedRate:3,lineBands:{
      first:['9007199254740993',null,null],last:['9007199254740992',null,null],
    }}
    for (const line of ['9007199254740991','9007199254740992','9007199254740993','9007199254740994']) {
      expect(merge.simulationRate(v,'9007199254740991',true,line))
        .toBe(simulationRate(v,'9007199254740991',true,line))
    }
  })

  it('computes exact top 65 and matches the website for rated and unrated players without treating unknowns as cloud',()=>{
    const {modules}=harness('merge-preview')
    const model=modules.miniMerge
    const people=Array.from({length:70},(_,i)=>({...members[0],id:String(i),side:0,power:String(9007199254740992n+BigInt(i))})).sort(modules.plannerModel.byPower)
    const team=model.teamFor(people,65,null)
    expect(team[0].id).toBe('69')
    expect(team[64].id).toBe('5')
    const stats=model.summarize(team,{forecast:true,values:{69:{rate:0,mergedRate:4,strongHeal:0},68:{rate:4,mergedRate:null,strongHeal:110}}},true)
    expect(stats.unknown).toBe(64)
    expect(stats.grades[0].count).toBe(1)
    expect(stats.grades[4].count).toBe(0)
    expect(stats.metrics[2]).toMatchObject({value:'5.50%',count:2})
  })
})

it('uses actual rating dates and carries the post-admission forecast into the trend',()=>{
  const {page,modules}=harness('alliance-planner')
  page._members=members
  page.update({ready:roster.readiness,future:true,date:'2027-01-16'})
  expect(page.data.form.releases.rows.map((r:any)=>r.day)).toEqual(['2027-01-01','2027-01-16','2027-02-01'])
  page.setRelease({...tap({day:'2027-01-16'}),detail:{value:'50'}})
  expect(modules.plannerModel.planBody(page.data).releaseByDate).toEqual({'2027-01-16':50})
  page.autoRelease()
  expect(modules.plannerModel.planBody(page.data)).not.toHaveProperty('releaseByDate')
  const job={...finished,result:{...finished.result,merge:{sitePower:'9000',size:32,month:'2027-01',offset:1},
    postRatings:[{date:'2027-01-01',counts:[1,1,0,0,0],totalPower:'1234',reserveBalance:{a:'200'}}]}}
  const result=modules.plannerModel.planResult(job,members)
  expect(result.gradeTrend.at(-1).date).toBe('2027-01-01')
  expect(result.postRatings[0].left).toBe('200')
  expect(result.lineNote).toContain('本站 32 合区')
})
