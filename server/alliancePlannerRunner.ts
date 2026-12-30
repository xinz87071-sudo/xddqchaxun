import type { PlannerAdvice, PlannerResult, PlannerTimeline } from '../shared/alliancePlanner.ts'
import { PlannerProcessError,runPlannerJsonProcess } from './plannerJsonProcess.ts'
import { parseSupremeEstimate } from './alliancePlannerDataRunner.ts'
import { mergedRankLimits, mergeSettlementOffset } from '../shared/alliancePlanner.ts'

function invalid(): never { throw new PlannerProcessError('planner_invalid_result') }
function object(value: unknown): Record<string,unknown> {
  if (!value || typeof value!=='object' || Array.isArray(value)) return invalid()
  return value as Record<string,unknown>
}
const whole=(x:unknown,max=Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(x) && Number(x)>=0 && Number(x)<=max
const text=(x:unknown,n=100) => typeof x==='string' && x.length<=n && ![...x].some(c => c.charCodeAt(0) < 32 && ![9,10,13].includes(c.charCodeAt(0)))
const power=(x:unknown):x is string => typeof x==='string' && /^(0|[1-9][0-9]{0,79})$/.test(x)
function numbers(x: unknown, n: number): number[] {
  if (!Array.isArray(x) || x.length !== n || !x.every(value => whole(value,200))) return invalid()
  return [...x]
}
const verificationKeys=['allTargetsPresent','powersNeverDecrease','monthlyTransitionsChecked','admissionsAndSlotsChecked','memberChoicesChecked']

export function parsePlannerResult(raw:unknown,input:unknown):PlannerResult {
  const envelope=object(raw), r=object(envelope.value), source=object(input), snapshot=object(source.snapshot), bundle=object(source.bundle), request=object(source.request)
  const members=snapshot.members
  if (!Array.isArray(members)) return invalid()
  const simulation = snapshot.merge ? object(snapshot.merge) : null
  const peers = new Set(members.filter(m=>object(m).peer === true).map(m=>String(object(m).id)))
  if (simulation && (!peers.size || request.mode !== 'named' || !text(simulation.month,7)
    || !text(simulation.local,240) || !text(simulation.peer,240) || ![8,16,32,64].includes(Number(simulation.size))
    || (simulation.date !== undefined && !text(simulation.date,10))
    || !simulation.offset || simulation.offset !== mergeSettlementOffset(String(snapshot.asOfDay),String(simulation.month),simulation.date as string | undefined))) return invalid()
  const extraSettlement = simulation?.date && !String(simulation.date).endsWith('-01') ? Number(simulation.offset) : 0
  const ids=new Set(members.map(m=>String(object(m).id)))
  const counts=request.counts as number[]
  for (let tier=0;tier<5;tier++) for (let n=0;n<(counts?.[tier]??0);n++) ids.add(`@plan_target_${tier}_${n}`)
  const validId=(x:unknown):x is string => typeof x==='string' && ids.has(x)
  const idList=(x:unknown):x is string[] => Array.isArray(x) && x.length<=400 && new Set(x).size===x.length && x.every(validId)
  const checked=(x:unknown) => { const v=object(x); if (!verificationKeys.every(k=>v[k]===true)) return invalid(); return Object.fromEntries(verificationKeys.map(k=>[k,true])) }
  const releaseByDate = object(request.releaseByDate ?? {})
  const customRelease = Object.keys(releaseByDate).length > 0
  function expectedDate(index:number) {
    const [year,month] = String(snapshot.asOfDay).split('-').map(Number)
    const calendarOffset = index - Number(extraSettlement > 0 && index > extraSettlement)
    return !index ? snapshot.asOfDay : index === extraSettlement ? simulation!.date
      : new Date(Date.UTC(year, month - 1 + calendarOffset, 1)).toISOString().slice(0,10)
  }
  const balanceMap = (raw:unknown, team:Set<string>) => {
    const result = object(raw ?? {})
    if (Object.entries(result).some(([mid, n]) => !team.has(mid) || !power(n) || n === '0')) return invalid()
    return result as Record<string,string>
  }
  const timeline=(raw:unknown):PlannerTimeline[] => {
    if (!Array.isArray(raw) || raw.length>37) return invalid()
    const team = new Set(members.filter(m => object(m).own === true).map(m => String(object(m).id)))
    const unreleased = new Set<string>()
    let previousBalance: Record<string,string> = {}
    return raw.map((value,index)=>{
      const at=object(value), powers=object(at.powers)
      if (at.date !== expectedDate(index)) return invalid()
      if (at.month !== index || !text(at.date,10) || !/^\d{4}-\d{2}-\d{2}$/.test(String(at.date))
          || !idList(at.holds) || Object.keys(powers).length>400
          || !Object.entries(powers).every(([id,p])=>validId(id)&&power(p)) || !Array.isArray(at.events) || at.events.length>2000) return invalid()
      const events:PlannerTimeline['events']=at.events.map(value=>{
        const e=object(value)
        if (!['arrival','retire','quota'].includes(String(e.type))) return invalid()
        if (e.type==='quota') {
          if (!whole(e.from,3)||!whole(e.to,3)||e.from===e.to||e.count!==1) return invalid()
          return {type:'quota',from:Number(e.from),to:Number(e.to),count:1}
        }
        if (!validId(e.id)||!text(e.label)|| (e.type==='arrival'&&!whole(e.tier,4))) return invalid()
        const tiers = e.tiers
        if (tiers !== undefined && (!Array.isArray(tiers) || !tiers.length || tiers[0] !== e.tier
          || tiers.some((t,i)=>!whole(t,4) || (i && t <= tiers[i-1])))) return invalid()
        return {type:e.type as 'arrival'|'retire',id:e.id,label:String(e.label),...(e.type==='arrival'?{tier:Number(e.tier)}:{}),
          ...(tiers && tiers.length>1 ? {tiers:[...tiers]} : {})}
      })
      for (const mid of at.holds) unreleased.add(mid)
      for (const e of events) {
        if (simulation && e.type==='arrival' && peers.has(e.id!) && index < Number(simulation.offset)) return invalid()
        if (e.type==='arrival') team.add(e.id!)
        if (e.type==='retire') team.delete(e.id!)
      }
      const paid = balanceMap(at.reserveReleases,team)
      const balance = balanceMap(at.reserveBalance,team)
      const percent = releaseByDate[String(at.date)]
      const next = index+1 < raw.length ? object(raw[index+1]) : undefined
      const followingHolds = next ? next.holds : []
      if (!idList(followingHolds)) return invalid()
      const nextHolds = new Set(followingHolds)
      for (const [id,amount] of Object.entries(paid)) {
        if (!at.month || !validId(id) || !team.has(id) || !unreleased.has(id) || (nextHolds.has(id) && percent == null)
          || !power(powers[id]) || !power(amount) || amount==='0') return invalid()
        if (next) {
          const following = object(next.powers)[id]
          if (!power(following) || BigInt(following) < BigInt(powers[id]) + BigInt(amount)) return invalid()
        }
      }
      for (const id of new Set([...Object.keys(paid), ...Object.keys(balance), ...Object.keys(previousBalance)])) {
        const payout = BigInt(paid[id] ?? '0'), left = BigInt(balance[id] ?? '0')
        const fraction = percent ?? (customRelease || nextHolds.has(id) ? 0 : 100)
        const opening = BigInt(previousBalance[id] ?? '0')
        if (!team.has(id)) continue
        if (!unreleased.has(id) || !whole(fraction,100)
            || (at.holds.includes(id) ? payout + left < opening : opening > 0n && payout + left !== opening)
            || payout !== (payout + left) * BigInt(Number(fraction)) / 100n) return invalid()
      }
      previousBalance = balance
      for (const id of unreleased) if (team.has(id) && !balance[id]) unreleased.delete(id)
      return {month:Number(at.month),date:String(at.date),holds:[...at.holds],powers:powers as Record<string,string>,events,
        ...(Object.keys(paid).length ? {reserveReleases:paid as Record<string,string>} : {}),
        ...(Object.keys(balance).length ? {reserveBalance:balance} : {}),
        quotaBefore:numbers(at.quotaBefore,4),quotaAfter:numbers(at.quotaAfter,4),
        countsBefore:at.countsBefore === null ? null : numbers(at.countsBefore,5),countsAfter:at.countsAfter === null ? null : numbers(at.countsAfter,5)}
    })
  }
  if (envelope.type!=='result' || !['succeeded','limited','incomplete'].includes(String(r.status))
      || r.complete!==(r.status==='succeeded') || (r.complete?!whole(r.month,36):r.month!==null)
      || r.snapshotVersion!==snapshot.snapshotVersion || r.asOfDay!==snapshot.asOfDay || r.modelVersion!==bundle.version
      || r.ruleVersion!==object(bundle.rules).version || ![r.holderCount,r.holdPersonDays,r.runtimeMs,r.checked].every(x=>whole(x))
      || !Array.isArray(r.finalRoster) || r.finalRoster.length>200 || !Array.isArray(r.alternatives) || r.alternatives.length>10
      || (r.reason!==null && !text(r.reason,500))) return invalid()
  const finalRoster=r.finalRoster.map(value=>{
    const m=object(value)
    if (!validId(m.id)||!text(m.name)||!power(m.power)) return invalid()
    return {id:m.id,name:String(m.name),power:String(m.power)}
  })
  if (new Set(finalRoster.map(m=>m.id)).size!==finalRoster.length) return invalid()
  const assumptions=object(r.assumptions), optimality=object(r.optimality)
  const target=object(r.target), expectedTarget=object(snapshot.target)
  if (target.regionId !== expectedTarget.regionId || target.unionId !== expectedTarget.unionId || r.targetMode !== request.mode
      || r.hypotheticalTargets !== (request.mode === 'counts') || r.quotaSource !== (snapshot.quotaSource ?? 'site')) return invalid()
  if (assumptions.holdGrowthPercentPer30Days!==request.holdGrowthPercent || assumptions.controlledGrowthIsUserScenario!==true
      || assumptions.unusedGrowthIsAutomaticReserve!==true || assumptions.reserveRecoveryPercent!==90
      || optimality.globalOptimalityProven!==false || typeof optimality.bestFound!=='boolean') return invalid()
  const steps = timeline(r.timeline)
  let merge: PlannerResult['merge']
  if (simulation && r.complete) {
    const report = object(r.merge)
    const baseline = object(bundle.rating).prefixes
    if (['month','date','offset','size','local','peer'].some(k=>report[k]!==simulation[k])
      || !Array.isArray(baseline) || baseline.length!==4
      || !Array.isArray(report.prefixes) || report.prefixes.length!==4
      || !whole(report.prefixes[0],members.length)
      || (simulation.size!==64 && !simulation.siteLine && report.prefixes[0]!==baseline[0])) return invalid()
    const limits = mergedRankLimits(report.prefixes[0],members.length)
    if (!report.prefixes.every((n,i)=>n===limits[i])) return invalid()
    merge = {month:String(simulation.month),offset:Number(simulation.offset),size:Number(simulation.size),
      ...(simulation.date ? {date:String(simulation.date)} : {}),
      local:String(simulation.local),peer:String(simulation.peer),prefixes:[...report.prefixes]}
    if (simulation.siteLine && merge.size !== 64) {
      const line = object(simulation.siteLine)
      if (line.size !== merge.size || !power(report.sitePower) || report.sitePower === '0') return invalid()
      const next = line.next ? object(line.next) : undefined
      if (next && next.date === (merge.date ?? merge.month+'-01') && next.power !== report.sitePower) return invalid()
      merge.sitePower = report.sitePower
    }
    if (merge.size===64) {
      merge.estimate = parseSupremeEstimate(report.estimate)
      if (merge.estimate.observed!==object(snapshot.estimate).observed) return invalid()
    }
  } else if (r.merge !== undefined) return invalid()
  if (r.complete) {
    const last = steps.at(-1)
    if (!last || last.month !== r.month || finalRoster.some(m => !power(last.powers[m.id]) ||
        BigInt(last.powers[m.id]) + BigInt(last.reserveReleases?.[m.id] ?? '0') !== BigInt(m.power))) return invalid()
  }
  let advice: PlannerAdvice | undefined
  if (r.complete && r.advice != null) {
    const a = object(r.advice)
    if (a.referenceCount !== members.length || a.personalCount !== members.filter(m => object(m).growthBps != null).length
        || !whole(a.nearCount, ids.size) || !Array.isArray(a.near) || a.near.length !== a.nearCount
        || !Array.isArray(a.prefixes) || a.prefixes.length !== 4
        || JSON.stringify(a.prefixes) !== JSON.stringify(object(bundle.rating).prefixes)
        || !a.prefixes.every((n,i,all) => whole(n) && (!i || n >= all[i-1]))
        || !Array.isArray(a.limits) || a.limits.length !== steps.reduce((sum,s) => sum + s.holds.length, 0)) return invalid()
    const scenarios: PlannerAdvice['scenarios'] = {}
    for (const [key, value] of Object.entries(object(a.scenarios))) {
      if ((key !== 'personal' && key !== 'faster' && key !== 'slip')
          || (value !== 'passed' && value !== 'changed' && value !== 'unsupported')) return invalid()
      scenarios[key] = value
    }
    const seen = new Set<string>()
    const near = a.near.map(raw => {
      const n = object(raw), step = steps.find(s => s.month === n.month)
      if (!step?.month || !validId(n.id) || !step.powers[n.id] || seen.has(n.id)
          || !whole(n.high, ids.size) || !whole(n.low, Number(n.high)) || !n.low) return invalid()
      seen.add(n.id)
      return { id:n.id, month:step.month, low:Number(n.low), high:Number(n.high) }
    })
    seen.clear()
    const limits = a.limits.map(raw => {
      const l = object(raw), step = steps.find(s => s.month === l.month)
      const key = l.month + ':' + l.id
      if (!step?.month || !validId(l.id) || !step.holds.includes(l.id) || l.date !== step.date || seen.has(key)
          || !power(l.startPower) || !power(steps[step.month - 1]?.powers[l.id])
          || BigInt(l.startPower) !== BigInt(steps[step.month-1].powers[l.id]) + BigInt(steps[step.month-1].reserveReleases?.[l.id] ?? '0')
          || (l.personalPower !== undefined && (!power(l.personalPower) || !power(l.startPower) || BigInt(String(l.personalPower)) < BigInt(String(l.startPower))))
          || !power(l.cap) || !power(l.startPower) || l.plannedPower !== step.powers[l.id] || !power(l.plannedPower)
          || BigInt(String(l.plannedPower)) < BigInt(String(l.startPower)) || BigInt(String(l.cap)) < BigInt(String(l.plannedPower))) return invalid()
      seen.add(key)
      return { id:l.id, month:step.month, date:step.date, startPower:String(l.startPower), plannedPower:String(l.plannedPower), cap:String(l.cap),
        ...(l.personalPower === undefined ? {} : { personalPower:String(l.personalPower) }) }
    })
    advice = { referenceCount:members.length, personalCount:Number(a.personalCount), nearCount:near.length, near,
      prefixes:[...a.prefixes], populationConfirmed:snapshot.populationEvidence === 'game-total-confirmed', scenarios, limits }
  }
  const post: Pick<PlannerResult,'postRatings'|'postLimited'> = {}
  if (r.postRatings !== undefined) {
    if (!r.complete || !Array.isArray(r.postRatings) || r.postRatings.length > 2 ||
        (r.postRatings.length < 2) !== (r.postLimited === true)) return invalid()
    const team = new Set(finalRoster.map(m=>m.id))
    let prior = steps.at(-1)?.reserveBalance ?? {}
    let total = finalRoster.reduce((sum,m)=>sum+BigInt(m.power),0n)
    post.postRatings = r.postRatings.map((row,i) => {
      const at = object(row)
      const counts = numbers(at.counts,5)
      if (at.date !== expectedDate(steps.length + i) || !power(at.totalPower)
          || counts.reduce((a,b)=>a+b,0)>team.size) return invalid()
      const paid = balanceMap(at.reserveReleases,team), balance = balanceMap(at.reserveBalance,team)
      const fraction = releaseByDate[String(at.date)] ?? (customRelease ? 0 : 100)
      if (!whole(fraction,100)) return invalid()
      for (const id of team) {
        const opening = BigInt(prior[id] ?? '0'), payout = BigInt(paid[id] ?? '0')
        if (payout !== opening * BigInt(Number(fraction)) / 100n ||
            payout + BigInt(balance[id] ?? '0') !== opening) return invalid()
        total += payout
      }
      if (BigInt(at.totalPower) < total) return invalid()
      total = BigInt(at.totalPower)
      prior = balance
      return {date:String(at.date),counts,totalPower:at.totalPower,reserveReleases:paid,reserveBalance:balance}
    })
    if (r.postLimited) post.postLimited = true
  }
  return { ...post, status:r.status as PlannerResult['status'],complete:Boolean(r.complete),month:r.month as number|null,
    ...(merge ? {merge} : {}),
    target:{regionId:Number(target.regionId),unionId:String(target.unionId),...(simulation ? {mergeMonth:String(simulation.month)} : {}),
      ...(simulation?.date ? {mergeDate:String(simulation.date)} : {})},targetMode:r.targetMode as PlannerResult['targetMode'],hypotheticalTargets:Boolean(r.hypotheticalTargets),quotaSource:r.quotaSource as PlannerResult['quotaSource'],
    timeline:steps,finalRoster,verification:r.complete?checked(r.verification):null, ...(advice ? {advice} : {}),
    holderCount:Number(r.holderCount),holdPersonDays:Number(r.holdPersonDays),runtimeMs:Number(r.runtimeMs),checked:Number(r.checked),
    alternatives:r.alternatives.map(value=>{const a=object(value);if(!whole(a.month,36)||!whole(a.holderCount)||!text(a.choiceLabel,100))return invalid()
      return {month:Number(a.month),holderCount:Number(a.holderCount),choiceLabel:String(a.choiceLabel),verification:checked(a.verification),timeline:timeline(a.timeline)}}),
    optimality:{bestFound:optimality.bestFound,globalOptimalityProven:false},snapshotVersion:String(r.snapshotVersion),asOfDay:String(r.asOfDay),
    modelVersion:String(r.modelVersion),ruleVersion:String(r.ruleVersion),
    assumptions:{personalGrowth:assumptions.personalGrowth===true,holdGrowthPercentPer30Days:Number(assumptions.holdGrowthPercentPer30Days),controlledGrowthIsUserScenario:true,
      unusedGrowthIsAutomaticReserve:true,reserveRecoveryPercent:90},
    reason:r.reason as string|null }
}

export function createPlannerRunner(config:{python:string;scriptPath:string;cwd:string}) {
  return {async run(input:unknown,signal:AbortSignal):Promise<PlannerResult> {
    const raw=await runPlannerJsonProcess(config.python,['-B',config.scriptPath],input,
      {cwd:config.cwd,signal,timeoutMs:30000,maxInputBytes:4194304,maxOutputBytes:2097152,maxLineBytes:2097152})
    return parsePlannerResult(raw,input)
  }}
}
