import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { PlannerDayCheck, PlannerResult, PlannerTimeline } from '../../shared/alliancePlanner'
import { comparePower, formatPower, rateLabel, rateTone } from '../utils/format'
import './PlannerResultView.css'

// The solver indexes tiers from 至尊 (0) to 云游 (4), opposite to member.rate.
const tiers = [4, 3, 2, 1, 0].map(rate => {
  const tone = rateTone(rate)
  return {
    label: rateLabel(rate),
    fill: `var(--rating-fill-${tone})`,
    color: rate === 0 ? 'var(--success)' : `var(--rating-${tone})`,
  }
})

function GradeDistribution({ title, counts, total }: { title: string; counts: number[] | null; total: number }) {
  // Older saved results may contain overlapping counts; new ones omit unresolved ties.
  const sum = counts?.reduce((a, b) => a + b, 0) ?? 0
  return <section className="ap-distribution">
    <div className="ap-grade-title"><h3>{title}</h3><span>共 {total} 人</span></div>
    {counts ? <>
      {sum === total && total > 0 && <div className="ap-grade-bar" aria-hidden="true">
        {counts.map((count, i) => count > 0 && <span key={i} style={{ flexGrow: count, backgroundColor: tiers[i].fill }} />)}
      </div>}
      <ul className="ap-grade-legend">
        {counts.map((count, i) => <li key={i}>
          <i style={{ backgroundColor: tiers[i].fill }} aria-hidden="true" />{tiers[i].label}<b>{count}</b>
        </li>)}
      </ul>
      {sum !== total && <p className="ap-note">{sum > total ? '评级未定的成员可能计入多个档位。' : `同战力跨档，${total-sum} 人评级待定。`}</p>}
    </> : <p className="ap-note">暂无评级数据</p>}
  </section>
}

// Only group adjacent operations. A quota move between two arrivals must stay between them.
function groupEvents(events: PlannerTimeline['events']) {
  const groups: PlannerTimeline['events'][] = []
  for (const event of events) {
    const last = groups.at(-1)
    if (last && last[0].type === event.type) last.push(event)
    else groups.push([event])
  }
  return groups
}

function ratingStepLabel(period: number, merge: PlannerResult['merge']) {
  if (period === 0) return '当前'
  if (period === merge?.offset) return '合区重评'
  const extra = merge?.date && !merge.date.endsWith('-01') && period > merge.offset
  return `第 ${period - Number(Boolean(extra))} 次月初`
}

function PlanStep({ step, previous, names, showDetails, intermediateTotal, nextHolds, merge }: {
  step: PlannerTimeline
  merge?: PlannerResult['merge']
  previous: string
  names: Map<string, string>
  showDetails: boolean
  intermediateTotal?: number
  nextHolds?: string[]
}) {
  const releases = Object.entries(step.reserveReleases ?? {})
  const balance = Object.entries(step.reserveBalance ?? {})
  return <li className="ap-step">
    <div className="ap-step-date">{ratingStepLabel(step.month, merge)}<time>{step.date}</time></div>
    <div className="ap-step-body">
      {!step.holds.length && !step.events.length && !releases.length && !balance.length && <span className="ap-note">本期无需调整</span>}
      {step.holds.length > 0 && <div className="ap-event ap-event-hold">
        <strong>卡增长</strong>
        <div><span>{step.holds.map(id => names.get(id) || '未命名成员').join('、')}</span>
          <small>{previous} 至 {step.date}</small></div>
      </div>}
      {groupEvents(step.events).map((group, index) => {
        const type = group[0].type
        return <div key={index} className={`ap-event ap-event-${type}`}>
          <strong>{{ arrival: '入盟', retire: '退盟', quota: '调档' }[type]}</strong>
          <div className="ap-event-members">{group.map((event, i) => {
            if (event.type === 'quota') return <span key={i}>
              <span style={{ color: tiers[event.from!].color }}>{tiers[event.from!].label}</span>
              <span>→</span>
              <span style={{ color: tiers[event.to!].color }}>{tiers[event.to!].label}</span>
            </span>
            return <span key={i}>{event.label || names.get(event.id!) || '未命名成员'}
              {event.tier != null && <span className="ap-tier" style={{ color: tiers[event.tier].color }}>{event.tiers ? event.tiers.map(t=>tiers[t].label).join('/')+' 待定' : tiers[event.tier].label}</span>}
              {event.type === 'arrival' && nextHolds?.includes(event.id!) && step.holds.includes(event.id!) &&
                <small>入盟后继续卡增长</small>}
            </span>
          })}</div>
        </div>
      })}
      {releases.length > 0 && <div className="ap-event ap-event-release">
        <strong>释放储备</strong>
        <div className="ap-event-members">{releases.map(([id, amount]) =>
          <span key={id}>{names.get(id) || '未命名成员'} <span>+{formatPower(amount)}</span></span>)}</div>
      </div>}
      {balance.length > 0 && <div className="ap-event">
        <strong>保留储备</strong><div className="ap-event-members">{balance.map(([id, amount]) =>
          <span key={id}>{names.get(id) || '未命名成员'} {formatPower(amount)}</span>)}</div>
      </div>}
      {showDetails && <>
        <div className="ap-step-quota"><span>名额</span>
          {step.quotaAfter.map((value, i) => <span key={i}>
            <span style={{ color: tiers[i].color }}>{tiers[i].label}</span>
            <span>{value !== step.quotaBefore[i] && `${step.quotaBefore[i]} → `}<b>{value}</b></span>
          </span>)}
        </div>
        {intermediateTotal != null && <GradeDistribution title="本期结束后" counts={step.countsAfter} total={intermediateTotal} />}
      </>}
    </div>
  </li>
}

