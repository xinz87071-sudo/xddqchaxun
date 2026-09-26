import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchJiuyouSchedule, updateJiuyouSchedule } from '../localData/client'
import type {
  JiuyouAccountOption,
  JiuyouHalf,
  JiuyouScheduleAccount,
  JiuyouScheduleConfig,
  JiuyouScheduleView,
} from '../localData/types'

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
    if (!Number.isInteger(row.zone) || row.zone < 1 || row.zone > 99) {
      throw new Error('战区编号必须是 1-99 的整数')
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
  for (let zone = 1; zone <= 99; zone += 1) {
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
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '加载九幽自动采集计划失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadInitial()
  }, [])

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
    return () => window.clearTimeout(timer)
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
            <h3 id="jiuyou-schedule-title">九幽自动采集（方案 A）</h3>
            <p className="error" role="alert">{error || '九幽自动采集计划暂时无法加载'}</p>
          </div>
          <button type="button" className="btn" onClick={() => void loadInitial()}>重新加载</button>
        </div>
      </section>
    )
  }

  return (
    <section className="section jiuyou-schedule-panel" aria-labelledby="jiuyou-schedule-title">
      <div className="toolbar jiuyou-schedule-panel__header">
        <div>
          <h3 id="jiuyou-schedule-title">九幽自动采集（方案 A）</h3>
          <p className="hint">直接配置 1-99 战区的上半区、下半区或决赛；不要求该范围已有历史采集。</p>
        </div>
        <div className="jiuyou-schedule-panel__actions">
          <span className={`jiuyou-schedule-status${config.enabled ? ' is-enabled' : ''}`} role="status">
            {config.enabled ? '计划已启用' : '计划未启用'}
          </span>
          <button type="button" className="btn btn-secondary" disabled={busy || config.enabled} onClick={() => void save(true)}>
            启用并保存计划
          </button>
          <button type="button" className="btn btn-secondary" disabled={busy || !config.enabled} onClick={() => void save(false)}>
            停用计划
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => void save()}>
          {busy ? '保存中…' : '保存计划'}
          </button>
        </div>
      </div>

      <div className="jiuyou-schedule-settings">
        <label>
          <span>启用计划</span>
          <input
            type="checkbox"
            checked={config.enabled}
            onChange={(event) => setConfig((current) => current ? { ...current, enabled: event.target.checked } : current)}
          />
        </label>
        <label className="jiuyou-schedule-settings__datetime">
          <span>采集日期时间（北京时间）</span>
          <input
            type="datetime-local"
            value={config.collectionAt || ''}
            onChange={(event) => setConfig((current) => current ? { ...current, collectionAt: event.target.value } : current)}
          />
          <small>同一个时间执行下面所有配置行。</small>
        </label>
      </div>

      <div className="jiuyou-schedule-toolbar">
        <label className="jiuyou-schedule-search">
          <span>检索账号或山头</span>
          <input
            type="search"
            value={accountQuery}
            placeholder="输入账号、山头名称或跨服名称"
            onChange={(event) => setAccountQuery(event.target.value)}
          />
        </label>
        {accountsLoading && <span className="hint" role="status">检索中…</span>}
        <button type="button" className="btn btn-secondary" onClick={addRow}>＋ 添加配置</button>
      </div>

      <div className="jiuyou-schedule-rows" aria-label="九幽战区配置">
        {rows.length === 0 && (
          <p className="hint jiuyou-schedule-empty">还没有配置范围。点击“添加配置”，即可选择第 1-99 战区的上半区、下半区或决赛。</p>
        )}
        {rows.map((row) => (
          <div className="jiuyou-schedule-row" key={row.id}>
            <label>
              <span>战区</span>
              <select value={row.zone} onChange={(event) => updateRow(row.id, { zone: Number(event.target.value) })}>
                {Array.from({ length: 99 }, (_, index) => index + 1).map((zone) => (
                  <option key={zone} value={zone}>第 {zone} 战区</option>
                ))}
              </select>
            </label>
            <label>
              <span>范围</span>
              <select value={row.half} onChange={(event) => updateRow(row.id, { half: event.target.value as JiuyouHalf })}>
                <option value="upper">上半区</option>
                <option value="lower">下半区</option>
                <option value="final">决赛</option>
              </select>
            </label>
            <label className="jiuyou-schedule-row__account">
              <span>锁定账号（账号池）</span>
              <select value={row.accountId} onChange={(event) => updateRow(row.id, { accountId: event.target.value })}>
                <option value="">请选择账号</option>
                {visibleAccounts.map((account) => (
                  <option key={account.accountId} value={account.accountId}>
                    {accountOptionLabel(account)}{account.ready ? '' : '（待刷新或不可用）'}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn btn-secondary jiuyou-schedule-row__remove" onClick={() => removeRow(row.id)}>
              删除
            </button>
          </div>
        ))}
      </div>

      {message && <p className="hint" role="status">{message}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  )
}
