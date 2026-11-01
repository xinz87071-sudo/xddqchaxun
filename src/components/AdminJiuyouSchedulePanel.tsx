import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchJiuyouSchedule, updateJiuyouSchedule, fetchJiuyouCaptureJob, fetchCollectionJob, refreshLoginMaterialCrossAccount } from '../localData/client'
import { startJiuyouScopeRun } from '../localData/jiuyouScheduleClient'
import { loginServerCandidates } from '../localData/loginGateway'
import { AdminJiuyouTaskCard } from './AdminJiuyouTaskCard'
import '../styles/jiuyouWorkbench.css'
import type {
  JiuyouAccountOption,
  JiuyouHalf,
  JiuyouScheduleAccount,
  JiuyouScheduleConfig,
  JiuyouScheduleView,
  JiuyouCaptureJob,
} from '../localData/types'
import { JIUYOU_ZONE_COUNT } from '../../shared/jiuyouMapping'

export interface JiuyouScheduleRow {
  id: string
  zone: number
  half: JiuyouHalf
  accountId: string
}

export const JIUYOU_SCHEDULE_HALVES: JiuyouHalf[] = ['upper', 'lower', 'final']

export function formatJiuyouScheduleScope(zone: number, half: JiuyouHalf) {
  return `${zone}:${half}`
}

export function formatJiuyouScheduleScopeLabel(zone: number, half: JiuyouHalf) {
  const label = half === 'upper' ? '上半区' : half === 'lower' ? '下半区' : '决赛'
  return `第 ${zone} 战区 · ${label}`
}

export function validateJiuyouScheduleRows(rows: JiuyouScheduleRow[]) {
  const scopes = new Set<string>()
  for (const row of rows) {
    if (!Number.isInteger(row.zone) || row.zone < 1 || row.zone > JIUYOU_ZONE_COUNT) {
      throw new Error(`战区编号必须是 1-${JIUYOU_ZONE_COUNT} 的整数`)
    }
    const scope = formatJiuyouScheduleScope(row.zone, row.half)
    if (scopes.has(scope)) throw new Error(`范围不能重复：${formatJiuyouScheduleScopeLabel(row.zone, row.half)}`)
    scopes.add(scope)
    if (!row.accountId.trim()) throw new Error(`${formatJiuyouScheduleScopeLabel(row.zone, row.half)}尚未选择账号`)
  }
  return [] as never[]
}

export function filterJiuyouScheduleAccounts(
  accounts: JiuyouAccountOption[],
  query: string,
  selectedAccountIds: ReadonlySet<string> = new Set(),
) {
  const normalized = query.trim().toLocaleLowerCase()
  return accounts.filter((account) => {
    if (selectedAccountIds.has(account.accountId)) return true
    if (!normalized) return true
    return [
      account.accountId,
      account.label,
      account.crossServerName,
      account.maskedAccount,
      account.mountainName || '',
    ].some((value) => value.toLocaleLowerCase().includes(normalized))
  })
}

/**
 * Server search can match the private, unmasked account value. Do not run the
 * query through the masked client fields again, or a valid server result may
 * disappear from the selector. Selected values are always retained locally.
 */
export function filterVisibleJiuyouScheduleAccounts(
  accounts: JiuyouAccountOption[],
  query: string,
  selectedAccountIds: ReadonlySet<string>,
  serverMatchedAccountIds: ReadonlySet<string>,
) {
  if (!query.trim()) return accounts
  return accounts.filter((account) => selectedAccountIds.has(account.accountId) || serverMatchedAccountIds.has(account.accountId))
}

function scheduleRowsFromConfig(config: JiuyouScheduleConfig): JiuyouScheduleRow[] {
  return Object.entries(config.primaryAccounts || {}).flatMap(([scope, accountId], index) => {
    const match = scope.match(/^([1-9]\d?):(upper|lower|final)$/)
    if (!match) return []
    return [{
      id: `saved-${index}-${scope}`,
      zone: Number(match[1]),
      half: match[2] as JiuyouHalf,
      accountId: String(accountId || ''),
    }]
  })
}

