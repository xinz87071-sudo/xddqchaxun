const { formatPower } = require('./format')
const tiers = ['至尊','巅峰','精锐','逍遥','云游']
// Same order and fill colors as the website's PlannerResultView.
const gradeColors = ['#ff4d6a','#f0b429','#c084fc','#5cc8ff','#22c55e']
const byPower = (a,b) => {
  const x = BigInt(a.power), y = BigInt(b.power)
  return x === y ? a.id.localeCompare(b.id) : x > y ? -1 : 1
}
const tally = (rows, field='power') => rows.reduce((value,m)=>value+BigInt(m[field] || 0),0n)
function tagged(m,rate=m.rate) {
  return {id:m.id,name:m.name,server:m.serverLabel || '',guild:m.unionName || '',peer:!!m.peer,
    powerText:formatPower(m.power),rate:rate == null ? -1 : rate,grade:tiers[4-rate] && rate!=null ? tiers[4-rate] : '未定'}
}
function distribution(counts) {
  return tiers.map((label,i)=>({label,rate:4-i,count:counts?.[i] ?? 0,color:gradeColors[i]}))
}
function dateChoices(day) {
  const now = day || new Date(Date.now()+8*3600000).toISOString().slice(0,10)
  const [y,m,d] = now.split('-').map(Number)
  const date = (i,n) => new Date(Date.UTC(y,i,n)).toISOString().slice(0,10)
  return {min:date(m-1,d+1),initial:date(m,1),max:date(m+12,0)}
}
function releasePlan(data) {
  const first = dateChoices(data.ready?.asOfDay).initial
  const [year,month] = first.split('-').map(Number)
  const dates = Array.from({length:38}, (_,i)=>new Date(Date.UTC(year,month-1+i,1)).toISOString().slice(0,10))
  if (data.future && data.date && !data.date.endsWith('-01')) dates.push(data.date)
  const rows = dates.sort().slice(0,38).map(day=>({day,merge:day===data.date,value:data.release?.[day] || ''}))
  const filled = rows.filter(r=>r.value!=='')
  const values = {}
  for (const item of filled) values[item.day] = Number(item.value)
  return {rows:rows.slice(0,data.releaseLimit || 3),custom:!!filled.length,
    valid:filled.every(r=>/^\d{1,3}$/.test(r.value) && Number(r.value)<=100),
    values}
}
function planState(data, members) {
  const releases=releasePlan(data)
  const {ready,loading,busy,manual,quota,dirty,named,protectedIds,counts,mode,capacity,hold,future,date} = data
  const own = members.filter(m=>m.own)
  const reserved = ready?.counts?.reservedOwn || 0
  const available = own.filter(m=>m.rate===0 && !protectedIds.includes(m.id)).length
  const potentialRetire = own.filter(m=>!protectedIds.includes(m.id)).length
  const recruits = mode==='counts' ? counts.reduce((s,n)=>s+Number(n),0) : named.length
  const retire = Math.max(0,own.length+reserved+recruits-Number(capacity))
  const retained = own.length + reserved - potentialRetire
  const required = retained + recruits
  const maxRecruit = Math.max(0, Number(capacity) - retained)
  const valid = v => /^\d{1,3}$/.test(String(v)) && Number(v)<=200
  const quotaValid = quota.length===4 && quota.every(valid)
  let reason = ''
  if (busy) reason='规划任务处理中…'
  else if (loading) reason=data.retrying?'首次预检超时，正在重新读取两个位面的成员…':'正在预检名册…'
  else if (!data.target) reason='请先选择妖盟'
  else if (manual && !quotaValid) reason='请填写四档名额，每档 0–200'
  else if (dirty) reason='名额已变更，请重新预检'
  else if (ready?.status!=='ready' || !ready.snapshotVersion || !quotaValid) reason=ready?.issues?.[0]?.message || '请重新预检'
  else if (future && (!ready.merge || (ready.merge.date || ready.merge.month+'-01')!==date)) reason='请重新选择合区日期'
  else if (mode==='named' && !members.some(m=>!m.own)) reason='当前没有可点名的外盟成员'
  else if (mode==='counts' && !counts.every(valid)) reason='各档人数应为 0–200 的整数'
  else if (!recruits || recruits>200) reason=mode==='counts' ? '请输入 1–200 人' : '请点名至少 1 位外盟成员'
  else if (!valid(capacity) || !Number(capacity)) reason='最终容量应为 1–200 人'
  else if (required>Number(capacity)) reason='还差 '+(required-Number(capacity))+' 个位置，当前最多招募 '+maxRecruit+' 人'
  else if (!String(hold).trim() || !Number.isFinite(Number(hold)) || +hold<0 || +hold>100) reason='卡增长比例应在 0–100% 之间'
  else if (!releases.valid) reason='储备释放比例应为 0–100 的整数'
  return {reason,releases,quotaValid,available,potentialRetire,retire,recruits,occupied:own.length+reserved,reserved,
    protectedMembers:members.filter(m=>protectedIds.includes(m.id)).map(m=>tagged(m)),
    selected:members.filter(m=>mode==='named' && named.includes(m.id)).map(m=>tagged(m))}
}
function planBody(data) {
  const named = data.mode==='named'
  const releases=releasePlan(data)
  return {...(releases.custom ? {releaseByDate:releases.values} : {}),snapshotVersion:data.ready.snapshotVersion,mode:data.mode,namedIds:named?data.named:[],
    counts:named?[0,0,0,0,0]:data.counts.map(Number),protectedIds:data.protectedIds,
    capacity:Number(data.capacity),currentQuota:data.manual?data.quota.map(Number):null,holdGrowthPercent:Number(data.hold)}
}
function planResult(job,members) {
  const result = job?.result
  if (!result?.complete || !result.timeline?.length) return null
  const steps = result.timeline
  const final = steps[steps.length-1]
  const roster = [...result.finalRoster].sort(byPower)
  const events = steps.flatMap(s=>s.events)
  const arrivals=events.filter(e=>e.type==='arrival').length
  const retires=events.filter(e=>e.type==='retire').length
  const original=roster.length-arrivals+retires
  const names = new Map([...members,...roster].filter(m=>m.name).map(m=>[m.id,m.name]))
  for (const e of events) if (e.id && e.label) names.set(e.id,e.label)
  const name = id => names.get(id) || '未命名成员'
  const merge = result.merge
  const line = merge?.estimate
  const tracking = job.tracking
  const advice = result.advice
  const reserve = result.assumptions?.unusedGrowthIsAutomaticReserve
  const ranks = (prefixes=[])=>prefixes.map((end,i)=>{
    const from=(prefixes[i-1] || 0)+1
    return tiers[i]+(from>end?'暂无':from===end?'第'+end+'名':'第'+from+'–'+end+'名')
  }).join(' · ')
  const stepLabel = n => {
    if (!n) return '当前'
    if (merge?.offset===n) return '合区重评'
    const extra=merge?.date && !merge.date.endsWith('-01') && n>merge.offset
    return '第 '+(extra?n-1:n)+' 次月初'
  }
  const gradeNote=(counts,total)=>{
    if(!counts) return '暂无评级数据'
    const sum=counts.reduce((a,b)=>a+b,0)
    return sum>total?'评级未定的成员可能计入多个档位。':sum<total?'同战力跨档，'+(total-sum)+' 人评级待定。':''
  }
  // Headcount follows roster moves, even when split ties leave unresolved grades.
  const longHorizon=steps.length>12
  let total=original
  const trend=steps.map(s=>{
    for(const e of s.events) total+=e.type==='arrival'?1:e.type==='retire'?-1:0
    const axis=longHorizon ? s.date.slice(2,7).replace('-','.') : s.date.slice(5).replace('-','/')
    return {date:s.date,label:stepLabel(s.month),axis,
      merge:merge?.offset===s.month,total,grades:s.countsAfter?distribution(s.countsAfter):[],
      note:gradeNote(s.countsAfter,total)}
  })
  const amount=values=>Object.values(values || {}).reduce((s,v)=>s+BigInt(v),0n)
  const postRatings=(result.postRatings || []).map((s,i)=>{
    const paid=amount(s.reserveReleases), left=amount(s.reserveBalance)
    return {date:s.date,label:stepLabel(steps.length+i),axis:s.date.slice(5).replace('-','/'),
      grades:distribution(s.counts),total:roster.length,note:gradeNote(s.counts,roster.length),
      merge:merge?.offset===steps.length+i, power:formatPower(s.totalPower),
      paid:paid?formatPower(String(paid)):'',left:left?formatPower(String(left)):''}
  })
  const before=steps[0].countsBefore
  const changed=before && before.some((n,i)=>n!==steps[0].countsAfter?.[i])
  // When day zero already includes moves, distinguish before and after on that date.
  const points=changed?[{date:steps[0].date,label:'规划前',axis:'规划前',total:original,
    grades:distribution(before),note:gradeNote(before,original)},...trend]:trend
  points.push(...postRatings)
  const limits = (result.advice?.limits || []).map(row=>{
    const previous = steps.find(step=>step.month===row.month-1)?.date || result.asOfDay
    const real = tracking && tracking.day>=previous && tracking.day<row.date ? tracking.powers?.[row.id] : null
    const delta = BigInt(row.cap)-BigInt(real ?? row.startPower)
    return {key:row.month+':'+row.id,name:name(row.id),date:row.date,cap:formatPower(row.cap),
      personal:row.personalPower?formatPower(row.personalPower):'',over:delta<0n,
      progress:(real==null?'期初预计 ':'实测 ')+formatPower(real ?? row.startPower)+' · '+(delta<0n?'已超 ':'可提升 ')+formatPower(String(delta<0n?-delta:delta))}
  })
  return {
    id:job.id, date:result.month===0?'当前即可完成':'预计 '+final.date+' 完成', power:formatPower(String(tally(roster))),
    released:steps.some(s=>Object.keys(s.reserveReleases || {}).length),
    arrivals,retires,original,asOfDay:result.asOfDay || steps[0].date,
    postRatings,postLimited:!!result.postLimited,personalGrowth:!!result.assumptions?.personalGrowth,
    gradeTrend:points.filter(p=>p.grades.length).length>=2 ? points : [],
    holds:result.holderCount, before:steps[0].countsBefore?distribution(steps[0].countsBefore):[],
    after:final.countsAfter?distribution(final.countsAfter):[],
    beforeNote:gradeNote(steps[0].countsBefore,original),afterNote:gradeNote(final.countsAfter,roster.length),
    merge:merge ? (merge.date || merge.month+'-01')+' · '+merge.size+' 合区 · '+merge.local+' ↔ '+merge.peer : '',
    ranks:merge ? ranks(merge.prefixes)+' · 其余云游' : '',
    localRanks:!merge?ranks(advice?.prefixes):'',
    line:line ? formatPower(line.power)+'（'+formatPower(line.lowerPower)+'–'+formatPower(line.upperPower)+'）' : merge?.sitePower ? formatPower(merge.sitePower) : '',
    lineNote:line?'共享区域实采 '+line.observed+' 名至尊，预计保留 '+line.low+'–'+line.high+' 名，取第 '+line.middle+' 名。仅为模拟。':merge?.sitePower?'参考本站 '+merge.size+' 合区预测':merge?'同档至尊线暂缺，按双方实采至尊人数估算。':'',
    oldPlan:reserve===false && result.holderCount>0,
    reference:advice?.referenceCount || 0,personal:advice?.personalCount || 0,
    near:(advice?.near || []).map(n=>name(n.id)+'（'+stepLabel(n.month)+'，第 '+n.low+(n.low===n.high?'':'–'+n.high)+' 名）').join('、'),
    alternatives:(result.alternatives || []).map((a,index)=>({index,label:a.choiceLabel,
      date:a.month===0?'当前即可':a.timeline[a.timeline.length-1]?.date || stepLabel(a.month),holds:a.holderCount})),
    growth:result.assumptions?.holdGrowthPercentPer30Days,days:result.holdPersonDays,
    checks:Object.entries(result.advice?.scenarios || {}).map(([key,status])=>({
      key,title:{faster:'自然增速提高 2 个百分点',personal:'按个人历史增速复算',slip:'卡增长增速提高 1 个百分点'}[key],
      text:{passed:'原方案可行',changed:'需复核',unsupported:'数据不足'}[status],
    })),
    timeline:steps.map((s,index)=>{
      const rows=[]
      if (s.holds.length) rows.push({type:'卡增长',text:s.holds.map(name).join('、'),
        note:(steps[index-1]?.date || result.asOfDay || steps[0].date)+' 至 '+s.date})
      for (const e of s.events) {
        const type = {arrival:'入盟',retire:'退盟',quota:'调名额'}[e.type]
        const continued=reserve && e.type==='arrival' && s.holds.includes(e.id) && steps[index+1]?.holds.includes(e.id)
        const text = e.type==='quota' ? tiers[e.from]+' → '+tiers[e.to]+(e.count>1?' × '+e.count:'') :
          (e.label || name(e.id))+(e.tiers?' · '+e.tiers.map(t=>tiers[t]).join('/')+' 待定':e.tier!=null?' · '+tiers[e.tier]:'')+(continued?'（入盟后继续卡增长）':'')
        const last=rows[rows.length-1]
        if (last?.type===type && type!=='调名额') last.text+='、'+text
        else rows.push({type,text,rate:e.tier==null?-1:4-e.tier})
      }
      for (const [id,power] of Object.entries(s.reserveReleases || {})) rows.push({type:'释放',text:name(id)+' +'+formatPower(power)})
      for (const [id,power] of Object.entries(s.reserveBalance || {})) rows.push({type:'保留',text:name(id)+' '+formatPower(power)})
      return {...trend[index],rows:rows.map((row,i)=>({...row,index:i})),
        quota:distribution(s.quotaAfter).slice(0,4).map((q,i)=>({...q,
          change:s.quotaBefore && s.quotaBefore[i]!==q.count?s.quotaBefore[i]+' → '+q.count:String(q.count)}))}
    }),
    limits, trackDay:tracking?.day || '',coverage:result.advice?.coverage || null,
    roster:roster.map(m=>({id:m.id,name:m.name,power:formatPower(m.power),joined:!!tracking?.inGuild?.includes(m.id)})),
    hypothetical:!!result.hypotheticalTargets,saveFailed:!!job.saveFailed,
  }
}
// Keep the complete candidate pool off setData and render one guild at a time.
function showPicker(page,kind,candidates,selected) {
  const grouped = new Map()
  for (const m of candidates) {
    if (!grouped.has(m.unionId)) grouped.set(m.unionId,{id:m.unionId,name:m.unionName,peer:m.peer,rows:[]})
    grouped.get(m.unionId).rows.push(m)
  }
  const groups = Array.from(grouped.values()).map(g=>({...g,power:tally(g.rows),rows:g.rows.sort(byPower)}))
    .sort((a,b)=>a.power===b.power ? 0 : a.power>b.power ? -1 : 1)
  if (!groups.length) return wx.showToast({title:'没有可选成员',icon:'none'})
  page._picker={kind,groups,selected:new Set(selected),index:0,query:''}
  refresh(page)
}
function refresh(page) {
  const {kind,groups,selected,index,query}=page._picker
  const current=groups[index]
  const keyword=query.trim().toLowerCase()
  const filter=m => [m.name,m.serverLabel,m.unionName].join(' ').toLowerCase().includes(keyword)
  const list=current.rows.filter(filter)
  const options=groups.map((g,i)=>({id:g.id,index:i,name:g.name,peer:!!g.peer,
    count:g.rows.filter(m=>selected.has(m.id)).length,total:g.rows.length,matched:g.rows.some(filter)}))
  page.setData({picker:{title:kind==='protect'?'本盟保护':kind==='team'?'自选阵容':'外盟点名',
    options,index,query,count:selected.size,rows:list.map(m=>({...tagged(m),checked:selected.has(m.id)}))}})
}
const pickerActions={
  pickGuild(e){this._picker.index=Number(e.currentTarget.dataset.index);refresh(this)},
  pickFilter(e){
    const p=this._picker
    p.query=e.detail.value
    const keyword=p.query.trim().toLowerCase()
    const found=p.groups.findIndex(g=>g.rows.some(m=>[m.name,m.serverLabel,m.unionName].join(' ').toLowerCase().includes(keyword)))
    if(found>=0) p.index=found
    refresh(this)
  },
  pickRow(e){
    const set=this._picker.selected
    const id=e.currentTarget.dataset.id
    if(set.has(id)) set.delete(id)
    else if(set.size<200) set.add(id)
    else return wx.showToast({title:'最多选择 200 人',icon:'none'})
    refresh(this)
  },
  pickAll(){
    const p=this._picker, ids=this.data.picker.rows.map(m=>m.id)
    const clear=ids.every(id=>p.selected.has(id))
    for(const id of ids) {
      if(clear) p.selected.delete(id)
      else if(p.selected.size<200) p.selected.add(id)
    }
    refresh(this)
  },
  pickClear(){this._picker.selected.clear();refresh(this)},
  pickClose(){this._picker=null;this.setData({picker:null})},
  pickConfirm(){
    const p=this._picker
    this.pickClose()
    this.acceptSelection(p.kind,[...p.selected])
  },
}
module.exports={tiers,byPower,tally,tagged,distribution,dateChoices,planBody,planState,planResult,showPicker,pickerActions}
