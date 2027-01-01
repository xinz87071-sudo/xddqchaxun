import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../auth/AuthContext'
import { useSearchParams } from '../router'
import type { PlannerJob, PlannerRosterMember, PlannerReadiness, PlannerTarget } from '../../shared/alliancePlanner'
import { plannerMergeFields } from '../../shared/alliancePlanner'
import { GuildOverviewRecordDatePicker } from './GuildOverviewRecordDatePicker'
import { readPlannerMembers, readSavedPlannerJob, startPlannerJob, readPlannerJob, cancelPlannerJob } from '../localData/alliancePlanner'
import { fetchLocalSearch } from '../localData/client'
import type { LocalSearchAlliance } from '../localData/types'
import { comparePower, rateTone } from '../utils/format'
import { maxRecruits, PlannerProtectionPicker, PlannerRecruitPicker } from './PlannerRecruitPicker'
import { PlannerResultView } from './PlannerResultView'
import './AlliancePlannerPage.css'

const grades = ['至尊', '巅峰', '精锐', '逍遥', '云游']
function mergeDates(asOfDay?: string) {
  const day = asOfDay ?? new Date(Date.now()+8*3600000).toISOString().slice(0,10)
  const [year,month] = day.split('-').map(Number)
  return {
    min: new Date(Date.parse(day) + 86400000).toISOString().slice(0,10),
    initial: new Date(Date.UTC(year,month,1)).toISOString().slice(0,10),
    max: new Date(Date.UTC(year,month+12,0)).toISOString().slice(0,10),
  }
}
const emptyQuotas = ['', '', '', '']
const jobLabels: Record<PlannerJob['status'], string> = { running: '计算中', succeeded: '合盟方案', blocked: '预检未通过',
  limited: '限时内未找到完整方案', incomplete: '尚无完整方案', cancelled: '已取消', failed: '任务失败' }
const jobErrors: Record<string, string> = {
  planner_busy: '成员预检队列已满，请稍后重试。',
  planner_snapshot_changed: '成员数据或模型已更新，请重新预检。',
  planner_invalid_input: '规划参数无效，请检查所选成员、名额和容量。',
  planner_invalid_result: '计算结果未通过校验，未生成方案。请联系管理员排查。',
  planner_timeout: '计算超时，请减少点名人数后重试。',
  planner_input_limit: '本次规划数据量过大，请联系管理员排查。',
  planner_output_limit: '方案内容过多，请分批规划。',
  planner_unavailable: '规划服务暂时不可用，请稍后重试。',
}
const integer = (s: string, max = 200) => /^(0|[1-9][0-9]*)$/.test(s) && Number(s) <= max

function parsePlannerTarget(regionId: string | null, unionId: string | null): PlannerTarget | null {
  if (!regionId || !unionId) return null
  if (!/^[1-9][0-9]*$/.test(regionId) || !Number.isSafeInteger(Number(regionId))) return null
  if (!/^[A-Za-z0-9._~-]{1,128}$/.test(unionId)) return null
  return { regionId: Number(regionId), unionId }
}

export function AlliancePlannerPage() {
  const { user } = useAuth()
  return <PlannerWorkspace key={user?.id} />
}

