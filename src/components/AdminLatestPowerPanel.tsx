import { useEffect, useRef, useState } from 'react'
import { Download, Play, RefreshCw } from 'lucide-react'
import { MountainRangeFilter } from './MountainRangeFilter'
import type { MountainRangeValue } from './mountainRange'
import { DEFAULT_LATEST_POWER_CONCURRENCY } from '../../shared/latestPower'
import { downloadLatestPower, fetchLatestPowerJob, fetchLatestPowerPreview, fetchLatestPowerSummary, startLatestPower,
  type LatestPowerJob, type LatestPowerPreview, type LatestPowerSummary } from '../localData/latestPower'
import { formatDate } from '../utils/format'

const STATUS = { running: '采集中', success: '全部成功', partial: '部分成功', error: '未成功' }
const REASONS: Record<string, string> = { timeout: '任务超时，已取得的结果保留', interrupted: '任务被中断，已取得的结果保留',
  worker_failed: '采集进程未完整结束，未完成目标的战力留空' }
const ACTIVITY_STAGE = { loading_accounts: '读取采集账号', connecting: '连接与登录', querying: '查询战力', finishing: '汇总结果' }
const FAILURE_LABELS = [
  ['connect', '连接失败'],
  ['loginTimeout', '登录响应超时'],
  ['loginRejected', '登录被拒绝'],
  ['other', '其他失败'],
] as const

export function LatestPowerJobCard({ job, downloading = false, onDownload }: { job: LatestPowerJob; downloading?: boolean; onDownload: () => void }) {
  const running = job.status === 'running'
  const { activity } = job
  const failures = activity ? FAILURE_LABELS.flatMap(([key, label]) => {
    const count = activity.failures[key]
    return count > 0 ? [`${label} ${count} 次`] : []
  }) : []

  return <div className="card guixu-job-card">
    <div className="toolbar"><strong>{STATUS[job.status]}</strong>
      <button className="btn btn-primary" disabled={!job.csvReady || running || downloading} onClick={onDownload}>
        <Download size={15} />{downloading ? '下载中…' : '下载战力 CSV'}</button></div>
    <p role="status">已处理 {job.completed}/{job.total} · 成功 {job.succeeded} · 失败 {job.failed}
      {(job.unfinished ?? 0) > 0 && ` · 未完成 ${job.unfinished}`}</p>
    {running && <progress aria-label="最新战力采集进度" max={job.total || 1} value={job.completed} />}
    {running && (activity
      ? <p className="muted">当前阶段：{ACTIVITY_STAGE[activity.stage]}
        {activity.round > 0 && ` · 轮次：${activity.round}/${activity.roundTotal}`}
        {' · '}待重试：{activity.retryPending} 个目标 · 采集进程最近上报：
        <time dateTime={activity.updatedAt}>{new Date(activity.updatedAt).toLocaleString('zh-CN', { hour12: false })}</time></p>
      : <p className="muted">暂无阶段和重试进度信息</p>)}
    {failures.length > 0 && <p className="muted">失败尝试（按次数）：{failures.join(' · ')}</p>}
    {(job.loginFailedTargets ?? 0) > 0 && <p className="muted">归类为登录失败的目标：{job.loginFailedTargets} 个</p>}
    <p className="muted">山头 {job.minSid}—{job.maxSid} · 并发上限 {job.concurrency} · {formatDate(job.createdAt, true)}</p>
    {job.error && <p className="muted">{REASONS[job.error] || '查询未完整成功，失败目标的战力留空'}</p>}
    {(job.failed > 0 || (job.unfinished ?? 0) > 0) && <p className="muted">失败和未完成的目标保留在 CSV 中，战力留空。</p>}
  </div>
}

