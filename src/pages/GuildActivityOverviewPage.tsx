import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { Link, useParams } from '../router'
import {
  fetchGuildOverview,
  fetchGuildOverviewJob,
  downloadGuildOverviewExport,
  GuildOverviewApiError,
  removeGuildOverviewAccount,
  saveGuildOverviewAccount,
  startGuildOverviewQuery,
  type GuildOverviewRecord,
  type GuildOverviewRecordActivity,
  type GuildOverviewActivity,
  type GuildOverviewActivityId,
  type GuildOverviewActivitySnapshot,
  type GuildOverviewJob,
} from '../localData/guildOverview'
import { OVERVIEW_RECORD_ACTIVITIES, beijingCalendarDate } from '../../shared/guildOverviewRecords'
import { GuildOverviewRecordsPanel } from './GuildOverviewRecordsPanel'
import {
  applyGuildOverviewAccessError,
  getGuildOverviewRecordQueryBlockedReason,
  getGuildOverviewDisplayedJob,
  getGuildOverviewSelectedRecord,
  getGuildOverviewSnapshot,
  getGuildOverviewVisibleActivities,
  guildOverviewTargetKey,
  guildOverviewRecordScopeKey,
  isGuildOverviewRecordQueryable,
  mergeGuildOverviewJobResponse,
  mergeGuildOverviewRefresh,
  shouldClearGuildOverviewOnAccessError,
  type GuildOverviewPageData,
  type GuildOverviewTarget,
} from './guildActivityOverviewModel'
import '../components/GuildActivityOverview.css'

function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error
    && (error as { name?: unknown }).name === 'AbortError'
}

function publicApiError(error: unknown, fallback: string): string {
  if (!(error instanceof GuildOverviewApiError)) return fallback
  if (error.status === 401) return '登录状态已失效，请重新登录。'
  if (error.code === 'guild_overview_disabled' || error.code === 'guild_disabled') return '管理员尚未为该妖盟开通概览。'
  if (error.code === 'account_required') return '尚未确认本盟可复用的评级账号，请先在账号池配置窗口中填写账号信息确认。'
  if (error.code === 'collection_busy') return error.message
  if (error.status === 403) return '当前账号无权访问该妖盟概览。'
  if (error.status === 404) return '该妖盟概览尚未开通，或目标妖盟不存在。'
  return error.message
}

function isValidTarget(regionId: number, unionId: string): boolean {
  return Number.isSafeInteger(regionId) && regionId > 0 && /^\d{6,20}$/.test(unionId)
}

function isGuildOverviewRecordActivity(activityId: string): activityId is GuildOverviewRecordActivity {
  return OVERVIEW_RECORD_ACTIVITIES.some((activity) => activity.id === activityId)
}