function scheduleConfigFromRows(config: JiuyouScheduleConfig, rows: JiuyouScheduleRow[]): JiuyouScheduleConfig {
  const primaryAccounts: Record<string, string> = {}
  for (const row of rows) {
    primaryAccounts[formatJiuyouScheduleScope(row.zone, row.half)] = row.accountId.trim()
  }
  return {
    ...config,
    scheduleMode: 'manual',
    // Keep the legacy fields in the payload for older scheduler versions.
    discoveryDay: config.discoveryDay || 1,
    discoveryTime: config.discoveryTime || '00:00',
    collectionWeekdays: config.collectionWeekdays?.length ? config.collectionWeekdays : [1],
    collectionTime: config.collectionTime || '00:00',
    collectionAt: config.collectionAt || '',
    primaryAccounts,
  }
}

function accountOptionFromSchedule(account: JiuyouScheduleAccount): JiuyouAccountOption {
  return {
    accountId: account.accountId,
    label: account.label || account.crossServerName || account.accountId,
    crossServerName: account.crossServerName || account.label || account.accountId,
    regionId: account.regionId ?? null,
    maskedAccount: account.maskedAccount || account.accountId,
    mountainName: account.mountainName || null,
    ready: account.ready !== false && !account.disabled,
    lastVerifiedAt: null,
    captureCount: 0,
    lastCaptureAt: null,
  }
}

function mergeScheduleAccounts(
  current: JiuyouScheduleAccount[],
  incoming: JiuyouScheduleAccount[],
) {
  const merged = new Map(current.map((account) => [account.accountId, account]))
  for (const account of incoming) merged.set(account.accountId, account)
  return [...merged.values()]
}

function emptyScheduleAccount(accountId: string): JiuyouScheduleAccount {
  return {
    accountId,
    label: accountId,
    maskedAccount: accountId,
    mountainName: null,
    scopeKey: null,
    status: 'saved',
    disabled: false,
    primaryScopes: [],
  }
}

function firstUnusedScope(rows: JiuyouScheduleRow[]) {
  const used = new Set(rows.map((row) => formatJiuyouScheduleScope(row.zone, row.half)))
  for (let zone = 1; zone <= JIUYOU_ZONE_COUNT; zone += 1) {
    for (const half of JIUYOU_SCHEDULE_HALVES) {
      const scope = formatJiuyouScheduleScope(zone, half)
      if (!used.has(scope)) return { zone, half }
    }
  }
  return null
}

function accountOptionLabel(account: JiuyouAccountOption) {
  const mountain = account.mountainName || account.label || account.crossServerName || '未命名山头'
  const accountText = account.maskedAccount ? ` · ${account.maskedAccount}` : ''
  return `${mountain}${accountText}`
}