export function AdminLatestPowerPanel() {
  const [summary, setSummary] = useState<LatestPowerSummary | null>(null)
  const [range, setRange] = useState<MountainRangeValue | null>(null)
  const [concurrency, setConcurrency] = useState(String(DEFAULT_LATEST_POWER_CONCURRENCY))
  const [preview, setPreview] = useState<(LatestPowerPreview & { key: string }) | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState('')
  const [starting, setStarting] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const mounted = useRef(false)
  const pendingStart = useRef(false)
  const contextGeneration = useRef(0)
  const startController = useRef<AbortController | null>(null)
  const rangeKey = range ? `${range.minSid}-${range.maxSid}` : ''
  const previewReady = preview?.key === rangeKey
  const concurrencyValue = Number(concurrency)
  const concurrencyValid = Number.isSafeInteger(concurrencyValue) && concurrencyValue >= 1
  const activeId = summary?.jobs.find(job => job.status === 'running')?.id
  const currentJob = summary?.jobs.find(job => job.id === selected) ?? summary?.jobs[0]

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; startController.current?.abort() }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    const generation = ++contextGeneration.current
    void fetchLatestPowerSummary(controller.signal).then(next => {
      if (controller.signal.aborted || generation !== contextGeneration.current) return
      setSummary(next); setError('')
      setRange(current => current && current.minSid >= next.mountains.minSid && current.maxSid <= next.mountains.maxSid
        ? current : { minSid: next.mountains.minSid, maxSid: next.mountains.maxSid })
      setSelected(current => current ?? next.jobs[0]?.id ?? null)
    }).catch(e => { if (!controller.signal.aborted && generation === contextGeneration.current) setError(e instanceof Error ? e.message : '加载失败') })
    return () => controller.abort()
  }, [refreshVersion])
  useEffect(() => {
    if (!range) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void fetchLatestPowerPreview(range, controller.signal).then(next => {
        if (!controller.signal.aborted) { setPreview({ ...next, key: rangeKey }); setError('') }
      }).catch(e => { if (!controller.signal.aborted) { setPreview(null); setError(e instanceof Error ? e.message : '预览失败') } })
    }, 150)
    return () => { clearTimeout(timer); controller.abort() }
  }, [range, rangeKey, refreshVersion])
  useEffect(() => {
    if (!activeId) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let failures = 0
    const poll = async () => {
      let finished = false
      try {
        const job = await fetchLatestPowerJob(activeId, controller.signal)
        if (controller.signal.aborted) return
        setSummary(current => current ? { ...current, jobs: current.jobs.map(row => row.id === job.id ? job : row) } : current)
        failures = 0; setPollError(''); finished = job.status !== 'running'
      } catch {
        if (!controller.signal.aborted) { failures++; setPollError('暂时无法读取进度，后台任务可能仍在执行；正在重试，不会重复启动。') }
      } finally {
        if (!controller.signal.aborted && !finished) timer = setTimeout(() => void poll(), Math.min(10_000, 2000 * (failures + 1)))
      }
    }
    void poll()
    return () => { controller.abort(); if (timer) clearTimeout(timer) }
  }, [activeId, refreshVersion])

  async function start() {
    if (pendingStart.current || activeId || !range || !previewReady || !preview?.total || !concurrencyValid) return
    pendingStart.current = true; setStarting(true); setError('')
    ++contextGeneration.current
    const controller = new AbortController(); startController.current = controller
    try {
      const { job } = await startLatestPower({ ...range, concurrency: concurrencyValue }, controller.signal)
      if (controller.signal.aborted || !mounted.current) return
      setSelected(job.id)
      setSummary(current => current ? { ...current, jobs: [job, ...current.jobs.filter(row => row.id !== job.id)] } : current)
    } catch (e) {
      if (mounted.current && !controller.signal.aborted) {
        setError(e instanceof Error ? e.message : '启动失败')
        // An interrupted POST response does not imply that the server job failed.
        setRefreshVersion(current => current + 1)
      }
    } finally { pendingStart.current = false; if (mounted.current) setStarting(false) }
  }
  async function download() {
    if (!currentJob?.csvReady || downloading) return
    setDownloading(true)
    try { await downloadLatestPower(currentJob.id) }
    catch (e) { if (mounted.current) setError(e instanceof Error ? e.message : '下载失败') }
    finally { if (mounted.current) setDownloading(false) }
  }
  return <section className="section guixu-admin-panel">
    <div className="toolbar"><div><h2>最新战力下载</h2></div>
      <button className="btn btn-ghost" disabled={starting} onClick={() => setRefreshVersion(current => current + 1)}><RefreshCw size={15} />刷新任务</button></div>
    {error && <p className="error" role="alert">{error}</p>}
    {pollError && <p role="status">{pollError}</p>}
    <div className="card guixu-collection-card">
      {summary && range && <MountainRangeFilter catalog={summary.mountains} value={range} onChange={setRange}
        onReset={() => setRange({ minSid: summary.mountains.minSid, maxSid: summary.mountains.maxSid })} disabled={starting} />}
      <label className="field"><span>并发数</span><input className="input" type="number" aria-label="并发数" min={1} max={Number.MAX_SAFE_INTEGER} step={1}
        value={concurrency} onChange={event => setConcurrency(event.currentTarget.value)} disabled={starting || !!activeId} /></label>
      {!concurrencyValid && <p className="error" role="alert">并发数必须为正整数</p>}
      <button className="btn btn-primary" disabled={starting || !!activeId || !previewReady || !preview?.total || !concurrencyValid} onClick={() => void start()}>
        <Play size={15} />{starting ? '正在创建任务…' : activeId ? '已有战力任务执行中' : '获取最新战力'}</button>
    </div>
    {currentJob && <LatestPowerJobCard job={currentJob} downloading={downloading} onDownload={() => void download()} />}
    <div className="card guixu-history-card"><h3>最近任务</h3>{!summary ? <p role="status">加载中…</p> : !summary.jobs.length ? <p className="muted">暂无任务</p>
      : <div className="guixu-job-history">{summary.jobs.map(job => <button className="btn btn-ghost" key={job.id} onClick={() => setSelected(job.id)} aria-pressed={currentJob?.id === job.id}>
        {formatDate(job.createdAt, true)} · 山头 {job.minSid}—{job.maxSid} · {STATUS[job.status]} · {job.completed}/{job.total}
      </button>)}</div>}</div>
  </section>
}
