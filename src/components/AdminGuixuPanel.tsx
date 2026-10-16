import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Download, Play, RefreshCw } from 'lucide-react'
import {
  canDownloadGuixu, downloadGuixuWorkbook, fetchGuixuAccounts, fetchGuixuJob,
  fetchGuixuSummary, filterGuixuAccounts, startGuixuCollection,
  type GuixuJob, type GuixuSummary,
} from '../localData/guixu'
import type { JiuyouAccountOption } from '../localData/types'
import { formatDate, formatNumber, formatPower } from '../utils/format'
import { loginDiagnosticLines, wssVerificationText } from '../localData/loginDiagnostics'

const STATUS_LABELS = { running: '采集中', success: '已完成', partial: '未完整', error: '失败' }
const STAGE_LABELS = {
  queued: '等待启动', login: '连接账号', discover: '读取分组', members: '采集妖盟成员',
  revive: '采集复活数据', export: '生成表格', done: '完成', error: '已停止',
}

export function GuixuJobCard({ job, downloading = false, onDownload }: {
  job: GuixuJob; downloading?: boolean; onDownload: () => void
}) {
  return <div className="card guixu-job-card">
    <div className="toolbar">
      <div><strong>{STATUS_LABELS[job.status]}</strong><span className="muted"> · {STAGE_LABELS[job.stage]}</span></div>
      <button className="btn btn-primary" disabled={!canDownloadGuixu(job) || downloading} onClick={onDownload}>
        <Download size={15} />{downloading ? '下载中…' : '下载 16 妖盟表格'}
      </button>
    </div>
    <p role="status">{job.message}</p>
    {job.loginDiagnostics && <details className="admin-account-login-diagnostics">
      <summary>分阶段登录诊断 · {wssVerificationText(job.loginDiagnostics)}</summary>
      {loginDiagnosticLines(job.loginDiagnostics).map(entry => <small key={entry.phase}>
        {entry.label}：{entry.text}{entry.code != null ? ` · 返回码 ${entry.code}` : ''}
        {entry.httpStatus != null ? ` · HTTP ${entry.httpStatus}` : ''} · {formatDate(entry.at, true)}
      </small>)}
    </details>}
    {job.status === 'running' && <progress aria-label="归墟采集进度" max={100} value={job.progress.percent} />}
    <div className="guixu-job-stats">
      <span>妖盟 <strong>{job.collectedAllianceCount}/{job.allianceCount || 16}</strong></span>
      <span>成员 <strong>{formatNumber(job.memberCount)}</strong></span>
      {job.groupId && <span>分组 <strong>{job.groupId}</strong></span>}
      {job.optionalFailedCount > 0 && <span>复活数据缺失 <strong>{job.optionalFailedCount}</strong></span>}
    </div>
    {job.allianceSummaries.length > 0 && <div className="guixu-summary-table-wrap">
      <table className="guixu-summary-table">
        <thead><tr><th>排名</th><th>妖盟</th><th>成员</th><th>总战力</th></tr></thead>
        <tbody>{job.allianceSummaries.map(row => <tr key={row.unionId}>
          <td>{row.rank}</td><td>{row.name}</td><td>{row.memberCount}</td><td>{formatPower(row.totalPower)}</td>
        </tr>)}</tbody>
      </table>
    </div>}
  </div>
}

