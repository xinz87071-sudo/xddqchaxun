import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../auth/AuthContext'
import { useSearchParams } from '../router'
import type { PlannerJob, PlannerRosterMember, PlannerReadiness, PlannerTarget } from '../../shared/alliancePlanner'
import { readPlannerMembers, startPlannerJob, readPlannerJob, cancelPlannerJob, downloadPlannerJson } from '../localData/alliancePlanner'
import { fetchLocalSearch } from '../localData/client'
import type { LocalSearchAlliance } from '../localData/types'
import { comparePower, formatPower } from '../utils/format'
import { maxRecruits, PlannerMemberName, PlannerRecruitPicker } from './PlannerRecruitPicker'
import './AlliancePlannerPage.css'

const grades = ['至尊', '巅峰', '精锐', '逍遥', '云游']
const jobLabels: Record<PlannerJob['status'], string> = { running: '计算中', succeeded: '找到可回放方案', blocked: '预检未通过',
  limited: '预算内未找到完整方案', incomplete: '尚无完整方案', cancelled: '已取消', failed: '任务失败' }
const integer = (s: string, max = 200) => /^(0|[1-9][0-9]*)$/.test(s) && Number(s) <= max
function toggle(ids: string[], id: string) { return ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id] }

function parsePlannerTarget(regionId: string | null, unionId: string | null): PlannerTarget | null {
  if (!regionId || !unionId) return null
  if (!/^[1-9][0-9]*$/.test(regionId) || !Number.isSafeInteger(Number(regionId))) return null
  if (!/^[A-Za-z0-9._~-]{1,128}$/.test(unionId)) return null
  return { regionId: Number(regionId), unionId }
}