function Advice({ result, names, tracking, expanded }: {
  result: PlannerResult; names: Map<string,string>; tracking?: PlannerDayCheck; expanded: boolean
}) {
  const a = result.advice
  if (!a) return null
  const scenarios = { faster: '自然月增速提高 2 个百分点', personal: '按个人历史增速复算', slip: '卡增长月增速超出 1 个百分点' }
  const checks = a.limits.filter(l => tracking && l.date > tracking.day &&
    (result.timeline.find(s => s.month === l.month - 1)?.date ?? result.asOfDay) <= tracking.day)
  return <>
    {a.limits.length > 0 && <details className="ap-result-fold">
      <summary>卡增长建议上限<span>{result.holderCount} 人</span><ChevronDown size={16} /></summary>
      <p className="ap-note">沿用本方案的入退盟顺序，按同一批成员共同复算。不是游戏硬上限。</p>
      {a.limits.map(l => {
        const observed = checks.includes(l) ? tracking?.powers[l.id] : undefined
        const left = BigInt(l.cap) - BigInt(observed ?? l.startPower)
        return <div className="ap-cap-line" key={l.month+':'+l.id}>
          <span>{names.get(l.id) || '未命名成员'} · {l.date} 前
            {l.personalPower && <small> · 不卡预计 {formatPower(l.personalPower)}</small>}</span>
          <span>上限 {formatPower(l.cap)}</span>
          <span className={left < 0n ? 'ap-alert' : ''}>{observed ? '实测' : '期初预计'} {formatPower(observed ?? l.startPower)} · {left < 0n ? '超出' : '可提升'} {formatPower(String(left < 0n ? -left : left))}</span>
        </div>
      })}
    </details>}
    {expanded && <div className="ap-note">
      <div>跨服参考 {a.referenceCount} 人{a.coverage && ` · 已核对 ${a.coverage.completeGuilds}/${a.coverage.expectedGuilds ?? '未知'} 个在采妖盟`}
        {Boolean(a.coverage?.excludedGuilds) && ` · 未纳入停用妖盟 ${a.coverage!.excludedGuilds} 个`}
        {!a.populationConfirmed && ' · 仅覆盖本站已知目录，未确认全服覆盖'}</div>
      {!result.merge && <div>按当月实采人数估算下月排名：{a.prefixes.map((v,i) => {
        const from = (a.prefixes[i-1] ?? 0) + 1
        return tiers[i].label + (v < from ? '暂无' : from === v ? `第 ${v} 名` : `第 ${from}–${v} 名`)
      }).join(' · ')}</div>}
      {a.near.length > 0 && <div>首次接近分界：{a.near.map(n =>
        `${names.get(n.id) || '未命名成员'}（${ratingStepLabel(n.month,result.merge)}，第 ${n.low === n.high ? n.low : n.low + '–' + n.high} 名）`).join('、')}</div>}
      {result.month !== 0 && <div>{a.personalCount ? `个人增速样本 ${a.personalCount} 人，${result.assumptions.personalGrowth ? '主模型' : '仅在复算时'}使用历史增速和分段模型各一半；样本不足的沿用分段模型。` : '个人历史样本不足，未进行个人增速复算。'}</div>}
      {Object.entries(a.scenarios).map(([key, status]) => <div key={key}>{scenarios[key as keyof typeof scenarios]}：{status === 'passed' ? '可按原方案执行' : status === 'changed' ? '需复核' : '数据不足'}</div>)}
    </div>}
  </>
}

