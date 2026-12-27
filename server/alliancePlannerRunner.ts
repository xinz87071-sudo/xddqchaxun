import type { PlannerAdvice, PlannerResult, PlannerTimeline } from '../shared/alliancePlanner.ts'
import { PlannerProcessError,runPlannerJsonProcess } from './plannerJsonProcess.ts'

function invalid(): never { throw new PlannerProcessError('planner_invalid_result') }
function object(value: unknown): Record<string,unknown> {
  if (!value || typeof value!=='object' || Array.isArray(value)) return invalid()
  return value as Record<string,unknown>
}
const whole=(x:unknown,max=Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(x) && Number(x)>=0 && Number(x)<=max
const text=(x:unknown,n=100) => typeof x==='string' && x.length<=n && ![...x].some(c => c.charCodeAt(0) < 32 && ![9,10,13].includes(c.charCodeAt(0)))
const power=(x:unknown) => typeof x==='string' && /^(0|[1-9][0-9]{0,79})$/.test(x)
function numbers(x: unknown, n: number): number[] {
  if (!Array.isArray(x) || x.length !== n || !x.every(value => whole(value,200))) return invalid()
  return [...x]
}
const verificationKeys=['allTargetsPresent','powersNeverDecrease','monthlyTransitionsChecked','admissionsAndSlotsChecked','memberChoicesChecked']

export function parsePlannerResult(raw:unknown,input:unknown):PlannerResult {
  const envelope=object(raw), r=object(envelope.value), source=object(input), snapshot=object(source.snapshot), bundle=object(source.bundle), request=object(source.request)
  const members=snapshot.members
  if (!Array.isArray(members)) return invalid()
  const ids=new Set(members.map(m=>String(object(m).id)))
  const counts=request.counts as number[]
  for (let tier=0;tier<5;tier++) for (let n=0;n<(counts?.[tier]??0);n++) ids.add(`@plan_target_${tier}_${n}`)
  const validId=(x:unknown):x is string => typeof x==='string' && ids.has(x)
  const idList=(x:unknown) => Array.isArray(x) && x.length<=400 && new Set(x).size===x.length && x.every(validId)
  const checked=(x:unknown) => { const v=object(x); if (!verificationKeys.every(k=>v[k]===true)) return invalid(); return Object.fromEntries(verificationKeys.map(k=>[k,true])) }
  const timeline=(raw:unknown):PlannerTimeline[] => {
    if (!Array.isArray(raw) || raw.length>37) return invalid()
    return raw.map(value=>{
      const at=object(value), powers=object(at.powers)
      if (!whole(at.month,36) || !text(at.date,10) || !/^\d{4}-\d{2}-\d{2}$/.test(String(at.date))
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
        return {type:e.type as 'arrival'|'retire',id:e.id,label:String(e.label),...(e.type==='arrival'?{tier:Number(e.tier)}:{})}
      })
      return {month:Number(at.month),date:String(at.date),holds:[...at.holds as string[]],powers:powers as Record<string,string>,events,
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
      || assumptions.unusedGrowthIsAutomaticReserve!==false || optimality.globalOptimalityProven!==false || typeof optimality.bestFound!=='boolean') return invalid()
  const steps = timeline(r.timeline)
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
          || l.startPower !== steps[step.month - 1]?.powers[l.id]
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
  return { status:r.status as PlannerResult['status'],complete:Boolean(r.complete),month:r.month as number|null,
    target:{regionId:Number(target.regionId),unionId:String(target.unionId)},targetMode:r.targetMode as PlannerResult['targetMode'],hypotheticalTargets:Boolean(r.hypotheticalTargets),quotaSource:r.quotaSource as PlannerResult['quotaSource'],
    timeline:steps,finalRoster,verification:r.complete?checked(r.verification):null, ...(advice ? {advice} : {}),
    holderCount:Number(r.holderCount),holdPersonDays:Number(r.holdPersonDays),runtimeMs:Number(r.runtimeMs),checked:Number(r.checked),
    alternatives:r.alternatives.map(value=>{const a=object(value);if(!whole(a.month,36)||!whole(a.holderCount)||!text(a.choiceLabel,100))return invalid()
      return {month:Number(a.month),holderCount:Number(a.holderCount),choiceLabel:String(a.choiceLabel),verification:checked(a.verification),timeline:timeline(a.timeline)}}),
    optimality:{bestFound:optimality.bestFound,globalOptimalityProven:false},snapshotVersion:String(r.snapshotVersion),asOfDay:String(r.asOfDay),
    modelVersion:String(r.modelVersion),ruleVersion:String(r.ruleVersion),
    assumptions:{holdGrowthPercentPer30Days:Number(assumptions.holdGrowthPercentPer30Days),controlledGrowthIsUserScenario:true,unusedGrowthIsAutomaticReserve:false},
    reason:r.reason as string|null }
}

export function createPlannerRunner(config:{python:string;scriptPath:string;cwd:string}) {
  return {async run(input:unknown,signal:AbortSignal):Promise<PlannerResult> {
    const raw=await runPlannerJsonProcess(config.python,['-B',config.scriptPath],input,
      {cwd:config.cwd,signal,timeoutMs:30000,maxInputBytes:4194304,maxOutputBytes:2097152,maxLineBytes:2097152})
    return parsePlannerResult(raw,input)
  }}
}