export function AlliancePlannerPage() {
  const { user } = useAuth()
  const [params, setParams] = useSearchParams()
  const urlTarget = useMemo(() => parsePlannerTarget(params.get('regionId'), params.get('unionId')), [params])
  const ownTarget = useMemo<PlannerTarget | null>(() => {
    const regionId = Number(user?.region_id)
    const unionId = String(user?.union_id ?? '').trim()
    return Number.isSafeInteger(regionId) && regionId > 0 && unionId ? { regionId, unionId } : null
  }, [user?.region_id, user?.union_id])
  const [picked, setPicked] = useState<{ target: PlannerTarget; name: string } | null>(null)
  const urlKey = urlTarget ? `${urlTarget.regionId}:${urlTarget.unionId}` : ''
  const pickedKey = picked ? `${picked.target.regionId}:${picked.target.unionId}` : ''
  const ownKey = ownTarget ? `${ownTarget.regionId}:${ownTarget.unionId}` : ''
  const targetKey = urlKey || pickedKey || ownKey
  const target = useMemo<PlannerTarget | undefined>(() => {
    if (!targetKey) return undefined
    const split = targetKey.indexOf(':')
    return { regionId: Number(targetKey.slice(0, split)), unionId: targetKey.slice(split + 1) }
  }, [targetKey])
  const targetLabel = !target ? '' : picked && pickedKey === targetKey ? picked.name
    : ownTarget && ownKey === targetKey && user?.alliance_name ? user.alliance_name
      : `${target.regionId} 区 · ${target.unionId}`
  const identityKey = `${user?.id}:${targetKey}`
  const [guildQuery, setGuildQuery] = useState('')
  const [guildResults, setGuildResults] = useState<LocalSearchAlliance[]>([])
  const [guildSearching, setGuildSearching] = useState(false), [guildSearched, setGuildSearched] = useState('')
  const [guildSearchError, setGuildSearchError] = useState('')
  const [readiness, setReadiness] = useState<PlannerReadiness | null>(null)
  const [members, setMembers] = useState<PlannerRosterMember[]>([])
  const [quotas, setQuotas] = useState(['', '', '', ''])
  const [manualQuota, setManualQuota] = useState(false), [quotaDirty, setQuotaDirty] = useState(false)
  const [mode, setMode] = useState<'counts' | 'named'>('named'), [counts, setCounts] = useState(['0','0','0','0','0'])
  const [named, setNamed] = useState<string[]>([]), [protectedIds, setProtected] = useState<string[]>([])
  const [capacity, setCapacity] = useState('65'), [hold, setHold] = useState('1.5'), [budget, setBudget] = useState('5000')
  const [visibleLimit, setVisibleLimit] = useState(100)
  const [filter, setFilter] = useState(''), [job, setJob] = useState<PlannerJob | null>(null)
  const [loading, setLoading] = useState(false), [acting, setActing] = useState(false), [error, setError] = useState('')
  const action = useRef<AbortController | null>(null), initial = useRef<AbortController | null>(null)
  const busy = acting || job?.status === 'running'
  const load = useCallback(async (quota?: number[]) => {
    initial.current?.abort()
    setVisibleLimit(100); setError(''); setReadiness(null); setMembers([])
    if (!target) { setLoading(false); return }
    const c = new AbortController(); initial.current = c
    setLoading(true)
    try {
      const data = await readPlannerMembers(target, quota, c.signal)
      if (c.signal.aborted) return
      setReadiness(data.readiness); setMembers(data.members); setQuotaDirty(false)
      if (data.currentQuota) setQuotas(data.currentQuota.map(String))
      else { setQuotas(['','','','']); setManualQuota(true) }
      setNamed(ids => ids.filter(id => data.members.some(m => m.id === id && !m.own)))
      setProtected(ids => ids.filter(id => data.members.some(m => m.id === id && m.own)))
    } catch (e) { if (!c.signal.aborted) setError(e instanceof Error ? e.message : '预检失败') }
    finally { if (!c.signal.aborted) setLoading(false) }
  }, [target])
  useEffect(() => {
    setActing(false); setJob(null); setNamed([]); setProtected([]); setManualQuota(false); setQuotaDirty(false)
    setMode('named'); setFilter(''); setCounts(['0','0','0','0','0'])
    void load()
    return () => { initial.current?.abort(); action.current?.abort() }
  }, [identityKey, load])
  useEffect(() => {
    const q = guildQuery.trim()
    if (!q) { setGuildResults([]); setGuildSearching(false); setGuildSearched(''); setGuildSearchError(''); return }
    const c = new AbortController()
    setGuildSearching(true); setGuildSearchError(''); setGuildSearched('')
    const timer = setTimeout(() => {
      void fetchLocalSearch(q, 'alliances', 20, undefined, 0, { signal: c.signal })
        .then(data => { if (!c.signal.aborted) { setGuildResults(data.alliances ?? []); setGuildSearched(q) } })
        .catch(reason => { if (!c.signal.aborted) { setGuildResults([]); setGuildSearched(q)
          setGuildSearchError(reason instanceof Error ? reason.message : '妖盟搜索失败') } })
        .finally(() => { if (!c.signal.aborted) setGuildSearching(false) })
    }, 250)
    return () => { clearTimeout(timer); c.abort() }
  }, [guildQuery])
  const chooseGuild = (guild: LocalSearchAlliance) => {
    const next = { regionId: guild.regionId, unionId: guild.unionId }
    setPicked({ target: next, name: guild.name })
    setGuildQuery(''); setGuildResults([]); setGuildSearched('')
    setParams({ regionId: String(next.regionId), unionId: next.unionId })
  }
  useEffect(() => {
    if (job?.status !== 'running') return
    const c = new AbortController(); let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        const next = await readPlannerJob(job.id, target, c.signal)
        if (!c.signal.aborted) { setJob(next); if (next.status === 'running') timer = setTimeout(poll, 1000) }
      } catch (e) {
        if (!c.signal.aborted) { setError(e instanceof Error ? e.message : '任务读取失败'); timer = setTimeout(poll, 4000) }
      }
    }
    timer = setTimeout(poll, 750)
    return () => { c.abort(); clearTimeout(timer) }
  }, [job?.id, job?.status, target])
  const recruitCount = mode === 'named' ? named.length : counts.reduce((a, b) => a + Number(b), 0)
  const validQuota = quotas.every(x => integer(x))
  const validCapacity = integer(capacity) && Number(capacity) > 0
  const validRecruits = (mode === 'named' || counts.every(x => integer(x))) && recruitCount >= 1 && recruitCount <= maxRecruits
  const startReason = (() => {
    if (busy) return '规划任务处理中…'
    if (loading) return '正在读取成员和名额…'
    if (manualQuota && !validQuota) return '请填写四档名额，每档为 0–200 的整数。'
    if (quotaDirty) return '名额已变更，请重新预检。'
    if (readiness?.status !== 'ready' || !readiness.snapshotVersion || !validQuota) return '数据预检尚未通过，请先检查上方提示。'
    if (mode === 'named' && !members.some(m => !m.own)) return '当前没有可点名的外盟成员。'
    if (!validRecruits) return mode === 'named' ? '请选择同跨服的其他妖盟，并点名至少 1 位成员。' : '请输入各评级人数，合计 1–200 人。'
    if (!validCapacity) return '最终容量应为 1–200 的整数。'
    if (!hold.trim() || !Number.isFinite(Number(hold)) || Number(hold) < 0 || Number(hold) > 100) return '卡增长比例应在 0–100% 之间。'
    if (!integer(budget, 10000) || Number(budget) < 100) return '搜索预算应为 100–10000 毫秒的整数。'
    return ''
  })()
  const run = async () => {
    if (startReason || !readiness?.snapshotVersion) return
    const c = new AbortController(); action.current = c; setActing(true); setError(''); setJob(null)
    try {
      const next = await startPlannerJob({ snapshotVersion: readiness.snapshotVersion, mode, counts: mode === 'counts' ? counts.map(Number) : [0,0,0,0,0],
        namedIds: mode === 'named' ? named : [], protectedIds, capacity: Number(capacity), currentQuota: manualQuota ? quotas.map(Number) : null,
        holdGrowthPercent: Number(hold), budgetMs: Number(budget) }, target, c.signal)
      if (!c.signal.aborted) setJob(next)
    } catch (e) { if (!c.signal.aborted) setError(e instanceof Error ? e.message : '无法启动任务') }
    finally { if (!c.signal.aborted) setActing(false) }
  }
  const cancel = async () => {
    if (!job || acting) return
    const c = new AbortController(); action.current = c; setActing(true); setError('')
    try { const next = await cancelPlannerJob(job.id, target, c.signal); if (!c.signal.aborted) setJob(next) }
    catch (e) { if (!c.signal.aborted) setError(e instanceof Error ? e.message : '取消失败') }
    finally { if (!c.signal.aborted) setActing(false) }
  }
  const names = new Map(members.map(m => [m.id,m.name]))
  const ownMembers = useMemo(() => members.filter(m => m.own).sort((a, b) => comparePower(b.power, a.power)), [members])
  const visible = ownMembers.filter(m => m.name.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()))
  const toFree = Math.max(0, ownMembers.length + recruitCount - Number(capacity))
  const available = ownMembers.filter(m => m.rate === 0 && !protectedIds.includes(m.id)).length
  const result = job?.result
  return <div className="alliance-planner">
    <header className="ap-heading"><div><p className="ap-eyebrow">问鼎台 · 本站数据</p><h1>合盟规划</h1>
      <p className="page-sub">估计群体成长，选择本盟卡增长安排，寻找更早完成合盟的可行方案。</p></div>
      <span className="ap-tag">本地模型 · 独立回放</span></header>
    <p className="ap-note">搜索并选择任意妖盟；只要数据已经就绪即可规划，无需绑定本盟。仅已采集当月有效游戏评级的妖盟可计算；人工评级不能代替采集评级。过期或因合区失效的评级不参与规划，仍需通过完整成员、参考池及模型检查。</p>
    <section className="ap-panel ap-selector">
      <div className="ap-section-title"><h2>选择妖盟</h2>{target && <span className="ap-tag">区服 {target.regionId} · 妖盟 {target.unionId}</span>}</div>
      <label htmlFor="ap-guild-search">搜索妖盟</label>
      <input id="ap-guild-search" type="search" autoComplete="off" value={guildQuery}
        placeholder="输入妖盟名称或妖盟编号" aria-controls="ap-guild-results"
        onChange={e => setGuildQuery(e.target.value)} />
      {guildSearching && <p className="ap-note" role="status">搜索妖盟中…</p>}
      {guildSearchError && <p className="ap-error" role="alert">{guildSearchError}</p>}
      {!guildSearching && guildSearched && guildQuery.trim() === guildSearched && guildResults.length === 0 && !guildSearchError
        && <p className="ap-note">未找到匹配妖盟</p>}
      {guildResults.length > 0 && <ul className="ap-guild-results" id="ap-guild-results" aria-label="妖盟搜索结果">
        {guildResults.map(guild => <li key={`${guild.regionId}:${guild.unionId}`}>
          <button type="button" className="ap-guild-option" onClick={() => chooseGuild(guild)}>
            <strong>{guild.name || guild.unionId}</strong>
            <small>{guild.regionName || `${guild.regionId} 区`} · 妖盟 {guild.unionId}{guild.memberCount ? ` · ${guild.memberCount} 人` : ''}</small>
          </button></li>)}
      </ul>}
      {target ? <p className="ap-current">当前规划妖盟：<strong>{targetLabel}</strong></p>
        : <p className="ap-note">搜索并选择一个妖盟；数据已经就绪的妖盟即可开始规划，未就绪时会列出具体原因。</p>}
    </section>
    {error && <div className="ap-error" role="alert">{error}</div>}
    <section className="ap-panel ap-readiness" aria-busy={loading}>
      <div className="ap-section-title"><h2>数据预检</h2><span className={`ap-status ${readiness?.status === 'ready' ? 'is-ready' : ''}`}>{!target ? '待选择妖盟' : loading ? '读取本站快照…' : readiness?.status === 'ready' ? '可开始规划' : '尚不可计算'}</span></div>
      {readiness && <><div className="ap-metrics">
        <div><span>快照日期</span><strong>{readiness.dataDay ?? '暂无'}</strong></div><div><span>当月评级</span><strong>{readiness.ratingMonth}</strong></div>
        <div><span>完整妖盟</span><strong>{readiness.counts.completeGuilds} / {readiness.counts.expectedGuilds ?? '?'}</strong></div>
        <div><span>真实评级 / 在册成员</span><strong>{readiness.counts.ratedMembers} / {readiness.counts.activeMembers}</strong></div>
      </div><div className="ap-models">{(['growth','rating','rules'] as const).map((key,i) => <span key={key}>{['成长模型','评级模型','规则'][i]}：{readiness.models[key] === 'validated' ? '已校验' : '待校验'}</span>)}</div>
      {readiness.issues.length > 0 && <ul className="ap-issues">{readiness.issues.map(i => <li key={i.code}>{i.message}</li>)}</ul>}
      <p className="ap-note">{readiness.populationEvidence === 'game-total-confirmed' ? '范围总量已确认。' : '仅覆盖本站已知目录，不代表游戏全体玩家。'} 缺少数据或合格模型时停算，不借用外站参数。</p></>}
    </section>
    {target ? <>
    <div className="ap-workspace"><section className="ap-panel">
      <h2>规划目标</h2><div className="ap-mode" role="group" aria-label="招募模式">
        <button className={mode === 'named' ? 'is-active' : ''} aria-pressed={mode === 'named'} disabled={busy} onClick={() => setMode('named')}>按成员点名</button>
        <button className={mode === 'counts' ? 'is-active' : ''} aria-pressed={mode === 'counts'} disabled={busy} onClick={() => setMode('counts')}>按评级人数</button>
      </div>
      <fieldset disabled={busy}><legend>{mode === 'counts' ? '目标人数（至尊 → 云游）' : '同跨服招募 · 可多选妖盟'}</legend>
        {mode === 'counts' ? <div className="ap-grades">{grades.map((g,i) => <label key={g} htmlFor={`ap-count-${i}`}>{g}<input id={`ap-count-${i}`} type="number" min="0" max="200" value={counts[i]} onChange={e => setCounts(x => x.map((v,j) => j === i ? e.target.value : v))} /></label>)}</div>
          : loading ? <p className="ap-note">正在读取同跨服妖盟…</p>
            : <PlannerRecruitPicker key={identityKey} members={members} selectedIds={named} onChange={setNamed} disabled={busy} />}
        {mode === 'counts' && <p className="ap-note">人数模式使用同评级平均战力生成虚拟目标，只作情景测算，不代表已找到对应真人；精确选人请切换点名。</p>}
        <div className="ap-fields"><label htmlFor="ap-capacity">最终容量<input id="ap-capacity" type="number" min="1" max="200" value={capacity} onChange={e => setCapacity(e.target.value)} /></label>
          <label htmlFor="ap-hold">卡增长 / 每30天（%）<input id="ap-hold" type="number" min="0" max="100" step="0.1" value={hold} onChange={e => setHold(e.target.value)} /></label>
          <label htmlFor="ap-budget">搜索预算（毫秒）<input id="ap-budget" type="number" min="100" max="10000" step="100" value={budget} onChange={e => setBudget(e.target.value)} /></label></div>
        <p className="ap-note">默认 1.5% 是可调整的控增长情景，不是群体自然成长预测；少涨的战力不自动计为储备。</p>
      </fieldset>
      <fieldset disabled={busy}><legend>当前四档名额（至尊 → 逍遥）</legend>
        <label className="ap-check"><input type="checkbox" checked={manualQuota} onChange={e => { setManualQuota(e.target.checked); setQuotaDirty(true) }} />手动确认名额</label>
        <div className="ap-grades ap-quotas">{grades.slice(0,4).map((g,i) => <label key={g} htmlFor={`ap-quota-${i}`}>{g}<input id={`ap-quota-${i}`} type="number" min="0" max="200" placeholder="未知" disabled={!manualQuota} value={quotas[i]} onChange={e => { setQuotas(x => x.map((v,j) => j === i ? e.target.value : v)); setQuotaDirty(true) }} /></label>)}</div>
        <p className="ap-note">{manualQuota ? '此名额由你显式确认，修改后必须重新预检。' : '读取自本站当前快照；不使用经验名额填空。'}</p>
      </fieldset>
      {ownMembers.length > 0 && validCapacity && validRecruits && <p className="ap-note">本盟 {ownMembers.length} 人 · 招募 {recruitCount} 人 · 需腾位 {toFree} 人 · 当前未保护云游 {available} 人</p>}
      <div className="ap-actions"><button className="btn btn-ghost" disabled={busy || loading || (manualQuota && !validQuota)} onClick={() => void load(manualQuota ? quotas.map(Number) : undefined)}>重新预检</button>
        <button className="btn btn-primary" disabled={Boolean(startReason)} aria-describedby={startReason ? 'ap-start-reason' : undefined} onClick={() => void run()}>开始规划</button></div>
      {startReason && <p className="ap-note ap-start-reason" role="status" id="ap-start-reason">{startReason}</p>}
    </section><section className="ap-panel ap-roster">
      <div className="ap-section-title"><h2>本盟成员保护</h2><span className="ap-tag">保护 {protectedIds.length} / {ownMembers.length} 人</span></div>
      <p className="ap-note">受保护的成员不退盟、不安排卡增长。需要腾位时，规划器可安排未保护的云游成员退盟。</p>
      <label className="ap-filter">筛选本盟成员<input type="search" value={filter} placeholder="输入成员名称" onChange={e => { setFilter(e.target.value); setVisibleLimit(100) }} /></label>
      <div className="ap-member-list">{visible.slice(0,visibleLimit).map(m => <div className="ap-member" key={m.id}>
        <div><PlannerMemberName member={m} /><small>{m.serverLabel} · {formatPower(m.power)}</small></div>
        <label className="ap-check"><input type="checkbox" aria-label={`保护 ${m.name}`} disabled={busy} checked={protectedIds.includes(m.id)} onChange={() => setProtected(x => toggle(x,m.id))} />保护</label></div>)}
        {visible.length === 0 && <p className="ap-empty">{members.length ? '没有匹配成员' : '数据未齐全，暂不展示部分名册'}</p>}</div>
      {visible.length > visibleLimit && <button className="btn btn-ghost" onClick={() => setVisibleLimit(n => n + 100)}>显示更多成员</button>}
      <p className="ap-note">已展示 {Math.min(visibleLimit,visible.length)} / {visible.length} 人</p>
    </section></div>
    {job && <section className="ap-panel ap-result" aria-live="polite"><div className="ap-section-title"><h2>{jobLabels[job.status]}</h2>
      {job.status === 'running' && <button className="btn btn-ghost" disabled={acting} onClick={() => void cancel()}>取消任务</button>}
      {result && <button className="btn btn-ghost" onClick={() => downloadPlannerJson(result)}>导出 JSON</button>}</div>
      {job.status === 'running' && <p>正在重新核验快照并搜索；不显示虚构百分比。任务最多运行30秒。</p>}
      {job.issues?.map(i => <p key={i.code}>{i.message}</p>)}
      {job.error && <p className="ap-error">{({planner_snapshot_changed:'数据或模型已更新，请重新预检',planner_timeout:'任务超时，请缩小目标后重试'} as Record<string,string>)[job.error] ?? '任务未完成，请重新预检后重试'}</p>}
      {result && <><div className="ap-metrics"><div><span>完成时间</span><strong>{result.complete ? result.month === 0 ? '当前即可' : `第 ${result.month} 次月初` : '未完成'}</strong></div>
        <div><span>卡增长人数</span><strong>{result.holderCount}</strong></div><div><span>卡增长人天</span><strong>{result.holdPersonDays}</strong></div><div><span>搜索耗时</span><strong>{result.runtimeMs} ms</strong></div></div>
      <p className="ap-note">{result.complete && result.verification ? '独立回放通过 · ' : ''}预算内最佳已找到方案，不保证全局最优。{!result.complete && '未完成结果不是可执行合盟方案。'}</p>
      <p className="ap-note">{result.hypotheticalTargets ? '人数模式 · 含虚拟目标，仅供情景测算。' : '点名模式 · 使用所选本站成员。'}名额来源：{result.quotaSource === 'user' ? '用户显式确认' : '本站快照'}。</p>
      <p className="ap-note">模型 {result.modelVersion} · 规则 {result.ruleVersion} · 控增长 {result.assumptions.holdGrowthPercentPer30Days}% / 30天</p>
      <ol className="ap-timeline">{result.timeline.map(t => <li key={t.month}><strong>{t.date} · {t.month === 0 ? '当前' : `第 ${t.month} 次月初`}</strong>
        {t.quotaBefore && <p>名额（至尊/巅峰/精锐/逍遥）：{t.quotaBefore.join(' / ')} → {t.quotaAfter.join(' / ')}</p>}
        {t.countsAfter && <p>在盟人数（至尊→云游）：{t.countsAfter.join(' / ')}</p>}
        <p>卡增长：{t.holds.map(id => names.get(id) ?? id).join('、') || '无'}</p>
        <ul>{t.events.map((e,i) => <li key={i}>{e.type === 'quota' ? `名额调档：${grades[e.from!]} → ${grades[e.to!]}` : `${e.type === 'arrival' ? '入盟' : '退盟'}：${e.label ?? names.get(e.id!) ?? e.id}`}</li>)}</ul></li>)}</ol>
      {result.finalRoster.length > 0 && <><h3>最终成员战力</h3><div className="ap-table-wrap"><table><thead><tr><th>成员</th><th>预计战力（原始值）</th></tr></thead><tbody>{result.finalRoster.map(m => <tr key={m.id}><td>{m.name}</td><td><code>{m.power}</code></td></tr>)}</tbody></table></div></>}
      {result.alternatives.length > 0 && <details><summary>其他已回放方案（{result.alternatives.length}）</summary>{result.alternatives.map((a,i) => <p key={i}>第 {a.month} 次月初 · 卡增长 {a.holderCount} 人 · {a.choiceLabel}</p>)}</details>}
      </>}
    </section>}
    </> : <section className="ap-panel"><p className="ap-note">请先在上方搜索并选择要规划的妖盟；数据预检通过后即可设置目标并开始规划。</p></section>}
    <p className="ap-note ap-footer">规划是基于所选数据与假设的推演，不承诺游戏实际结果。任务在服务重启后清空，完成后保留至多1小时；JSON用于复核，不用于回写游戏或训练模型。</p>
  </div>
}