export function AdminGuixuPanel() {
  const [summary, setSummary] = useState<GuixuSummary | null>(null)
  const [accounts, setAccounts] = useState<JiuyouAccountOption[]>([])
  const [source, setSource] = useState<'pool' | 'mumu'>('pool')
  const [accountId, setAccountId] = useState('')
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [starting, setStarting] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pollVersion, setPollVersion] = useState(0)
  const mounted = useRef(false)
  const refreshVersion = useRef(0)
  const startPending = useRef(false)
  const selectedJob = summary?.jobs.find(job => job.id === selectedId) || null
  const filteredAccounts = useMemo(() => filterGuixuAccounts(accounts, query), [accounts, query])
  const busy = starting || Boolean(summary?.activeJobId)
  const ready = source === 'mumu' ? summary?.localMumuAvailable === true : accounts.some(row => row.accountId === accountId && row.ready)

  const refresh = useCallback(async (signal?: AbortSignal) => {
    const version = ++refreshVersion.current
    setLoading(true)
    try {
      const [nextSummary, catalog] = await Promise.all([fetchGuixuSummary(signal), fetchGuixuAccounts(signal)])
      if (!mounted.current || signal?.aborted || version !== refreshVersion.current) return
      setSummary(nextSummary)
      setAccounts(catalog.rows)
      setSelectedId(current => nextSummary.activeJobId || (nextSummary.jobs.some(job => job.id === current) ? current : nextSummary.jobs[0]?.id || null))
      setAccountId(current => catalog.rows.some(row => row.accountId === current && row.ready) ? current : catalog.rows.find(row => row.ready)?.accountId || '')
      setError(null)
      setPollVersion(current => current + 1)
    } catch (e) {
      if (mounted.current && !signal?.aborted && version === refreshVersion.current) setError(e instanceof Error ? e.message : '加载归墟管理失败')
    } finally {
      if (mounted.current && version === refreshVersion.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    mounted.current = true
    const controller = new AbortController()
    void refresh(controller.signal)
    return () => { mounted.current = false; controller.abort(); refreshVersion.current += 1 }
  }, [refresh])

  useEffect(() => {
    const jobId = summary?.activeJobId
    if (!jobId) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    let consecutiveFailures = 0
    const poll = async () => {
      let finished = false
      try {
        const job = await fetchGuixuJob(jobId, controller.signal)
        if (controller.signal.aborted) return
        consecutiveFailures = 0
        finished = job.status !== 'running'
        setSummary(current => current ? {
          ...current, activeJobId: finished ? null : job.id,
          jobs: [job, ...current.jobs.filter(row => row.id !== job.id)],
        } : current)
        setError(null)
      } catch (e) {
        if (!controller.signal.aborted) {
          consecutiveFailures += 1
          finished = consecutiveFailures >= 3
          const message = e instanceof Error ? e.message : '读取归墟任务失败'
          setError(finished ? `${message}；请点击刷新重试` : message)
        }
      } finally {
        if (!controller.signal.aborted && !finished) timer = setTimeout(() => void poll(), 2000)
      }
    }
    void poll()
    return () => { controller.abort(); if (timer) clearTimeout(timer) }
  }, [summary?.activeJobId, pollVersion])

  async function start() {
    if (startPending.current || busy || !ready || !summary) return
    startPending.current = true
    setStarting(true)
    setError(null)
    ++refreshVersion.current
    try {
      const result = await startGuixuCollection(source === 'mumu' ? { source: 'mumu' } : { source: 'pool', accountId })
      const job = await fetchGuixuJob(result.jobId)
      if (!mounted.current) return
      setSelectedId(job.id)
      setSummary(current => current ? { ...current, activeJobId: job.status === 'running' ? job.id : null, jobs: [job, ...current.jobs.filter(row => row.id !== job.id)] } : current)
    } catch (e) {
      if (mounted.current) {
        const message = e instanceof Error ? e.message : '归墟采集启动失败'
        // A failed status fetch does not cancel the server job; recover it from the summary.
        await refresh()
        if (mounted.current) setError(message)
      }
    } finally {
      startPending.current = false
      if (mounted.current) { setStarting(false); setLoading(false) }
    }
  }

  async function download() {
    if (!canDownloadGuixu(selectedJob) || !selectedJob || downloading) return
    setDownloading(true)
    setError(null)
    try { await downloadGuixuWorkbook(selectedJob.id) }
    catch (e) { if (mounted.current) setError(e instanceof Error ? e.message : '下载失败') }
    finally { if (mounted.current) setDownloading(false) }
  }

  return <section className="section guixu-admin-panel">
    <div className="toolbar">
      <div><h2>归墟战场管理</h2><p className="muted">采集当前分组，生成汇总及 16 妖盟成员表。</p></div>
      <button className="btn btn-ghost" disabled={loading || starting} onClick={() => void refresh()}><RefreshCw size={15} />刷新</button>
    </div>
    {error && <div className="error" role="alert">{error}</div>}
    <div className="card guixu-collection-card">
      <div className="guixu-source-selector" role="group" aria-label="归墟采集来源">
        <button className={`btn ${source === 'pool' ? 'btn-primary' : 'btn-ghost'}`} aria-pressed={source === 'pool'} disabled={busy || loading} onClick={() => setSource('pool')}>账号池</button>
        <button className={`btn ${source === 'mumu' ? 'btn-primary' : 'btn-ghost'}`} aria-pressed={source === 'mumu'} disabled={busy || loading || !summary?.localMumuAvailable} onClick={() => setSource('mumu')}>本地 MuMu</button>
      </div>
      {source === 'pool' ? <div className="guixu-account-controls">
        <input aria-label="搜索归墟采集账号" placeholder="搜索账号 / 山头" value={query} onChange={e => setQuery(e.target.value)} disabled={busy} />
        <select aria-label="归墟采集账号" value={accountId} onChange={e => setAccountId(e.target.value)} disabled={busy || loading}>
          <option value="">选择采集账号</option>
          {accounts.filter(row => filteredAccounts.includes(row) || row.accountId === accountId).map(row => <option key={row.accountId} value={row.accountId} disabled={!row.ready}>
            {row.label}{row.mountainName ? ` · ${row.mountainName}` : ''}{row.ready ? '' : ' · 暂不可用'}
          </option>)}
        </select>
      </div> : <p className="muted">使用本机 MuMu 当前已登录账号。</p>}
      {!summary?.localMumuAvailable && !loading && <p className="muted">MuMu 采集仅在本机管理页可用。</p>}
      <button className="btn btn-primary" disabled={loading || busy || !ready} onClick={() => void start()}><Play size={15} />{busy ? '采集中…' : '开始采集'}</button>
    </div>
    {selectedJob && <GuixuJobCard job={selectedJob} downloading={downloading} onDownload={() => void download()} />}
    <div className="card guixu-history-card">
      <h3>最近任务</h3>
      {loading && !summary ? <p role="status">加载中…</p> : !summary?.jobs.length ? <p className="muted">暂无采集任务</p> : <div className="guixu-job-history">
        {summary.jobs.map(job => <button key={job.id} className={`btn ${selectedId === job.id ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setSelectedId(job.id)}>
          {formatDate(job.createdAt)} · {job.source === 'mumu' ? 'MuMu' : '账号池'} · {STATUS_LABELS[job.status]} · {job.collectedAllianceCount}/16
        </button>)}
      </div>}
    </div>
  </section>
}