export function PlannerResultView({ result, names, tracking }: { result: PlannerResult; names: Map<string, string>; tracking?: PlannerDayCheck }) {
  const [showDetails, setShowDetails] = useState(false)
  if (!result.complete) return <p className="ap-note">{result.reason || '请调整目标人数或卡增长比例后再试。'}</p>
  const { timeline, finalRoster } = result
  const merge = result.merge
  const estimate = merge?.estimate
  const coverage = result.advice?.coverage
  const finalStep = timeline.at(-1)
  const events = timeline.flatMap(step => step.events)
  const arrivals = events.filter(e => e.type === 'arrival').length
  const retires = events.filter(e => e.type === 'retire').length
  // Headcounts come from the verified roster and membership changes, never the sum of possible tiers.
  const originalTotal = finalRoster.length - arrivals + retires
  const labels = new Map(names)
  for (const member of finalRoster) if (member.name) labels.set(member.id, member.name)
  for (const e of events) if (e.id && e.label) labels.set(e.id, e.label)
  const sorted = [...finalRoster].sort((a, b) => comparePower(b.power, a.power))
  // Sum the verified final members once, before abbreviating any power values.
  const totalPower = finalRoster.reduce((sum, m) => sum + BigInt(m.power), 0n)
  let total = originalTotal
  const headcounts = timeline.map(step => {
    for (const e of step.events) total += e.type === 'arrival' ? 1 : e.type === 'retire' ? -1 : 0
    return total
  })
  return <>
    {merge && <div className="ap-merge">
      <strong>{merge.date ?? merge.month+'-01'} · {merge.size} 合区模拟</strong>
      <span>{merge.local} ↔ {merge.peer}</span>
      {merge.sitePower && <small>预计至尊线 <strong className="ap-supreme">{formatPower(merge.sitePower)}</strong> · 参考本站 {merge.size} 合区预测</small>}
      {!estimate && !merge.sitePower && <small>同档至尊线暂缺，按双方实采至尊人数估算。</small>}
      {estimate && <small><strong className="ap-supreme">预计至尊线 {formatPower(estimate.power)}</strong>
        {' · '}参考区间 {formatPower(estimate.lowerPower)}–{formatPower(estimate.upperPower)}
        {' · '}共享区域 {estimate.observed} 名至尊按 {estimate.low}–{estimate.high} 名估算，取第 {estimate.middle} 名。首次 64 合区假设，非游戏规则。</small>}
      <small>合区当日重评：{merge.prefixes.map((end,i)=>{
        const start=(merge.prefixes[i-1] ?? 0)+1
        return tiers[i].label + (end<start ? '暂无' : start===end ? '第'+end+'名' : '第'+start+'–'+end+'名')
      }).join(' · ')} · 其余云游</small>
    </div>}
    {!!coverage?.missingMembers && <p className="ap-note">按已核实成员估算，参考名单缺 {coverage.missingMembers} 人。{!!coverage.reservedOwn && `本盟预留 ${coverage.reservedOwn} 个位置，不计入下方名单和战力。`}</p>}
    <div className="ap-metrics">
      <strong>{result.month === 0 ? '当前即可完成' : `预计 ${finalStep?.date ?? `第 ${result.month} 次月初`} 完成`}</strong>
      <span className="ap-total-power">预计合盟后总战力 <b>{formatPower(totalPower.toString())}</b>
        {timeline.some(step => Object.keys(step.reserveReleases ?? {}).length > 0) && '（含释放）'}</span>
      <span>入盟 <b>{arrivals}</b> 人</span>
      <span>退盟 <b>{retires}</b> 人</span>
      <span>卡增长 <b>{result.holderCount}</b> 人</span>
    </div>
    {!result.assumptions.unusedGrowthIsAutomaticReserve && result.holderCount > 0 &&
      <p className="ap-note">旧方案未计入储备，重新规划后可按 90% 估算。</p>}
    {finalStep && <div className="ap-grade-compare">
      <GradeDistribution title="合盟前评级" counts={timeline[0].countsBefore} total={originalTotal} />
      <GradeDistribution title="预计合盟后评级" counts={finalStep.countsAfter} total={finalRoster.length} />
    </div>}
    {timeline.length > 0 && <div className="ap-plan-steps">
      <div className="ap-plan-heading">
        <h3>执行安排</h3>
        <button type="button" className="ap-text-action" aria-expanded={showDetails} onClick={() => setShowDetails(!showDetails)}>
          {showDetails ? '收起明细' : '展开明细'}<ChevronDown size={15} aria-hidden="true" />
        </button>
      </div>
      <ol>{timeline.map((step, i) => <PlanStep key={step.month} step={step} merge={merge} previous={timeline[i - 1]?.date ?? result.asOfDay}
        nextHolds={result.assumptions.unusedGrowthIsAutomaticReserve ? timeline[i+1]?.holds : undefined}
        names={labels} showDetails={showDetails} intermediateTotal={step === finalStep ? undefined : headcounts[i]} />)}</ol>
      {showDetails && <p className="ap-note ap-result-meta">卡增长 {result.assumptions.holdGrowthPercentPer30Days}% / 30 天 · 共 {result.holdPersonDays} 人天 · 耗时 {result.runtimeMs} ms</p>}
    </div>}
    {!!result.postRatings?.length && <section className="ap-plan-steps">
      <h3>合盟后两期推演</h3>
      {result.postRatings.map(at=>{
        const sum = (values:Record<string,string>)=>Object.values(values).reduce((s,v)=>s+BigInt(v),0n)
        const paid = sum(at.reserveReleases), left = sum(at.reserveBalance)
        return <div key={at.date}>
          <GradeDistribution title={at.date + (at.date===merge?.date ? ' 合区重评' : '')} counts={at.counts} total={finalRoster.length} />
          <p className="ap-note">总战力 {formatPower(at.totalPower)}
            {paid > 0n && ' · 已释放 '+formatPower(String(paid))}
            {left > 0n && ' · 剩余储备 '+formatPower(String(left))}</p>
        </div>
      })}
    </section>}
    {result.postLimited && <p className="ap-note">后续战力超出模型覆盖范围，仅展示可推演的期次。</p>}
    {result.assumptions.personalGrowth && <p className="ap-note">已结合个人历史增速，样本不足时沿用分段成长。</p>}
    <Advice result={result} names={labels} tracking={tracking} expanded={showDetails} />
    {sorted.length > 0 && <details className="ap-result-fold">
      <summary>最终成员战力<span>{sorted.length} 人</span><ChevronDown size={16} /></summary>
      <div className="ap-table-wrap"><table>
        <thead><tr><th>排名</th><th>成员</th><th>预计战力</th></tr></thead>
        <tbody>{sorted.map((member, i) => <tr key={member.id}>
          <td>{i + 1}</td><td>{member.name || '未命名成员'}</td><td>{formatPower(member.power)}</td>
        </tr>)}</tbody>
      </table></div>
    </details>}
    {result.alternatives.length > 0 && <details className="ap-result-fold">
      <summary>其他方案<span>{result.alternatives.length} 个</span><ChevronDown size={16} /></summary>
      {result.alternatives.map((a, i) => <p key={i}>{a.choiceLabel} · {a.month === 0 ? '当前即可' : a.timeline.at(-1)?.date ?? ratingStepLabel(a.month,merge)} · 卡增长 {a.holderCount} 人</p>)}
    </details>}
  </>
}