function PlannerWorkspace() {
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
  const [mergeDate, setMergeDate] = useState('')
  const previousScope = useRef('')
  const [asOfDay,setAsOfDay] = useState<string>()
  const future = Boolean(mergeDate)
  const dates = mergeDates(asOfDay)
  const target = useMemo<PlannerTarget | undefined>(() => {
    if (!targetKey) return undefined
    const split = targetKey.indexOf(':')
    return { regionId: Number(targetKey.slice(0, split)), unionId: targetKey.slice(split + 1), ...(mergeDate ? plannerMergeFields(mergeDate) : {}) }
  }, [targetKey,mergeDate])
  const identityKey = `${user?.id}:${targetKey}` + (mergeDate ? ':' + mergeDate : '')
  const [guildQuery, setGuildQuery] = useState('')
  const [guildResults, setGuildResults] = useState<LocalSearchAlliance[]>([])
  const [guildSearching, setGuildSearching] = useState(false), [guildSearched, setGuildSearched] = useState('')
  const [guildSearchError, setGuildSearchError] = useState('')
  const [readiness, setReadiness] = useState<PlannerReadiness | null>(null)
  const [members, setMembers] = useState<PlannerRosterMember[]>([])
  const [siteQuotas, setSiteQuotas] = useState(emptyQuotas)
  const [manualQuotas, setManualQuotas] = useState<string[] | null>(null)
  const [quotaDirty, setQuotaDirty] = useState(false)
  const manualQuota = manualQuotas !== null
  const quotas = manualQuotas ?? siteQuotas
  const [mode, setMode] = useState<'counts' | 'named'>('named'), [counts, setCounts] = useState(['0','0','0','0','0'])
  const [named, setNamed] = useState<string[]>([]), [protectedIds, setProtected] = useState<string[]>([])
  const [capacity, setCapacity] = useState('65'), [hold, setHold] = useState('1.5')
  const [release, setRelease] = useState<Record<string,string>>({})
  const [releaseLimit, setReleaseLimit] = useState(3)
  const [year, month] = dates.initial.split('-').map(Number)
  const releaseDates = Array.from({length:38}, (_,i) => new Date(Date.UTC(year,month-1+i,1)).toISOString().slice(0,10))
  if (mergeDate && !mergeDate.endsWith('-01')) releaseDates.push(mergeDate)
  const schedule = releaseDates.sort().slice(0,38)
  const overrides = schedule.filter(date=>release[date])
  const [job, setJob] = useState<PlannerJob | null>(null)
  const [saved, setSaved] = useState<{ key: string; job: PlannerJob } | null>(null)
  const [restoreError, setRestoreError] = useState(false)
  const explicitTarget = Boolean(urlKey || pickedKey || mergeDate)
  const [defaultReady, setDefaultReady] = useState(false)
  const canLoad = explicitTarget || defaultReady || !user?.id
  const autoPicked = useRef('')
  const restoring = useRef<AbortController | null>(null)
  const [loading, setLoading] = useState(false), [acting, setActing] = useState(false), [error, setError] = useState('')
  const [retryingRoster, setRetryingRoster] = useState(false)
  const action = useRef<AbortController | null>(null), initial = useRef<AbortController | null>(null)
  const busy = acting || job?.status === 'running'
  const load = useCallback(async (quota?: number[]) => {
    initial.current?.abort()
    setError(''); setReadiness(null); setMembers([]); setRetryingRoster(false)
    if (!target) { setLoading(false); return }
    const c = new AbortController(); initial.current = c
    setLoading(true)
    try {
      const data = await readPlannerMembers(target, quota, c.signal, () => setRetryingRoster(true))
      if (c.signal.aborted) return
      setAsOfDay(data.readiness.asOfDay)
      setReadiness(data.readiness); setMembers(data.members); setQuotaDirty(false)
      // A preflight refreshes the roster; it does not rerun the last job.
      setJob(current => current?.status === 'failed' || current?.status === 'blocked' ? null : current)
      // A manual preflight echoes the supplied values, not the site's original quotas.
      if (quota) {
        setManualQuotas((data.currentQuota ?? quota).map(String))
      } else {
        setSiteQuotas(data.currentQuota?.map(String) ?? emptyQuotas)
        // A blocked roster withholds even known quotas. Don't turn that into
        // a required manual input and lock the user out of retrying.
        const needsQuota = data.readiness.dataState === 'ready' ||
          data.readiness.issues.every(issue => issue.code === 'quota_unknown')
        setManualQuotas(!data.currentQuota && needsQuota ? emptyQuotas : null)
      }
      setNamed(ids => ids.filter(id => data.members.some(m => m.id === id && !m.own)))
      setProtected(ids => ids.filter(id => data.members.some(m => m.id === id && m.own)))
    } catch (e) { if (!c.signal.aborted) setError(e instanceof Error ? e.message : '预检失败') }
    finally { if (!c.signal.aborted) setLoading(false) }
  }, [target])
  useEffect(() => {
    if (!canLoad) return
    const scope = JSON.stringify([targetKey, future])
    // A date change alone keeps selections; load() rechecks them against the fresh roster.
    if (previousScope.current !== scope) {
      setNamed([]); setProtected([]); setRelease({}); setReleaseLimit(3)
    }
    previousScope.current = scope
    setActing(false); setJob(null); setManualQuotas(null); setQuotaDirty(false)
    setMode('named'); setCounts(['0','0','0','0','0']); setSiteQuotas(emptyQuotas)
    void load()
    return () => { initial.current?.abort(); action.current?.abort() }
  }, [identityKey, load, canLoad, targetKey, future])
  useEffect(() => {
    if (autoPicked.current === identityKey) {
      autoPicked.current = ''
      return
    }
    setSaved(null)
    setRestoreError(false)
    if (!user?.id) return
    const c = new AbortController()
    restoring.current = c
    void readSavedPlannerJob(explicitTarget ? target : undefined, c.signal).then(last => {
      if (c.signal.aborted || !last?.result?.complete || last.status !== 'succeeded') return
      if (last.target.mergeMonth !== target?.mergeMonth || last.target.mergeDate !== target?.mergeDate) return
      if (last.target.regionId !== target?.regionId || last.target.unionId !== target?.unionId) {
        if (!explicitTarget) {
          const key = `${user.id}:${last.target.regionId}:${last.target.unionId}`
          autoPicked.current = key
          setSaved({ key, job:last })
          setPicked({ target:last.target, name:'' })
        }
        return
      }
      setSaved({ key:identityKey, job:last })
    }).catch(() => { if (!c.signal.aborted) setRestoreError(true) })
      .finally(() => { if (!c.signal.aborted) setDefaultReady(true) })
    return () => c.abort()
  }, [identityKey, target, explicitTarget, user?.id])
  useEffect(() => {
    if (job?.status === 'succeeded' && job.result?.complete && job.target.regionId === target?.regionId
        && job.target.unionId === target.unionId && job.target.mergeMonth === target.mergeMonth
        && job.target.mergeDate === target.mergeDate) setSaved({key:identityKey, job})
  }, [job, identityKey, target])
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
        if (!c.signal.aborted) {
          setJob(next); setError('')
          if (next.status === 'running') timer = setTimeout(poll, next.queuePosition ? 2500 : 1000)
        }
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
  const ownMembers = useMemo(() => members.filter(m => m.own).sort((a, b) => comparePower(b.power, a.power)), [members])
  const reservedOwn = readiness?.counts.reservedOwn ?? 0
  const toFree = Math.max(0, ownMembers.length + reservedOwn + recruitCount - Number(capacity))
  const available = ownMembers.filter(m => m.rate === 0 && !protectedIds.includes(m.id)).length
  // Any unprotected ordinary member may become 云游 in a later settlement
  // month and then free a seat; only protected members and reserved unknown
  // seats are permanently non-retirable.
  const potentialRetire = ownMembers.filter(m => !protectedIds.includes(m.id)).length
  const startReason = (() => {
    if (busy) return job?.queuePosition ? '已加入规划队列，无需重复提交。' : '规划任务处理中…'
    if (loading) return '正在预检成员和名额，请稍候…'
    if (!quotaDirty && readiness?.status === 'blocked' && readiness.issues.length) {
      return readiness.issues.find(issue => !['pool_incomplete','stale_snapshot','roster_mismatch'].includes(issue.code))?.message
        ?? '名册暂不可用，请稍后重新预检。'
    }
    if (manualQuota && !validQuota) return '请填写四档名额，每档为 0–200 的整数。'
    if (quotaDirty) return '名额已变更，请重新预检。'
    if (readiness?.status !== 'ready' || !readiness.snapshotVersion || !validQuota) return '成员数据暂不可用，请重新预检。'
    if (future && (!readiness.merge || (readiness.merge.date ?? readiness.merge.month+'-01') !== mergeDate)) return '请重新选择合区日期。'
    if (mode === 'named' && !members.some(m => !m.own)) return '当前没有可点名的外盟成员。'
    if (!validRecruits) return future ? '请从两个位面点名至少 1 位外盟成员。' : mode === 'named' ? '请选择同跨服的其他妖盟，并点名至少 1 位成员。' : '请输入各评级人数，合计 1–200 人。'
    if (!validCapacity) return '最终容量应为 1–200 的整数。'
    const retained = ownMembers.length + reservedOwn - potentialRetire
    const required = retained + recruitCount
    if (required > Number(capacity)) {
      const maximum = Math.max(0, Number(capacity) - retained)
      return `还差 ${required - Number(capacity)} 个位置。当前容量最多招募 ${maximum} 人，接齐所选成员至少需要 ${required} 个位置。`
    }
    if (overrides.some(day=>!/^\d{1,3}$/.test(release[day]) || Number(release[day]) > 100)) return '储备释放比例应为 0–100 的整数。'
    if (!hold.trim() || !Number.isFinite(Number(hold)) || Number(hold) < 0 || Number(hold) > 100) return '卡增长比例应在 0–100% 之间。'
    return ''
  })()
  const run = async () => {
    if (startReason || !readiness?.snapshotVersion) return
    restoring.current?.abort()
    const c = new AbortController(); action.current = c; setActing(true); setError(''); setJob(null); setRestoreError(false)
    try {
      const next = await startPlannerJob({ snapshotVersion: readiness.snapshotVersion, mode, counts: mode === 'counts' ? counts.map(Number) : [0,0,0,0,0],
        namedIds: mode === 'named' ? named : [], protectedIds, capacity: Number(capacity), currentQuota: manualQuota ? quotas.map(Number) : null,
        ...(overrides.length ? {releaseByDate:Object.fromEntries(overrides.map(day=>[day,Number(release[day])]))} : {}),
        holdGrowthPercent: Number(hold) }, target, c.signal)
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
  const names = useMemo(() => new Map(members.map(m => [m.id, m.name])), [members])
  const targetLabel = (pickedKey === targetKey ? picked?.name : ownKey === targetKey ? user?.alliance_name : '') || ownMembers[0]?.unionName
  const lastPlan = saved?.key === identityKey ? saved.job : null
  const displayJob = job ?? lastPlan
  const result = displayJob?.result
  const trackedId = !future && displayJob?.status === 'succeeded' && !displayJob.saveFailed ? displayJob.id : undefined
  useEffect(() => {
    if (!trackedId || !target) return
    const c = new AbortController()
    let pending = false
    const update = async () => {
      if (pending || document.hidden) return
      pending = true
      try {
        const latest = await readSavedPlannerJob(target, c.signal)
        if (c.signal.aborted || latest?.id !== trackedId || !latest.tracking) return
        setSaved({ key:identityKey, job:latest })
        setJob(current => current?.id === trackedId ? latest : current)
      } catch { /* Keep the last verified plan if today's history is unavailable. */ }
      finally { pending = false }
    }
    const timer = setInterval(update, 15 * 60_000)
    document.addEventListener('visibilitychange', update)
    return () => { clearInterval(timer); c.abort(); document.removeEventListener('visibilitychange', update) }
  }, [trackedId, target, identityKey])
  return <div className="alliance-planner">
    <header className="ap-heading"><h1>合盟规划</h1></header>
    <section className="ap-panel ap-selector" aria-busy={loading}>
      <div className="ap-section-title"><h2>选择妖盟</h2>
        {targetLabel && <span className="ap-current">当前规划妖盟：<strong>{targetLabel}</strong></span>}
      </div>
      <input id="ap-guild-search" type="search" aria-label="搜索妖盟" autoComplete="off" value={guildQuery}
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
    </section>
    {error && <div className="ap-error" role="alert">{error}</div>}
    {target ? <>
    <section className="ap-panel ap-workspace">
      <div className="ap-section-title">
        <h2>规划目标</h2>
        <div className="ap-mode" role="group" aria-label="规划范围">
          <button type="button" className={!future ? 'is-active' : ''} aria-pressed={!future}
            disabled={busy || loading} onClick={()=>setMergeDate('')}>当前跨服</button>
          <button type="button" className={future ? 'is-active' : ''} aria-pressed={future}
            disabled={busy || loading} onClick={()=>setMergeDate(mergeDate || dates.initial)}>未来合区</button>
        </div>
      </div>
      {future ? <div className="ap-merge">
        <div className="ap-merge-date"><span>合区日期</span>
          <GuildOverviewRecordDatePicker label="合区日期" value={mergeDate} endpoint="end" otherDate={dates.min}
            maxDate={dates.max} disabled={busy || loading} showHint={false} onChange={setMergeDate} />
        </div>
        {readiness?.merge && <div><strong>{readiness.merge.size} 合区模拟</strong> · {readiness.merge.local} ↔ {readiness.merge.peer}</div>}
      </div> : <div className="ap-mode ap-recruit-mode" role="group" aria-label="招募模式">
          <button className={mode === 'named' ? 'is-active' : ''} aria-pressed={mode === 'named'} disabled={busy} onClick={() => setMode('named')}>按成员点名</button>
          <button className={mode === 'counts' ? 'is-active' : ''} aria-pressed={mode === 'counts'} disabled={busy} onClick={() => setMode('counts')}>按评级人数</button>
      </div>}
      <div className="ap-row">
        <fieldset disabled={busy}>
          <legend>{mode === 'counts' ? '目标人数' : future ? '双位面招募 · 可多选妖盟' : '同跨服招募 · 可多选妖盟'}
            {readiness?.dataDay && readiness.dataDay !== readiness.asOfDay && members.length > 0 && ` · ${readiness.dataDay} 名册`}</legend>
          {mode === 'counts' ? <div className="ap-grades">{grades.map((g,i) => <label key={g} htmlFor={`ap-count-${i}`}>{g}<input id={`ap-count-${i}`} type="number" min="0" max="200" value={counts[i]} onChange={e => setCounts(x => x.map((v,j) => j === i ? e.target.value : v))} /></label>)}</div>
              : loading ? <p className="ap-note" role="status">{retryingRoster ? '首次预检超时，正在重新读取两个位面的成员…'
                : future ? '正在读取两个位面的妖盟及评级…' : '正在读取同跨服妖盟…'}</p>
              : <PlannerRecruitPicker key={identityKey} members={members} selectedIds={named} onChange={setNamed} disabled={busy} />}
          {mode === 'counts' && <p className="ap-note">按同评级平均战力模拟招募，不对应实际成员。</p>}
        </fieldset>
        <fieldset disabled={busy || loading}>
          <legend>受保护成员不退盟、不安排卡增长</legend>
          <PlannerProtectionPicker key={identityKey} members={ownMembers} selectedIds={protectedIds}
            onChange={setProtected} disabled={busy || loading} />
        </fieldset>
      </div>
      <div className="ap-row ap-parameters">
        <fieldset disabled={busy} aria-label="容量与增长">
          <div className="ap-fields">
            <label htmlFor="ap-capacity">最终容量<input id="ap-capacity" type="number" min="1" max="200" value={capacity} onChange={e => setCapacity(e.target.value)} /></label>
            <label htmlFor="ap-hold">卡增长 / 每30天（%）<input id="ap-hold" type="number" min="0" max="100" step="0.1" value={hold} onChange={e => setHold(e.target.value)} /></label>
          </div>
          <details className="ap-release">
            <summary>储备释放 · {overrides.length ? '分批' : '自动'}</summary>
            <p className="ap-note">卡增长差额按 90% 计入储备。默认入盟且停止卡增长后全放。填写任一期后，每次评级结束按所填比例释放已入盟成员的剩余储备，空白保留。</p>
            <div className="ap-release-grid">
              {schedule.slice(0,releaseLimit).map(day=><label key={day}>{day}{day===mergeDate?' 合区':''}
                <span><input type="number" min="0" max="100" step="1" value={release[day] ?? ''}
                  placeholder={overrides.length?'保留':'自动'} onChange={e=>setRelease({...release,[day]:e.target.value})} /> %</span>
              </label>)}
            </div>
            {releaseLimit<schedule.length && <button type="button" className="ap-text-action" onClick={()=>setReleaseLimit(n=>n+3)}>更多评级日期</button>}
            {!!overrides.length && <button type="button" className="ap-text-action" onClick={()=>setRelease({})}>恢复自动</button>}
          </details>
        </fieldset>
        <fieldset disabled={busy || loading} aria-labelledby="ap-quota-title">
          <div className="ap-quota-heading">
            <span id="ap-quota-title">当前名额</span>
            <label className="ap-check">
              <input type="checkbox" checked={manualQuota} onChange={e => {
                setManualQuotas(e.target.checked ? siteQuotas : null)
                setQuotaDirty(true)
              }} />手动确认名额
            </label>
          </div>
          <div className="ap-quotas">
            {grades.slice(0, 4).map((grade, i) => {
              const badge = `ap-quota badge-${rateTone(4 - i)}`
              return manualQuota
                ? <label key={grade} htmlFor={`ap-quota-${i}`}>
                    <span className={`badge ${badge}`}>{grade}</span>
                    <input id={`ap-quota-${i}`} type="number" min="0" max="200" placeholder="未知" value={quotas[i]}
                      onChange={e => {
                        setManualQuotas(quotas.map((value, j) => j === i ? e.target.value : value))
                        setQuotaDirty(true)
                      }} />
                  </label>
                : <span key={grade} className={badge}>{grade}<strong>{quotas[i] || '—'}</strong></span>
            })}
          </div>
        </fieldset>
      </div>
      {readiness?.status === 'ready' && !!readiness.counts.missingMembers && <p className="ap-note">参考名单缺 {readiness.counts.missingMembers} 人，按已核实成员规划。{reservedOwn > 0 && `本盟另预留 ${reservedOwn} 个位置。`}</p>}
      {ownMembers.length > 0 && validCapacity && validRecruits && <p className="ap-note">本盟 {ownMembers.length + reservedOwn} 人 · 招募 {recruitCount} 人 · 需腾位 {toFree} 人 · 当前未保护云游 {available} 人{toFree > available && toFree <= potentialRetire ? ` · 另有 ${toFree - available} 人需在后续月份降为云游后腾位` : ''}</p>}
      <div className="ap-actions">
        {startReason && <p className="ap-note ap-start-reason" role="status" id="ap-start-reason">{error && !readiness ? '预检未完成，尚未开始规划。' : startReason}</p>}
        <button className="btn btn-ghost" disabled={busy || !canLoad || loading || (manualQuota && !validQuota)} onClick={() => void load(manualQuota ? quotas.map(Number) : undefined)}>重新预检</button>
        <button className="btn btn-primary" disabled={Boolean(startReason)} aria-describedby={startReason ? 'ap-start-reason' : undefined} onClick={() => void run()}>开始规划</button>
      </div>
    </section>
    {displayJob && <section className="ap-panel ap-result" aria-live="polite"><div className="ap-section-title"><h2>{!job ? '上次合盟方案' : displayJob.queuePosition ? '排队中' : jobLabels[displayJob.status]}{result?.hypotheticalTargets && <small>模拟招募</small>}</h2>
      {displayJob.status === 'running' && <button className="btn btn-ghost" disabled={acting} onClick={() => void cancel()}>取消任务</button>}
    </div>
      {displayJob.status === 'running' && <p>{displayJob.queuePosition
        ? `当前排在第 ${displayJob.queuePosition} 位，轮到后自动开始规划。`
        : '正在核对成员数据并计算合盟方案，最多需要 30 秒。'}</p>}
      {displayJob.issues?.map(i => <p key={i.code}>{i.message}</p>)}
      {displayJob.error && <p className="ap-error">{jobErrors[displayJob.error] ?? jobErrors.planner_unavailable}</p>}
      {displayJob.saveFailed && <p role="alert">此次方案未能保存，离开页面前请先截图留存。</p>}
      {!job && result && <p className="ap-note">规划日期 {result.asOfDay}，修改上方选项不会改变原方案。</p>}
      {result && <PlannerResultView key={displayJob.id} result={result} names={names} tracking={displayJob.tracking} />}
      {job && job.status !== 'running' && job.status !== 'succeeded' && lastPlan &&
        <button className="ap-text-action" onClick={() => setJob(null)}>查看上次成功方案</button>}
    </section>}
    </> : null}
    {restoreError && <p className="ap-note" role="status">暂时无法读取上次方案，请稍后刷新。</p>}
  </div>
}