function waitForNextPoll(signal: AbortSignal, delayMs = 1500): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    const onAbort = () => {
      clearTimeout(timer)
      reject(new DOMException('Aborted', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function formatQueryTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN')
}

function jobStatusMessage(job: GuildOverviewJob): string {
  if (job.status === 'running') return '正在查询，请稍候…'
  if (job.status === 'success') return '最近一次查询已完成。'
  if (job.status === 'unavailable') return '该活动当前不可用，暂时无法获取新结果。'
  return '最近一次查询未完成，请检查账号配置后重试。'
}

export function GuildOverviewSnapshotTables({
  snapshot,
  filters,
  onFilterChange,
  onExportTable,
  exportingId,
}: {
  snapshot: GuildOverviewActivitySnapshot
  filters: Record<string, string>
  onFilterChange: (tableId: string, value: string) => void
  onExportTable?: (tableId: string) => void
  exportingId?: string | null
}) {
  if (!snapshot.tables.length) {
    return <div className="guild-overview-empty">暂无活动数据</div>
  }

  return (
    <div className="guild-overview-tables">
      {snapshot.tables.map((table) => {
        const filterKey = `${snapshot.activity}:${table.id}`
        const filter = filters[filterKey] || ''
        const normalizedFilter = filter.trim().toLocaleLowerCase()
        const visibleRows = normalizedFilter
          ? table.rows.filter((row) => row.some((value) => String(value ?? '').toLocaleLowerCase().includes(normalizedFilter)))
          : table.rows
        const columnCount = Math.max(table.columns.length, ...table.rows.map((row) => row.length), 0)
        const columns = Array.from({ length: columnCount }, (_, index) => table.columns[index] || `列 ${index + 1}`)

        return (
          <section className="guild-overview-table-card" key={table.id} aria-label={table.title}>
            <div className="guild-overview-table-card__head">
              <h3>{table.title}</h3>
              <div className="guild-overview-table-card__tools">
                {onExportTable && (
                  <button
                    type="button"
                    className="btn btn-ghost guild-overview-table-export"
                    onClick={() => onExportTable(table.id)}
                    disabled={Boolean(exportingId)}
                    title="导出本表全部数据，不受搜索筛选影响"
                    aria-label={`导出${table.title}整表（不受搜索筛选影响）`}
                  >
                    {exportingId === `table:${table.id}` ? '导出中…' : '导出本表'}
                  </button>
                )}
                <label>
                  <span className="sr-only">搜索{table.title}表格</span>
                  <input
                    type="search"
                    value={filter}
                    onChange={(event) => onFilterChange(filterKey, event.target.value)}
                    placeholder="搜索本表"
                    aria-label={`搜索${table.title}表格`}
                  />
                </label>
              </div>
            </div>
            {!columns.length ? (
              <div className="guild-overview-empty">暂无数据</div>
            ) : (
              <div className="guild-overview-table-scroll" role="region" aria-label={`${table.title}表格，可横向滚动`} tabIndex={0}>
                <table className="guild-overview-data-table">
                  <thead>
                    <tr>{columns.map((column, index) => <th key={`${index}:${column}`}>{column}</th>)}</tr>
                  </thead>
                  <tbody>
                    {visibleRows.map((row, rowIndex) => (
                      <tr key={`${table.id}:${rowIndex}`}>
                        {columns.map((_, columnIndex) => {
                          const cell = row[columnIndex]
                          return <td key={columnIndex}>{cell == null ? '—' : String(cell)}</td>
                        })}
                      </tr>
                    ))}
                    {!visibleRows.length && (
                      <tr>
                        <td className="guild-overview-table-empty" colSpan={columns.length}>
                          {normalizedFilter ? '未找到匹配结果' : '暂无数据'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )
      })}
    </div>
  )
}

export function GuildOverviewLoadFailure({ message }: { message: string }) {
  return <div className="guild-overview-panel" role="alert">{message}</div>
}

export function GuildOverviewHeading({ guildName }: { guildName?: string }) {
  return (
    <div>
      <h1>妖盟概览</h1>
      <p className="guild-overview-subtitle">妖盟：{guildName || '当前妖盟'}</p>
    </div>
  )
}

export function GuildOverviewActivities({
  activities,
  activeActivity,
  activeSnapshot,
  activeRecord,
  legacySnapshot,
  canExportSnapshot,
  queryAllowed,
  queryDisabledMessage,
  recordsPanel,
  activeJob,
  legacyLatestMode = false,
  enabled,
  accountIsKnown,
  queryBusy,
  accountSaving,
  querySubmitting,
  queryError,
  exportError,
  filters,
  exportingId,
  onActivitySelect,
  onQuery,
  onExportActivity,
  onFilterChange,
}: {
  activities: GuildOverviewActivity[]
  activeActivity: GuildOverviewActivity | null
  activeSnapshot: GuildOverviewActivitySnapshot | null
  activeRecord?: GuildOverviewRecord | null
  legacySnapshot?: boolean
  canExportSnapshot?: boolean
  queryAllowed?: boolean
  queryDisabledMessage?: string | null
  recordsPanel?: ReactNode
  activeJob: GuildOverviewJob | null
  legacyLatestMode?: boolean
  enabled: boolean
  accountIsKnown: boolean
  queryBusy: boolean
  accountSaving: boolean
  querySubmitting: boolean
  queryError: string | null
  exportError: string | null
  filters: Record<string, string>
  exportingId: string | null
  onActivitySelect: (activityId: GuildOverviewActivityId) => void
  onQuery: () => void
  onExportActivity: (activityId: GuildOverviewActivityId, tableId?: string) => void
  onFilterChange: (filterKey: string, value: string) => void
}) {
  const displayedJob = getGuildOverviewDisplayedJob(
    activeJob,
    activeActivity?.id ?? null,
    activeRecord?.id ?? null,
    legacyLatestMode,
  )

  return (
    <section className="guild-overview-panel guild-overview-activities">
      <div className="guild-overview-section-heading">
        <div>
          <h2>轮换活动</h2>
        </div>
        {activeSnapshot && (
          <span className="guild-overview-snapshot-time">
            快照：{formatQueryTime(activeSnapshot.queriedAt)}
          </span>
        )}
      </div>

      {activities.length ? (
        <div className="guild-overview-tabs" role="tablist" aria-label="选择轮换活动">
          {activities.map((activity) => (
            <button
              type="button"
              role="tab"
              key={activity.id}
              id={`guild-overview-tab-${activity.id}`}
              aria-controls={`guild-overview-panel-${activity.id}`}
              aria-selected={activity.id === activeActivity?.id}
              className={activity.id === activeActivity?.id ? 'is-active' : undefined}
              onClick={() => onActivitySelect(activity.id)}
            >
              {activity.name}
            </button>
          ))}
        </div>
      ) : (
        <div className="guild-overview-empty" role="status">当前没有可选择的轮换活动。</div>
      )}

      {activeActivity && (
        <div
          id={`guild-overview-panel-${activeActivity.id}`}
          role="tabpanel"
          aria-labelledby={`guild-overview-tab-${activeActivity.id}`}
          className="guild-overview-activity-content"
        >
          {recordsPanel}
          <div className="guild-overview-activity-heading">
            <div>
              <div className="guild-overview-activity-title-row">
                <h3>{activeActivity.name}</h3>
                <button
                  type="button"
                  className="btn btn-ghost guild-overview-activity-export"
                  onClick={() => onExportActivity(activeActivity.id)}
                  disabled={!(canExportSnapshot ?? Boolean(activeSnapshot)) || Boolean(exportingId)}
                  title="导出当前所选档案快照，不会发起游戏请求"
                >
                  {exportingId === `activity:${activeActivity.id}` ? '导出中…' : '导出当前活动表格'}
                </button>
              </div>
            </div>
            <button
              type="button"
              className="btn guild-overview-query-button"
              onClick={onQuery}
              disabled={!enabled || !accountIsKnown || queryBusy || accountSaving || !(queryAllowed ?? true)}
            >
              {querySubmitting ? '提交中…' : queryBusy ? '查询进行中…' : '使用账号查询'}
            </button>
          </div>
          {!activeRecord && activeSnapshot && legacySnapshot && (
            <p className="guild-overview-record-context is-legacy" role="status">
              正在显示历史活动数据；导出前请先选择活动记录。
            </p>
          )}
          {queryDisabledMessage && !queryBusy && (
            <p className="guild-overview-record-query-hint" role="status">{queryDisabledMessage}</p>
          )}
          {exportError && <p className="guild-overview-error" role="alert">{exportError}</p>}

          {!accountIsKnown && (
            <p className="guild-overview-empty" role="status">尚未确认本盟可复用的评级账号，请先在账号池配置窗口中填写账号信息确认。</p>
          )}
          {queryError && <p className="guild-overview-error" role="alert">{queryError}</p>}
          {displayedJob && (
            <p className={`guild-overview-job-status is-${displayedJob.status}`} role={displayedJob.status === 'error' ? 'alert' : 'status'}>
              {jobStatusMessage(displayedJob)}
            </p>
          )}
          {activeSnapshot ? (
            <>
              {activeSnapshot.warnings.length > 0 && (
                <ul className="guild-overview-warnings">
                  {activeSnapshot.warnings.map((warning, index) => <li key={`${index}:${warning}`}>{warning}</li>)}
                </ul>
              )}
              <GuildOverviewSnapshotTables
                snapshot={activeSnapshot}
                filters={filters}
                onFilterChange={onFilterChange}
                onExportTable={(canExportSnapshot ?? Boolean(activeSnapshot))
                  ? (tableId) => onExportActivity(activeActivity.id, tableId)
                  : undefined}
                exportingId={exportingId}
              />
            </>
          ) : (
            <div className="guild-overview-empty">
              {activeRecord
                ? '暂无活动数据'
                : displayedJob?.status === 'unavailable'
                ? '该活动暂不可用。'
                : '请选择活动记录'}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

export function GuildOverviewAccountDialog({
  title,
  closeDisabled = false,
  onClose,
  children,
}: {
  title: string
  closeDisabled?: boolean
  onClose: () => void
  children: ReactNode
}) {
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const dialog = dialogRef.current
    const autofocus = dialog?.querySelector<HTMLElement>('[data-dialog-autofocus]:not([disabled])')
    const firstFocusable = dialog?.querySelector<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )
    ;(autofocus ?? firstFocusable ?? dialog)?.focus()

    return () => {
      document.body.style.overflow = previousOverflow
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [])

  useEffect(() => {
    // Disabling the focused input during a save can otherwise move focus to
    // the document body and let Tab escape behind the modal.
    if (closeDisabled) dialogRef.current?.focus()
  }, [closeDisabled])

  function trapTab(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      if (!closeDisabled) onClose()
      return
    }
    if (event.key !== 'Tab') return

    const dialog = dialogRef.current
    if (!dialog) return
    const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    )).filter((element) => !element.hasAttribute('hidden') && element.getAttribute('aria-hidden') !== 'true')
    if (!focusable.length) {
      event.preventDefault()
      dialog.focus()
      return
    }

    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (!dialog.contains(document.activeElement)) {
      event.preventDefault()
      ;(event.shiftKey ? last : first).focus()
    } else if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }

  return (
    <div
      className="guild-overview-account-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !closeDisabled) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className="guild-overview-account-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="guild-overview-account-dialog-title"
        tabIndex={-1}
        onKeyDown={trapTab}
      >
        <div className="guild-overview-account-dialog__head">
          <h2 id="guild-overview-account-dialog-title">{title}</h2>
          <button
            type="button"
            className="btn btn-ghost guild-overview-account-dialog__close"
            aria-label="关闭账号配置窗口"
            onClick={onClose}
            disabled={closeDisabled}
          >
            关闭
          </button>
        </div>
        {children}
      </div>
    </div>
  )
}

export function GuildOverviewAccountForm({
  username,
  password,
  accountIsKnown,
  accountConfigured,
  accountSaving,
  queryBusy,
  onUsernameChange,
  onPasswordChange,
  onSubmit,
  onRemove,
}: {
  username: string
  password: string
  accountIsKnown: boolean
  accountConfigured: boolean
  accountSaving: boolean
  queryBusy: boolean
  onUsernameChange: (value: string) => void
  onPasswordChange: (value: string) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  onRemove: () => void
}) {
  const disabled = accountSaving || queryBusy

  return (
    <form className="guild-overview-account-form" onSubmit={onSubmit}>
      <label>
        <span>37 渠道游戏账号</span>
        <input
          data-dialog-autofocus
          name="game-overview-account"
          value={username}
          onChange={(event) => onUsernameChange(event.target.value)}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={accountIsKnown ? '输入新游戏登录账号以更换' : '输入游戏登录账号进行本盟关联确认'}
          disabled={disabled}
        />
      </label>
      <label>
        <span>游戏密码</span>
        <input
          name="game-overview-password"
          type="password"
          value={password}
          onChange={(event) => onPasswordChange(event.target.value)}
          autoComplete="new-password"
          placeholder="游戏密码（不是网站密码）"
          disabled={disabled}
        />
      </label>
      <div className="guild-overview-account-actions">
        <button className="btn" type="submit" disabled={disabled}>
          {accountSaving ? '保存中…' : accountIsKnown ? '保存并更换账号' : '确认并关联账号'}
        </button>
        {accountConfigured && (
          <button className="btn btn-ghost" type="button" onClick={onRemove} disabled={disabled}>
            解除本盟关联
          </button>
        )}
      </div>
    </form>
  )
}

export function GuildActivityOverviewPage() {
  const { regionId: regionParam = '', unionId: unionParam = '' } = useParams()
  const regionId = Number(regionParam)
  const unionId = unionParam
  const validTarget = isValidTarget(regionId, unionId)
  const target: GuildOverviewTarget = useMemo(() => ({ regionId, unionId }), [regionId, unionId])
  const targetKey = validTarget ? guildOverviewTargetKey(target) : `invalid:${regionParam}:${unionParam}`

  const [pageData, setPageData] = useState<GuildOverviewPageData | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selectedActivityId, setSelectedActivityId] = useState<GuildOverviewActivityId | null>(null)
  const [selectedRecord, setSelectedRecord] = useState<GuildOverviewRecord | null>(null)
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null)
  const [selectedRecordScopeKey, setSelectedRecordScopeKey] = useState<string | null>(null)
  const [selectedRecordLoading, setSelectedRecordLoading] = useState(false)
  const [recordsRefreshToken, setRecordsRefreshToken] = useState(0)
  const [todayBeijing, setTodayBeijing] = useState(() => beijingCalendarDate())
  const [filters, setFilters] = useState<Record<string, string>>({})
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [accountSaving, setAccountSaving] = useState(false)
  const [accountDialogOpen, setAccountDialogOpen] = useState(false)
  const [accountError, setAccountError] = useState<string | null>(null)
  const [accountMessage, setAccountMessage] = useState<string | null>(null)
  const [querySubmitting, setQuerySubmitting] = useState(false)
  const [queryError, setQueryError] = useState<string | null>(null)
  const [exportingId, setExportingId] = useState<string | null>(null)
  const [exportError, setExportError] = useState<string | null>(null)
  const targetControllerRef = useRef<AbortController | null>(null)
  const queryControllerRef = useRef<AbortController | null>(null)
  const pollControllerRef = useRef<AbortController | null>(null)
  const exportOperationRef = useRef<{ targetKey: string; busyId: string; controller: AbortController } | null>(null)
  const currentTargetKeyRef = useRef(targetKey)
  const currentActivityIdRef = useRef(selectedActivityId)
  currentTargetKeyRef.current = targetKey

  useLayoutEffect(() => () => {
    const exportOperation = exportOperationRef.current
    if (exportOperation?.targetKey === targetKey) {
      exportOperation.controller.abort()
      exportOperationRef.current = null
    }
  }, [targetKey])

  useEffect(() => {
    const timer = window.setInterval(() => setTodayBeijing(beijingCalendarDate()), 60_000)
    return () => window.clearInterval(timer)
  }, [])

  const currentPageData = pageData?.targetKey === targetKey ? pageData : null
  const overview = currentPageData?.overview ?? null
  const activities = getGuildOverviewVisibleActivities(overview?.activities ?? [])
  const activeActivity = activities.find((activity) => activity.id === selectedActivityId)
    ?? activities[0]
    ?? null
  currentActivityIdRef.current = activeActivity?.id ?? null
  const recordScopeKey = activeActivity ? guildOverviewRecordScopeKey(target, activeActivity.id) : null
  const currentSelectedRecord = recordScopeKey
    ? getGuildOverviewSelectedRecord(selectedRecord, selectedRecordId, selectedRecordScopeKey, recordScopeKey)
    : null
  const hasCurrentRecordSelection = Boolean(recordScopeKey && selectedRecordId && selectedRecordScopeKey === recordScopeKey)
  const latestActivitySnapshot = overview && activeActivity ? getGuildOverviewSnapshot(overview, activeActivity.id) : null
  const activeSnapshot = currentSelectedRecord
    ? currentSelectedRecord.snapshot
    : hasCurrentRecordSelection
      ? null
      : latestActivitySnapshot
  const showingUnattachedLatest = !hasCurrentRecordSelection && !currentSelectedRecord && Boolean(activeSnapshot)
  const activeJob = overview && activeActivity && overview.job?.activity === activeActivity.id ? overview.job : null
  // The API's configured flag represents the target-guild association; without a known
  // game server ID, do not present or use the shared-pool account as confirmed.
  const accountIsKnown = Boolean(
    overview?.account.configured
    && Number.isSafeInteger(overview.account.serverId)
    && (overview.account.serverId ?? 0) > 0,
  )
  const queryBusy = querySubmitting || overview?.job?.status === 'running'
  const baseQueryBlockReason = getGuildOverviewRecordQueryBlockedReason(currentSelectedRecord, todayBeijing)
  const queryDisabledMessage = selectedRecordLoading
    ? '正在载入所选档案详情，请稍候。'
    : !hasCurrentRecordSelection && showingUnattachedLatest
      ? null
      : baseQueryBlockReason
  const queryAllowed = Boolean(currentSelectedRecord && isGuildOverviewRecordQueryable(currentSelectedRecord, todayBeijing))
  const canExportSelectedRecord = Boolean(currentSelectedRecord?.snapshot)
  const canonicalRegionId = overview?.target?.regionId ?? regionId
  const guildDetailPath = validTarget
    ? `/guild/cross/${canonicalRegionId}/${encodeURIComponent(unionId)}`
    : '/guild/self'

  const clearRevokedAccess = useCallback((error: unknown, fallback: string): boolean => {
    if (!(error instanceof GuildOverviewApiError)
      || !shouldClearGuildOverviewOnAccessError(error.status, error.code)) return false
    setPageData((current) => applyGuildOverviewAccessError(current, error.status, error.code))
    setLoadError(publicApiError(error, fallback))
    setLoading(false)
    setQueryError(null)
    setAccountError(null)
    setAccountMessage(null)
    setAccountDialogOpen(false)
    setUsername('')
    setPassword('')
    setAccountSaving(false)
    setQuerySubmitting(false)
    setSelectedRecord(null)
    setSelectedRecordId(null)
    setSelectedRecordScopeKey(null)
    setSelectedRecordLoading(false)
    queryControllerRef.current?.abort()
    pollControllerRef.current?.abort()
    return true
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    targetControllerRef.current = controller
    let active = true
    setLoading(true)
    setLoadError(null)
    setPageData(null)
    setSelectedActivityId(null)
    setSelectedRecord(null)
    setSelectedRecordId(null)
    setSelectedRecordScopeKey(null)
    setSelectedRecordLoading(false)
    setRecordsRefreshToken(0)
    queryControllerRef.current?.abort()
    pollControllerRef.current?.abort()
    setFilters({})
    setUsername('')
    setPassword('')
    setAccountSaving(false)
    setAccountError(null)
    setAccountMessage(null)
    setAccountDialogOpen(false)
    setQuerySubmitting(false)
    setQueryError(null)
    setExportingId(null)
    setExportError(null)

    if (!validTarget) {
      setLoadError('妖盟地址无效。')
      setLoading(false)
    } else {
      void fetchGuildOverview(regionId, unionId, controller.signal)
        .then((data) => {
          if (!active || currentTargetKeyRef.current !== targetKey) return
          setPageData({ targetKey, overview: data })
          setSelectedActivityId(getGuildOverviewVisibleActivities(data.activities)[0]?.id ?? null)
          setLoading(false)
        })
        .catch((error: unknown) => {
          if (!active || isAbortError(error) || currentTargetKeyRef.current !== targetKey) return
          setLoadError(publicApiError(error, '加载妖盟概览失败'))
          setLoading(false)
        })
    }

    return () => {
      active = false
      controller.abort()
      if (targetControllerRef.current === controller) targetControllerRef.current = null
    }
  }, [regionId, targetKey, unionId, validTarget])

  const runningJobId = activeJob?.status === 'running' ? activeJob.id : null
  useEffect(() => {
    if (!validTarget || !runningJobId) return
    const controllerRef = targetControllerRef.current
    if (!controllerRef) return
    const controller = new AbortController()
    pollControllerRef.current?.abort()
    pollControllerRef.current = controller
    const targetSignal = controllerRef.signal
    const abortForTargetChange = () => controller.abort()
    if (targetSignal.aborted) controller.abort()
    else targetSignal.addEventListener('abort', abortForTargetChange, { once: true })
    const jobId: string = runningJobId
    let active = true

    async function poll() {
      while (active && !controller.signal.aborted) {
        await waitForNextPoll(controller.signal)
        if (!active || controller.signal.aborted || currentTargetKeyRef.current !== targetKey) return
        const result = await fetchGuildOverviewJob(regionId, unionId, jobId, controller.signal)
        if (!active || currentTargetKeyRef.current !== targetKey) return
        setPageData((current) => mergeGuildOverviewJobResponse(current, target, result))

        if (result.job.status !== 'running') {
          setRecordsRefreshToken((current) => current + 1)
          try {
            const refreshed = await fetchGuildOverview(regionId, unionId, controller.signal)
            if (!active || currentTargetKeyRef.current !== targetKey) return
            setPageData((current) => mergeGuildOverviewRefresh(current, target, jobId, refreshed))
          } catch (error) {
            if (!isAbortError(error) && active && currentTargetKeyRef.current === targetKey) {
              if (clearRevokedAccess(error, '妖盟概览访问已失效。')) return
              setQueryError(publicApiError(error, '刷新活动结果失败'))
              setPageData((current) => mergeGuildOverviewJobResponse(current, target, result))
            }
          }
          return
        }
        setPageData((current) => mergeGuildOverviewJobResponse(current, target, result))
      }
    }

    void poll().catch((error: unknown) => {
      if (!isAbortError(error) && active && currentTargetKeyRef.current === targetKey) {
        if (clearRevokedAccess(error, '妖盟概览访问已失效。')) return
        setQueryError(publicApiError(error, '读取活动查询状态失败'))
      }
    })

    return () => {
      active = false
      targetSignal.removeEventListener('abort', abortForTargetChange)
      controller.abort()
      if (pollControllerRef.current === controller) pollControllerRef.current = null
    }
  }, [activeActivity?.id, clearRevokedAccess, regionId, runningJobId, target, targetKey, unionId, validTarget])

  const backLink = guildDetailPath

  function openAccountDialog() {
    setAccountError(null)
    setAccountMessage(null)
    setAccountDialogOpen(true)
  }

  function closeAccountDialog() {
    if (accountSaving) return
    setAccountDialogOpen(false)
    setAccountError(null)
    setUsername('')
    setPassword('')
  }

  async function submitAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const normalizedUsername = username.trim()
    if (!normalizedUsername || !password) {
      setAccountError('请输入游戏账号和密码。')
      setAccountMessage(null)
      return
    }
    const controller = targetControllerRef.current
    if (!controller || !overview?.enabled || queryBusy) return

    setAccountSaving(true)
    setAccountError(null)
    setAccountMessage(null)
    try {
      const updated = await saveGuildOverviewAccount({
        regionId,
        unionId,
        username: normalizedUsername,
        password,
        signal: controller.signal,
      })
      if (currentTargetKeyRef.current !== targetKey) return
      setPageData((current) => current?.targetKey === targetKey ? { targetKey, overview: updated } : current)
      setAccountMessage('已保存到共用评级账号池；保存不会自动登录。')
      setAccountError(null)
      setAccountDialogOpen(false)
    } catch (error) {
      if (isAbortError(error) || currentTargetKeyRef.current !== targetKey) return
      if (clearRevokedAccess(error, '妖盟概览访问已失效。')) return
      setAccountError(publicApiError(error, '保存妖盟概览账号失败'))
      setAccountMessage(null)
    } finally {
      if (currentTargetKeyRef.current === targetKey) {
        setUsername('')
        setPassword('')
        setAccountSaving(false)
      }
    }
  }

  async function deleteAccount() {
    if (!overview?.account.configured || queryBusy || accountSaving
      || !window.confirm('解除本盟与评级账号池的关联？此操作不会删除共用账号池中的账号。')) return
    const controller = targetControllerRef.current
    if (!controller) return
    setAccountSaving(true)
    setAccountError(null)
    setAccountMessage(null)
    try {
      const updated = await removeGuildOverviewAccount(regionId, unionId, controller.signal)
      if (currentTargetKeyRef.current !== targetKey) return
      setPageData((current) => current?.targetKey === targetKey ? { targetKey, overview: updated } : current)
      setAccountMessage('已解除本盟与评级账号池的关联；共用账号仍保留在账号池中。')
      setUsername('')
      setPassword('')
      setAccountDialogOpen(false)
    } catch (error) {
      if (isAbortError(error) || currentTargetKeyRef.current !== targetKey) return
      if (clearRevokedAccess(error, '妖盟概览访问已失效。')) return
      setAccountError(publicApiError(error, '解除本盟账号关联失败'))
    } finally {
      if (currentTargetKeyRef.current === targetKey) setAccountSaving(false)
    }
  }

  async function queryActivity() {
    if (!activeActivity || !currentSelectedRecord || !queryAllowed
      || !isGuildOverviewRecordQueryable(currentSelectedRecord, beijingCalendarDate())
      || !overview?.enabled || !accountIsKnown || queryBusy) return
    if (currentSelectedRecord.activity !== activeActivity.id) return
    const targetController = targetControllerRef.current
    if (!targetController) return
    const controller = new AbortController()
    const expectedActivity = activeActivity.id
    const expectedRecordId = currentSelectedRecord.id
    const abortForTargetChange = () => controller.abort()
    if (targetController.signal.aborted) controller.abort()
    else targetController.signal.addEventListener('abort', abortForTargetChange, { once: true })
    queryControllerRef.current?.abort()
    queryControllerRef.current = controller
    setQuerySubmitting(true)
    setQueryError(null)
    try {
      const result = await startGuildOverviewQuery(regionId, unionId, expectedActivity, controller.signal, expectedRecordId)
      if (controller.signal.aborted || currentTargetKeyRef.current !== targetKey
        || currentActivityIdRef.current !== expectedActivity) return
      setPageData((current) => current?.targetKey === targetKey
        ? { ...current, overview: { ...current.overview, job: result.job } }
        : current)
      if (result.job.status !== 'running') {
        const refreshed = await fetchGuildOverview(regionId, unionId, controller.signal)
        if (!controller.signal.aborted && currentTargetKeyRef.current === targetKey
          && currentActivityIdRef.current === expectedActivity) {
          setPageData((current) => mergeGuildOverviewRefresh(current, target, result.job.id, refreshed))
          setRecordsRefreshToken((current) => current + 1)
        }
      }
    } catch (error) {
      if (isAbortError(error) || controller.signal.aborted || currentTargetKeyRef.current !== targetKey
        || currentActivityIdRef.current !== expectedActivity) return
      if (clearRevokedAccess(error, '妖盟概览访问已失效。')) return
      setQueryError(publicApiError(error, '提交活动查询失败'))
    } finally {
      targetController.signal.removeEventListener('abort', abortForTargetChange)
      if (queryControllerRef.current === controller) queryControllerRef.current = null
      if (currentTargetKeyRef.current === targetKey && currentActivityIdRef.current === expectedActivity) setQuerySubmitting(false)
    }
  }

  async function exportActivity(activity: GuildOverviewActivityId, tableId?: string) {
    if (!overview || !overview.enabled || !currentSelectedRecord || currentSelectedRecord.activity !== activity
      || !currentSelectedRecord.snapshot) return
    if (exportOperationRef.current) return

    const controller = new AbortController()
    const busyId = tableId === undefined ? `activity:${activity}` : `table:${tableId}`
    exportOperationRef.current = { targetKey, busyId, controller }
    setExportingId(busyId)
    setExportError(null)
    try {
      await downloadGuildOverviewExport({
        regionId,
        unionId,
        recordId: currentSelectedRecord.id,
        ...(tableId === undefined ? {} : { tableId }),
        signal: controller.signal,
      })
    } catch (error) {
      if (isAbortError(error) || currentTargetKeyRef.current !== targetKey) return
      if (clearRevokedAccess(error, '妖盟概览访问已失效。')) return
      if (error instanceof GuildOverviewApiError && [
        'overview_snapshot_required',
        'overview_table_not_found',
        'overview_export_unavailable',
      ].includes(error.code || '')) {
        setExportError(error.message)
      } else if (error instanceof GuildOverviewApiError && error.status === 401) {
        setExportError('登录状态已失效，请重新登录。')
      } else if (error instanceof GuildOverviewApiError && error.status === 403) {
        setExportError('当前账号无权访问该妖盟概览。')
      } else {
        setExportError('导出活动数据失败，请稍后重试。')
      }
    } finally {
      if (exportOperationRef.current?.controller === controller) {
        exportOperationRef.current = null
        if (currentTargetKeyRef.current === targetKey) setExportingId(null)
      }
    }
  }

  const pageLoading = loading || (!currentPageData && !loadError)
  if (pageLoading) {
    return (
      <main className="guild-activity-overview-page">
        <p className="muted"><Link to={backLink}>← 返回妖盟详情</Link></p>
        <div className="guild-overview-panel" aria-busy="true">{loadError || '正在加载妖盟概览…'}</div>
      </main>
    )
  }

  if (!overview) {
    return (
      <main className="guild-activity-overview-page">
        <p className="muted"><Link to={backLink}>← 返回妖盟详情</Link></p>
        <GuildOverviewLoadFailure message={loadError || '加载妖盟概览失败。'} />
      </main>
    )
  }

  return (
    <main className="guild-activity-overview-page">
      <p className="muted guild-activity-overview-back"><Link to={backLink}>← 返回妖盟详情</Link></p>
      <header className="guild-overview-panel guild-overview-hero">
        <GuildOverviewHeading guildName={overview.target?.guildName} />
        <div className="guild-overview-hero__actions">
          <span className={`guild-overview-state ${overview.enabled ? 'is-enabled' : 'is-disabled'}`}>
            {overview.enabled ? '已开通' : '未开通'}
          </span>
          {overview.enabled && (
            <div className="guild-overview-account-compact">
              <span className="guild-overview-account-compact__status" role="status">
                {accountIsKnown
                  ? `已关联评级账号池${overview.account.serverId ? ` · 服 ${overview.account.serverId}` : ''}`
                  : '尚未确认本盟账号关联'}
              </span>
              <button
                type="button"
                className="btn btn-ghost guild-overview-account-configure"
                onClick={openAccountDialog}
                disabled={accountSaving || queryBusy}
              >
                {accountIsKnown ? '更换账号' : '确认关联'}
              </button>
            </div>
          )}
          {accountMessage && <p className="guild-overview-success" role="status">{accountMessage}</p>}
        </div>
      </header>

      {!overview.enabled ? (
        <section className="guild-overview-panel guild-overview-disabled" role="status">
          <h2>妖盟概览尚未开通</h2>
          <p>请联系管理员在管理面板为该妖盟开启此功能。</p>
        </section>
      ) : (
        <>
          <GuildOverviewActivities
            activities={activities}
            activeActivity={activeActivity}
            activeSnapshot={activeSnapshot}
            activeRecord={currentSelectedRecord}
            legacySnapshot={showingUnattachedLatest}
            canExportSnapshot={canExportSelectedRecord}
            queryAllowed={queryAllowed}
            queryDisabledMessage={queryDisabledMessage}
            recordsPanel={activeActivity && isGuildOverviewRecordActivity(activeActivity.id) && recordScopeKey ? (
              <GuildOverviewRecordsPanel
                key={recordScopeKey}
                regionId={regionId}
                unionId={unionId}
                activity={activeActivity.id}
                queryBusy={queryBusy}
                latestSnapshot={latestActivitySnapshot}
                reloadToken={recordsRefreshToken}
                onSelectionChange={(record, recordId, isLoading) => {
                  setSelectedRecord(record)
                  setSelectedRecordId(recordId)
                  setSelectedRecordScopeKey(recordId ? recordScopeKey : null)
                  setSelectedRecordLoading(isLoading)
                }}
                onAccessRevoked={(error) => { clearRevokedAccess(error, '妖盟概览访问已失效。') }}
              />
            ) : undefined}
            activeJob={activeJob}
            legacyLatestMode={!hasCurrentRecordSelection}
            enabled={overview.enabled}
            accountIsKnown={accountIsKnown}
            queryBusy={queryBusy}
            accountSaving={accountSaving}
            querySubmitting={querySubmitting}
            queryError={queryError}
            exportError={exportError}
            filters={filters}
            exportingId={exportingId}
            onActivitySelect={(activityId) => {
              if (activityId !== currentActivityIdRef.current) {
                queryControllerRef.current?.abort()
                pollControllerRef.current?.abort()
                const exportOperation = exportOperationRef.current
                exportOperation?.controller.abort()
                exportOperationRef.current = null
                setExportingId(null)
                setQuerySubmitting(false)
                setSelectedRecord(null)
                setSelectedRecordId(null)
                setSelectedRecordScopeKey(null)
                setSelectedRecordLoading(false)
              }
              setSelectedActivityId(activityId)
              setQueryError(null)
              setExportError(null)
            }}
            onQuery={() => void queryActivity()}
            onExportActivity={(activityId, tableId) => void exportActivity(activityId, tableId)}
            onFilterChange={(filterKey, value) => setFilters((current) => ({
              ...current,
              [filterKey]: value,
            }))}
          />
        </>
      )}

      {overview.enabled && accountDialogOpen && (
        <GuildOverviewAccountDialog
          title="共用账号池配置"
          closeDisabled={accountSaving}
          onClose={closeAccountDialog}
        >
          <p className="guild-overview-account-note guild-overview-account-dialog__note">
            只需填写游戏登录账号和游戏密码（不是本网站的用户名和密码）。默认使用当前妖盟、当前跨服配置，共用评级与采集账号池；保存不会自动登录，查询时会核对本盟。
          </p>
          <GuildOverviewAccountForm
            username={username}
            password={password}
            accountIsKnown={accountIsKnown}
            accountConfigured={overview.account.configured}
            accountSaving={accountSaving}
            queryBusy={queryBusy}
            onUsernameChange={setUsername}
            onPasswordChange={setPassword}
            onSubmit={(event) => void submitAccount(event)}
            onRemove={() => void deleteAccount()}
          />
          {accountError && <p className="guild-overview-error" role="alert">{accountError}</p>}
        </GuildOverviewAccountDialog>
      )}
    </main>
  )
}