export function AdminJiuyouSchedulePanel() {
  const [view, setView] = useState<JiuyouScheduleView | null>(null)
  const [config, setConfig] = useState<JiuyouScheduleConfig | null>(null)
  const [rows, setRows] = useState<JiuyouScheduleRow[]>([])
  const [accountOptions, setAccountOptions] = useState<JiuyouScheduleAccount[]>([])
  const [serverMatchedAccountIds, setServerMatchedAccountIds] = useState<string[]>([])
  const [accountQuery, setAccountQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [accountsLoading, setAccountsLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [starting, setStarting] = useState(false)
  const [jobs, setJobs] = useState<JiuyouCaptureJob[]>([])
  const runAccounts = useRef(new Map<string, string[]>())
  const job = jobs.at(-1) || null
  function setJob(next: JiuyouCaptureJob | null) {
    if (!next) return
    setJobs(current => current.some(row => row.id === next.id)
      ? current.map(row => row.id === next.id ? next : row) : [...current, next])
  }
  const [refreshJobs, setRefreshJobs] = useState<Array<{ accountId: string; jobId: string }>>([])
  const [serverSelection, setServerSelection] = useState<{ accountId: string; jobId: string; candidates: number[]; chosen: string } | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const requestSequence = useRef(0)

  async function loadInitial() {
    setLoading(true)
    setError(null)
    try {
      const result = await fetchJiuyouSchedule()
      setView(result)
      setConfig(result.config)
      setRows(scheduleRowsFromConfig(result.config))
      setAccountOptions(result.accounts)
      setServerMatchedAccountIds(result.accounts.map((account) => account.accountId))
      setJob(result.lastRun || null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '加载九幽自动采集计划失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadInitial()
  }, [])

  const activeJobIdsKey = jobs.filter(row => row.status === 'queued' || row.status === 'running').map(row => row.id).sort().join(',')
  const actionBusy = busy || starting
  const runningAccounts = new Set(jobs.filter(run => ["queued", "running"].includes(run.status)).flatMap(run => runAccounts.current.get(run.id) || []))

  useEffect(() => {
    if (!activeJobIdsKey) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      await Promise.all(activeJobIdsKey.split(',').map(async id => {
        try {
          const next = await fetchJiuyouCaptureJob(id)
          if (!cancelled) setJob(next)
        } catch (reason) {
          if (!cancelled) setError(reason instanceof Error ? reason.message : '读取任务状态失败，稍后自动重试')
        }
      }))
      if (!cancelled) timer = setTimeout(() => void poll(), 2000)
    }
    void poll()
    return () => { cancelled = true; if (timer) clearTimeout(timer) }
  }, [activeJobIdsKey])

  useEffect(() => {
    if (!refreshJobs.length) return
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const pollOne = async (refreshJob: { accountId: string; jobId: string }) => {
      try {
        const status = await fetchCollectionJob(refreshJob.jobId)
        if (cancelled) return
        if (status.status !== 'running') {
          if (status.status === 'success') setMessage('登录 JSON 已刷新，正在更新账号信息…')
          else {
            setError(status.message || 'JSON 刷新失败，请检查账号诊断')
            const candidates = loginServerCandidates(status.serverCandidates)
            if (status.errorCode === 'server_selection_required' && candidates.length) {
              setServerSelection({ ...refreshJob, candidates, chosen: '' })
            }
          }
          // Refresh metadata only: never discard the user's unsaved group edits.
          // Keep this effect alive until the delayed metadata request settles.
          try {
            const latest = await fetchJiuyouSchedule()
            if (!cancelled) {
              requestSequence.current += 1
              setAccountsLoading(false)
              setAccountOptions(current => mergeScheduleAccounts(current, latest.accounts))
              if (status.status === 'success') setMessage('登录 JSON 已刷新，账号信息已更新')
            }
          } catch {
            if (!cancelled && status.status === 'success') setMessage('登录 JSON 已刷新；账号信息暂未更新，请稍后重新加载页面')
          } finally {
            if (!cancelled) setRefreshJobs(current => current.filter(row => row.jobId !== refreshJob.jobId))
          }
          return
        }
      } catch (reason) {
        if (!cancelled) setError(reason instanceof Error ? reason.message : '读取刷新任务失败，稍后自动重试')
      }
    }
    const poll = async () => {
      await Promise.all(refreshJobs.map(pollOne))
      if (!cancelled) timer = setTimeout(() => void poll(), 2000)
    }
    void poll()
    return () => { cancelled = true; if (timer) clearTimeout(timer) }
  }, [refreshJobs])

  async function refreshAccount(accountId: string, selection?: { serverId: number; selectionJobId: string }) {
    if (actionBusy || runningAccounts.has(accountId) || refreshJobs.some(row => row.accountId === accountId)) return
    if (selection && !window.confirm(`选择区服 ${selection.serverId} 将发起一次新的登录尝试，是否继续？`)) return
    setStarting(true); setError(null); setMessage(null)
    try {
      const result = await refreshLoginMaterialCrossAccount(accountId, selection)
      setRefreshJobs(current => [...current, { accountId, jobId: result.jobId }])
      setServerSelection(null)
    } catch (reason) { setError(reason instanceof Error ? reason.message : '刷新登录 JSON 失败') }
    finally { setStarting(false) }
  }

  async function startRows(selectedRows: JiuyouScheduleRow[]) {
    if (actionBusy || !config) return
    setStarting(true); setError(null); setMessage(null)
    try {
      validateJiuyouScheduleRows(selectedRows)
      if (!selectedRows.length) throw new Error('请先添加分组并选择账号')
      const assignments = Object.fromEntries(selectedRows.map(row => [formatJiuyouScheduleScope(row.zone, row.half), row.accountId]))
      const result = await startJiuyouScopeRun(assignments, config.refreshLogin)
      runAccounts.current.set(result.jobId, selectedRows.map(row => row.accountId))
      setJob({ id: result.jobId, type: 'jiuyou-all-group-capture', status: 'queued',
        createdAt: new Date().toISOString(), finishedAt: null, message: '任务已提交，正在启动各组', progress: 0 })
      setMessage('任务已启动；不同账号并发，同一账号的分组依次执行')
    } catch (reason) { setError(reason instanceof Error ? reason.message : '启动分组失败') }
    finally { setStarting(false) }
  }

  useEffect(() => {
    if (loading) return undefined
    const sequence = ++requestSequence.current
    const timer = window.setTimeout(() => {
      setAccountsLoading(true)
      void fetchJiuyouSchedule(accountQuery).then((result) => {
        if (sequence !== requestSequence.current) return
        setAccountOptions((current) => mergeScheduleAccounts(current, result.accounts))
        setServerMatchedAccountIds(result.accounts.map((account) => account.accountId))
      }).catch((reason) => {
        if (sequence !== requestSequence.current) return
        setError(reason instanceof Error ? reason.message : '检索九幽账号失败')
      }).finally(() => {
        if (sequence === requestSequence.current) setAccountsLoading(false)
      })
    }, 260)
    return () => { window.clearTimeout(timer); if (requestSequence.current === sequence) requestSequence.current += 1 }
  }, [accountQuery, loading])

  const selectedAccountIds = useMemo(
    () => new Set(rows.map((row) => row.accountId).filter(Boolean)),
    [rows],
  )

  const mergedAccountOptions = useMemo(() => {
    const byId = new Map(accountOptions.map((account) => [account.accountId, account]))
    for (const accountId of selectedAccountIds) {
      if (!byId.has(accountId)) byId.set(accountId, emptyScheduleAccount(accountId))
    }
    return [...byId.values()]
  }, [accountOptions, selectedAccountIds])

  const visibleAccounts = useMemo(() => {
    const options = mergedAccountOptions.map(accountOptionFromSchedule)
    return filterVisibleJiuyouScheduleAccounts(
      options,
      accountQuery,
      selectedAccountIds,
      new Set(serverMatchedAccountIds),
    )
  }, [accountQuery, mergedAccountOptions, selectedAccountIds, serverMatchedAccountIds])

  function addRow() {
    const next = firstUnusedScope(rows)
    if (!next) {
      setError('最多配置 99 个战区的上半区、下半区和决赛')
      return
    }
    setError(null)
    setRows((current) => [...current, {
      id: `new-${Date.now()}-${current.length}`,
      zone: next.zone,
      half: next.half,
      accountId: '',
    }])
  }

  function updateRow(id: string, patch: Partial<JiuyouScheduleRow>) {
    setRows((current) => current.map((row) => row.id === id ? { ...row, ...patch } : row))
  }

  function removeRow(id: string) {
    setRows((current) => current.filter((row) => row.id !== id))
  }

  async function save(enabledOverride?: boolean) {
    if (!config) return
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      validateJiuyouScheduleRows(rows)
      const nextConfig = scheduleConfigFromRows(config, rows)
      if (enabledOverride !== undefined) nextConfig.enabled = enabledOverride
      const result = await updateJiuyouSchedule(nextConfig)
      setView(result)
      setConfig(result.config)
      setRows(scheduleRowsFromConfig(result.config))
      setAccountOptions((current) => mergeScheduleAccounts(current, result.accounts))
      setMessage('九幽自动采集计划已保存')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存九幽自动采集计划失败')
    } finally {
      setBusy(false)
    }
  }

  if (loading) {
    return (
      <section className="section jiuyou-schedule-panel" aria-labelledby="jiuyou-schedule-title">
        <p className="hint">九幽自动采集计划加载中…</p>
      </section>
    )
  }

  if (!config || !view) {
    return (
      <section className="section jiuyou-schedule-panel" aria-labelledby="jiuyou-schedule-title">
        <div className="toolbar">
          <div>
            <h3 id="jiuyou-schedule-title">九幽采集工作台</h3>
            <p className="error" role="alert">{error || '九幽自动采集计划暂时无法加载'}</p>
          </div>
          <button type="button" className="btn" onClick={() => void loadInitial()}>重新加载</button>
        </div>
      </section>
    )
  }

  const accountById = new Map(mergedAccountOptions.map(account => [account.accountId, account]))
  const resultByScope = new Map(jobs.flatMap(run => (run.accounts || []).filter(result => result.scopeKey).map(result => [result.scopeKey!, result] as const)))
  const jobByScope = new Map(jobs.flatMap(run => (run.accounts || []).filter(result => result.scopeKey).map(result => [result.scopeKey!, run.id] as const)))
  const summary = { total: rows.length, ready: rows.filter(row => accountById.get(row.accountId)?.hasLoginMaterial).length,
    running: [...resultByScope.values()].filter(row => row.status === 'running').length,
    completed: [...resultByScope.values()].filter(row => !['queued', 'running'].includes(row.status)).length }

  return (
    <section className="section jiuyou-workbench" aria-labelledby="jiuyou-schedule-title">
      <header className="jiuyou-workbench__header">
        <div><h3 id="jiuyou-schedule-title">九幽采集工作台</h3>
          <p>按战区配置采集账号，一键并发启动。各组独立跟踪进度，同一账号依次执行。</p></div>
        {rows.length > 0 && <button type="button" className="btn" disabled={actionBusy} onClick={() => void startRows(rows)}>
          {starting ? '正在启动…' : '立即启动全部'}
        </button>}
      </header>
      <div className="jiuyou-workbench__summary" aria-label="分组运行概览">
        <span><strong>{summary.total}</strong>配置分组</span><span><strong>{summary.ready}</strong>已有 JSON</span>
        <span><strong>{summary.running}</strong>采集中</span><span><strong>{summary.completed}</strong>本批已处理</span>
      </div>
      {job && <div className="hint" role="status">{job.message}
        {job.accountFailed ? ` · 失败 ${job.accountFailed} 组` : ''}{job.accountSkipped ? ` · 跳过 ${job.accountSkipped} 组` : ''}</div>}
      {message && <p className="hint" role="status">{message}</p>}
      {error && <p className="error" role="alert">{error}</p>}

      <details className="jiuyou-workbench__settings">
        <summary>定时计划与采集选项<small>{config.enabled ? '定时已启用' : '定时未启用'} · 时间均为北京时间</small></summary>
        <div className="jiuyou-schedule-settings">
          <label><span>启用定时计划</span><input type="checkbox" checked={config.enabled} disabled={actionBusy}
            onChange={event => setConfig(current => current ? { ...current, enabled: event.target.checked } : current)} /></label>
          <label className="jiuyou-schedule-settings__datetime"><span>采集日期时间（北京时间）</span>
            <input type="datetime-local" value={config.collectionAt || ''} disabled={actionBusy}
              onChange={event => setConfig(current => current ? { ...current, collectionAt: event.target.value } : current)} />
            <small>一次性执行已保存的全部分组；立即启动不需要启用定时。</small></label>
        </div>
        <label className="hint"><input type="checkbox" checked={config.refreshLogin} disabled={actionBusy}
          onChange={event => setConfig(current => current ? { ...current, refreshLogin: event.target.checked } : current)} /> 启动采集时刷新登录 JSON（未选中则使用已有 JSON）</label>
        <div className="jiuyou-task-card__actions">
          <button type="button" className="btn btn-secondary" disabled={actionBusy} onClick={() => void save()}>{busy ? '保存中…' : '保存计划'}</button>
          <button type="button" className="btn btn-ghost" disabled={actionBusy || !config.enabled} onClick={() => void save(false)}>停用计划</button>
        </div>
      </details>

      {rows.length > 0 && <div className="jiuyou-workbench__toolbar">
        <label className="jiuyou-workbench__search"><span>查找可选账号</span><input type="search" value={accountQuery}
          placeholder="账号、山头或跨服名称" onChange={event => setAccountQuery(event.target.value)} /></label>
        {accountsLoading && <span className="hint" role="status">检索中…</span>}
        <button type="button" className="btn btn-secondary" disabled={actionBusy} onClick={addRow}>添加分组</button>
      </div>}
      {serverSelection && <div className="jiuyou-workbench__selection" role="alert">
        <label>请选择角色区服 <select value={serverSelection.chosen} onChange={event => setServerSelection(current => current ? { ...current, chosen: event.target.value } : current)}>
          <option value="">请选择</option>{serverSelection.candidates.map(sid => <option value={sid} key={sid}>{sid}</option>)}</select></label>
        <button type="button" className="btn btn-secondary" disabled={actionBusy || !serverSelection.chosen}
          onClick={() => void refreshAccount(serverSelection.accountId, { serverId: Number(serverSelection.chosen), selectionJobId: serverSelection.jobId })}>确认区服并刷新</button>
      </div>}
      {!rows.length && <div className="jiuyou-workbench__empty"><strong>添加第一组采集任务</strong><p>选择战区、范围和账号，即可刷新 JSON 或立即采集。</p>
        <button type="button" className="btn" onClick={addRow}>添加第一个分组</button></div>}
      <div className="jiuyou-workbench__grid" aria-label="九幽战区配置">
        {rows.map(row => <AdminJiuyouTaskCard key={row.id} scopeLabel={formatJiuyouScheduleScopeLabel(row.zone, row.half)}
          account={row.accountId ? accountById.get(row.accountId) : undefined}
          result={resultByScope.get(formatJiuyouScheduleScope(row.zone, row.half))} jobId={jobByScope.get(formatJiuyouScheduleScope(row.zone, row.half))}
          busy={actionBusy || runningAccounts.has(row.accountId) || refreshJobs.some(job => job.accountId === row.accountId)} refreshing={refreshJobs.some(job => job.accountId === row.accountId)}
          onRefresh={() => void refreshAccount(row.accountId)} onStart={() => void startRows([row])}>
          <fieldset className="jiuyou-task-card__editor" disabled={actionBusy}>
            <label><span>战区</span><select value={row.zone} onChange={event => updateRow(row.id, { zone: Number(event.target.value) })}>
              {Array.from({ length: JIUYOU_ZONE_COUNT }, (_, i) => i + 1).map(zone => <option key={zone} value={zone}>第 {zone} 战区</option>)}</select></label>
            <label><span>范围</span><select value={row.half} onChange={event => updateRow(row.id, { half: event.target.value as JiuyouHalf })}>
              <option value="upper">上半区</option><option value="lower">下半区</option><option value="final">决赛</option></select></label>
            <label className="jiuyou-schedule-row__account"><span>采集账号</span><select value={row.accountId} onChange={event => updateRow(row.id, { accountId: event.target.value })}>
              <option value="">请选择账号</option>{visibleAccounts.map(account => <option key={account.accountId} value={account.accountId}>{accountOptionLabel(account)}{account.ready ? '' : '（待刷新或不可用）'}</option>)}</select></label>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => removeRow(row.id)}>移除此组</button>
          </fieldset>
        </AdminJiuyouTaskCard>)}
      </div>
      <p className="hint">本地采集包按活动月份 / week周次归档；“已完成”不代表缺失数据已补齐，请核对各组结果。</p>
    </section>
  )
}
