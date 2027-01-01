import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import '../styles/adminUpdates.css'
import { updateConcurrencyLimits, validUpdateConcurrency, type UpdateKind } from '../../shared/collectionConcurrency'
import { Link } from '../router'
import { useAuth } from '../auth/AuthContext'
import { AdminSidebar, type AdminSectionId } from '../components/AdminSidebar'
import { PoolValidationProgress } from '../components/PoolValidationProgress'
import { fetchAdminSiteStats } from '../api/endpoints'
import type { AdminSiteStats } from '../api/types'
import {
  fetchAdminDailyUpdateStatus,
  fetchRatingUpdateJob,
  fetchFullMemberUpdateJob,
  fetchFullUnionUpdateJob,
  fetchActiveFullPoolJobs,
  fetchLocalCrossCoverage,
  startMonthlyRatingUpdate,
  startFullMemberUpdate,
  startFullUnionUpdate,
  stopFullPoolUpdate,
} from '../localData/client'
import { sortByCrossRegionId } from '../localData/sort'
import {
  activateAdminReadSection,
  AdminReadSingleFlight,
  captureAdminReadRequest,
  createAdminReadRequestState,
  failAdminReadRequest,
  succeedAdminReadRequest,
} from '../localData/adminReadRequests'
import type {
  AdminDailyUpdateStatus,
  CrossCoverage,
  BulkUpdateMode,
  FullMemberUpdateJob,
  FullUnionUpdateJob,
  RatingUpdateJob,
  RatingUpdateMode,
} from '../localData/types'
import { formatDate, formatNumber } from '../utils/format'
import { isPageHidden } from '../utils/pageVisibility'

const AdminLatestPowerPanel = lazy(() => import('../components/AdminLatestPowerPanel').then(module => ({ default: module.AdminLatestPowerPanel })))
const AdminMembershipPanel = lazy(() => import('../components/AdminMembershipPanel').then(module => ({ default: module.AdminMembershipPanel })))
const AdminManualRatingBackfillPanel = lazy(() => import('../components/AdminManualRatingBackfillPanel').then(module => ({ default: module.AdminManualRatingBackfillPanel })))
const AdminManualRatingBlockLauncher = lazy(() => import('../components/AdminManualRatingBlockLauncher').then(module => ({ default: module.AdminManualRatingBlockLauncher })))
const AdminRatingManagementPanel = lazy(() => import('../components/AdminRatingManagementPanel').then(module => ({ default: module.AdminRatingManagementPanel })))
const AdminAllianceTagPanel = lazy(() => import('../components/AdminAllianceTagPanel').then(module => ({ default: module.AdminAllianceTagPanel })))
const AdminDailyUpdatePanel = lazy(() => import('../components/AdminDailyUpdatePanel').then(module => ({ default: module.AdminDailyUpdatePanel })))
const AdminAllianceManagementPanel = lazy(() => import('../components/AdminAllianceManagementPanel').then(module => ({ default: module.AdminAllianceManagementPanel })))
const AdminCrossAccountPanel = lazy(() => import('../components/AdminCrossAccountPanel').then(module => ({ default: module.AdminCrossAccountPanel })))
const AdminGuildOverviewsPanel = lazy(() => import('../components/AdminGuildOverviewsPanel').then(module => ({ default: module.AdminGuildOverviewsPanel })))
const AdminJiuyouPanel = lazy(() => import('../components/AdminJiuyouPanel').then(module => ({ default: module.AdminJiuyouPanel })))
const AdminGuixuPanel = lazy(() => import('../components/AdminGuixuPanel').then(module => ({ default: module.AdminGuixuPanel })))
const AdminReleaseNotesPanel = lazy(() => import('../components/AdminReleaseNotesPanel').then(module => ({ default: module.AdminReleaseNotesPanel })))
const AdminSiteAnnouncementsPanel = lazy(() => import('../components/AdminSiteAnnouncementsPanel').then(module => ({ default: module.AdminSiteAnnouncementsPanel })))
const AdminUserPanel = lazy(() => import('../components/AdminUserPanel').then(module => ({ default: module.AdminUserPanel })))

function initialAdminSection(): AdminSectionId {
  if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('section') === 'admin-cross-accounts') return 'admin-cross-accounts'
  if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('section') === 'admin-latest-power') return 'admin-latest-power'
  if (typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).get('section') === 'admin-guild-overviews') {
    return 'admin-guild-overviews'
  }
  return 'admin-overview'
}

const concurrencyPreference = (kind: UpdateKind) => 'wendingtai:admin:concurrency:v1:' + kind

function loadUpdateConcurrency(): Partial<Record<UpdateKind, number>> {
  const values: Partial<Record<UpdateKind, number>> = {}
  for (const kind of Object.keys(updateConcurrencyLimits) as UpdateKind[]) {
    try {
      const value = Number(window.localStorage.getItem(concurrencyPreference(kind)))
      if (validUpdateConcurrency(kind, value)) values[kind] = value
    } catch { /* Storage is unavailable; keep the page usable. */ }
  }
  return values
}

function PoolPreparationProgress({ job }: { job: FullUnionUpdateJob | FullMemberUpdateJob }) {
  const phase = job.preparation
  if (job.status !== 'running' || !phase || !Number.isInteger(phase.total) || phase.total < 1
    || !Number.isInteger(phase.completed) || phase.completed < 0 || phase.completed > phase.total) return null
  return <div className="admin-update-preparation" role="status">
    <span>校验完成 · {phase.completed === phase.total ? '正在分配任务' : '正在核对跨服范围'}</span>
    <span>{phase.completed}/{phase.total}</span>
    <progress aria-label="跨服范围核对进度" max={phase.total} value={phase.completed} />
  </div>
}

export function AdminPage() {
  const { user, loading } = useAuth()
  const [activeSection, setActiveSection] = useState<AdminSectionId>(initialAdminSection)
  const activeSectionRef = useRef(activeSection)
  activeSectionRef.current = activeSection
  const readRequestStateRef = useRef(createAdminReadRequestState(activeSection))
  const readSingleFlightRef = useRef(new AdminReadSingleFlight())
  const focusRatingCollection = useRef(false)
  const [coverage, setCoverage] = useState<CrossCoverage | null>(null)
  const [dailyUpdateStatus, setDailyUpdateStatus] = useState<AdminDailyUpdateStatus | null>(null)
  const [siteStats, setSiteStats] = useState<AdminSiteStats | null>(null)
  const [backendDefaults, setBackendDefaults] = useState<Partial<Record<UpdateKind, number>>>({})
  const [starting, setStarting] = useState<Partial<Record<UpdateKind, boolean>>>({})
  const [backendLimits, setBackendLimits] = useState<Partial<Record<UpdateKind, number>>>({})
  const [acceptedConcurrency, setAcceptedConcurrency] = useState<Partial<Record<UpdateKind, { id: string; value?: number }>>>({})
  const [updateConcurrency, setUpdateConcurrency] = useState(loadUpdateConcurrency)
  const [activeRatingJobId, setActiveRatingJobId] = useState<string | null>(null)
  const [activeRatingMode, setActiveRatingMode] = useState<RatingUpdateMode | null>(null)
  const [ratingJob, setRatingJob] = useState<RatingUpdateJob | null>(null)
  const [activeFullUnionJobId, setActiveFullUnionJobId] = useState<string | null>(null)
  const [activeFullUnionMode, setActiveFullUnionMode] = useState<BulkUpdateMode | null>(null)
  const [fullUnionJob, setFullUnionJob] = useState<FullUnionUpdateJob | null>(null)
  const [activeFullMemberJobId, setActiveFullMemberJobId] = useState<string | null>(null)
  const [activeFullMemberMode, setActiveFullMemberMode] = useState<BulkUpdateMode | null>(null)
  const [fullMemberJob, setFullMemberJob] = useState<FullMemberUpdateJob | null>(null)
  const [collectionControlReady, setCollectionControlReady] = useState(false)
  const [collectionControlError, setCollectionControlError] = useState<string | null>(null)
  const [stopPending, setStopPending] = useState<'union' | 'member' | null>(null)
  const [loadError, setLoadError] = useState<{ section: string; generation: number; message: string } | null>(null)
  const [jobError, setJobError] = useState<string | null>(null)
  const [pollErrors, setPollErrors] = useState<Partial<Record<UpdateKind, string>>>({})
  const [ok, setOk] = useState<string | null>(null)

  const isAdmin = user?.role === 'admin'

  useEffect(() => {
    if (!isAdmin || activeSection !== 'admin-collection') return
    let cancelled = false
    let pending = false
    setCollectionControlReady(false)
    const restore = async () => {
      if (pending || isPageHidden()) return
      pending = true
      try {
        const { jobs, ratingJob: rating, concurrencyLimits, concurrencyDefaults } = await fetchActiveFullPoolJobs()
        if (cancelled) return
        setBackendLimits(concurrencyLimits ?? {})
        setBackendDefaults(concurrencyDefaults ?? {})
        const receipts: typeof acceptedConcurrency = {}
        for (const job of jobs) {
          if (job.kind === 'union') {
            setFullUnionJob(prev => prev?.id === job.jobId ? prev : null)
            setActiveFullUnionJobId(job.jobId)
            setActiveFullUnionMode(job.mode ?? 'all-existing')
          } else if (job.kind === 'member') {
            setFullMemberJob(prev => prev?.id === job.jobId ? prev : null)
            setActiveFullMemberJobId(job.jobId)
            setActiveFullMemberMode(job.mode ?? 'all-existing')
          } else continue
          receipts[job.kind] = { id: job.jobId, value: job.concurrency }
        }
        if (rating) {
          setRatingJob(prev => prev?.id === rating.jobId ? prev : null)
          setActiveRatingJobId(rating.jobId)
          setActiveRatingMode(rating.mode)
          receipts.rating = { id: rating.jobId, value: rating.concurrency }
        }
        if (jobs.length || rating) setAcceptedConcurrency(prev => ({ ...prev, ...receipts }))
        setCollectionControlReady(true)
        setCollectionControlError(null)
      } catch {
        if (!cancelled) {
          setCollectionControlReady(false)
          setCollectionControlError('无法确认后台任务状态，已暂禁新建批量任务；现有任务未视为结束，停止按钮仍可使用。正在重试读取。')
        }
      } finally { pending = false }
    }
    void restore()
    const timer = window.setInterval(() => void restore(), 5000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [isAdmin, activeSection])

  useEffect(() => {
    if (activeSection !== 'admin-collection' || !focusRatingCollection.current) return
    focusRatingCollection.current = false
    document.getElementById('admin-rating-collection')?.scrollIntoView({ block: 'start' })
  }, [activeSection])

  const runAdminRead = useCallback(async <T,>(
    section: AdminSectionId,
    request: () => Promise<T>,
    apply: (value: T) => void,
  ): Promise<void> => {
    const context = captureAdminReadRequest(readRequestStateRef.current, section)
    try {
      const value = await readSingleFlightRef.current.run(section, request)
      if (activeSectionRef.current === section) {
        apply(value)
        const current = readRequestStateRef.current
        const next = succeedAdminReadRequest(current, context)
        if (next !== current) {
          readRequestStateRef.current = next
          setLoadError(next.loadError)
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : '加载管理员数据失败'
      const current = readRequestStateRef.current
      if (activeSectionRef.current === section) {
        const next = failAdminReadRequest(current, context, message)
        if (next !== current) {
          readRequestStateRef.current = next
          setLoadError(next.loadError)
        }
      }
      throw error
    }
  }, [])

  const refreshCollectionData = useCallback(() => runAdminRead(
    'admin-collection',
    fetchLocalCrossCoverage,
    setCoverage,
  ), [runAdminRead])

  const refreshDailyUpdateStatus = useCallback(() => runAdminRead(
    'admin-daily-updates',
    fetchAdminDailyUpdateStatus,
    setDailyUpdateStatus,
  ), [runAdminRead])

  const refreshSiteStats = useCallback(() => runAdminRead(
    'admin-overview',
    fetchAdminSiteStats,
    setSiteStats,
  ), [runAdminRead])

  useEffect(() => {
    const previous = readRequestStateRef.current
    const next = activateAdminReadSection(previous, activeSection)
    if (next !== previous) {
      readRequestStateRef.current = next
      setLoadError(next.loadError)
    }
    if (!isAdmin) return
    const request = activeSection === 'admin-overview'
      ? refreshSiteStats()
      : activeSection === 'admin-daily-updates'
        ? refreshDailyUpdateStatus()
        : activeSection === 'admin-collection'
          ? refreshCollectionData()
          : Promise.resolve()
    void request.catch(() => undefined)
  }, [activeSection, isAdmin, refreshCollectionData, refreshDailyUpdateStatus, refreshSiteStats])

  useEffect(() => {
    if (!isAdmin) return
    const timer = window.setInterval(() => {
      if (isPageHidden()) return
      if (activeSection === 'admin-overview') void refreshSiteStats().catch(() => undefined)
      if (activeSection === 'admin-daily-updates') void refreshDailyUpdateStatus().catch(() => undefined)
    }, 30_000)
    return () => window.clearInterval(timer)
  }, [activeSection, isAdmin, refreshDailyUpdateStatus, refreshSiteStats])

  useEffect(() => {
    if (!isAdmin) return
    const onVisible = () => {
      if (isPageHidden()) return
      if (activeSection === 'admin-overview') void refreshSiteStats().catch(() => undefined)
      if (activeSection === 'admin-daily-updates') void refreshDailyUpdateStatus().catch(() => undefined)
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [activeSection, isAdmin, refreshDailyUpdateStatus, refreshSiteStats])

  useEffect(() => {
    if (!activeRatingJobId) return
    const jobId = activeRatingJobId
    let cancelled = false
    let pending = false
    const poll = async () => {
      if (pending || cancelled || isPageHidden()) return
      pending = true
      try {
        const job = await fetchRatingUpdateJob(jobId)
        if (cancelled) return
        setPollErrors(prev => prev.rating ? { ...prev, rating: undefined } : prev)
        setRatingJob(job)
        if (job.status === 'running') return
        setActiveRatingJobId(null)
        setActiveRatingMode(null)
        if (job.status === 'success') {
          setOk(`成员评级更新结束：成功 ${job.success}，跳过 ${job.skipped}。`)
        } else {
          setJobError(`成员评级更新结束：成功 ${job.success}，失败 ${job.failed}，跳过 ${job.skipped}。`)
        }
        await refreshCollectionData().catch(() => undefined)
      } catch (e) {
        if (!cancelled) {
          // A transient failure is not a terminal job status.
          if ((e as { status?: number })?.status === 404) {
            setActiveRatingJobId(null)
            setActiveRatingMode(null)
            setPollErrors(prev => ({ ...prev, rating: undefined }))
            setJobError('后台已找不到这次成员评级任务，请检查任务记录。')
          } else {
            setPollErrors(prev => ({ ...prev, rating: '成员评级进度暂时不可用，正在重试。' }))
          }
        }
      } finally { pending = false }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 2000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [activeRatingJobId, refreshCollectionData])

  useEffect(() => {
    if (!activeFullUnionJobId) return
    const jobId = activeFullUnionJobId
    let cancelled = false
    let pending = false
    const poll = async () => {
      if (pending || cancelled || isPageHidden()) return
      pending = true
      try {
        const job = await fetchFullUnionUpdateJob(jobId)
        if (cancelled) return
        setPollErrors(prev => prev.union ? { ...prev, union: undefined } : prev)
        setFullUnionJob(job)
        if (job.status === 'running' || job.status === 'stopping') return
        setActiveFullUnionJobId(null)
        setActiveFullUnionMode(null)
        if (job.status === 'success' || job.status === 'stopped') {
          setOk(job.message)
        } else {
          setJobError(job.message)
        }
        await refreshCollectionData().catch(() => undefined)
      } catch {
        if (!cancelled) setPollErrors(prev => ({ ...prev, union: '战力更新进度暂时不可用，正在重试。' }))
      } finally { pending = false }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 2000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [activeFullUnionJobId, refreshCollectionData])

  useEffect(() => {
    if (!activeFullMemberJobId) return
    const jobId = activeFullMemberJobId
    let cancelled = false
    let pending = false
    const poll = async () => {
      if (pending || cancelled || isPageHidden()) return
      pending = true
      try {
        const job = await fetchFullMemberUpdateJob(jobId)
        if (cancelled) return
        setPollErrors(prev => prev.member ? { ...prev, member: undefined } : prev)
        setFullMemberJob(job)
        if (job.status === 'running' || job.status === 'stopping') return
        setActiveFullMemberJobId(null)
        setActiveFullMemberMode(null)
        if (job.status === 'success' || job.status === 'stopped') {
          setOk(job.message)
        } else {
          setJobError(job.message)
        }
        await refreshCollectionData().catch(() => undefined)
      } catch {
        if (!cancelled) setPollErrors(prev => ({ ...prev, member: '成员更新进度暂时不可用，正在重试。' }))
      } finally { pending = false }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 2000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [activeFullMemberJobId, refreshCollectionData])

  const regionOrderById = useMemo(() => {
    const map = new Map<number, number>()
    for (const row of coverage?.rows || []) map.set(row.id, row.sortOrder)
    return map
  }, [coverage])

  const sortedRatingResults = useMemo(
    () => sortByCrossRegionId(
      ratingJob?.results || [],
      (row) => row.regionId,
      (row) => regionOrderById.get(Number(row.regionId || 0)),
    ),
    [ratingJob, regionOrderById],
  )

  function canStartUpdate(kind: UpdateKind) {
    const selected = updateConcurrency[kind]
    if (selected === undefined) return true
    const limit = backendLimits[kind]
    if (validUpdateConcurrency(kind, limit) && selected <= limit) return true
    setJobError(limit ? '当前后台最多支持 ' + limit + ' 并发，请重新选择。'
      : '后台暂未确认支持自选并发，任务未启动。请刷新页面或重启后台后再试。')
    return false
  }

  function concurrencyPicker(kind: UpdateKind, label: string, disabled: boolean) {
    const activeId = { union: activeFullUnionJobId, member: activeFullMemberJobId, rating: activeRatingJobId }[kind]
    const receipt = acceptedConcurrency[kind]
    const current = activeId && receipt?.id === activeId ? receipt : undefined
    const fallback = backendDefaults[kind]
    const limit = backendLimits[kind]
    const reported = kind === 'rating' ? ratingJob?.concurrency
      : kind === 'union' ? fullUnionJob?.poolSize : fullMemberJob?.poolSize
    return (
      <label className="admin-update-concurrency">
        并发
        <select
          aria-label={label + '并发数'}
          value={updateConcurrency[kind] ?? ''}
          disabled={disabled || starting[kind]}
          onChange={event => {
            const value = event.currentTarget.value
            const size = value === '' ? undefined : Number(value)
            if (size !== undefined && !validUpdateConcurrency(kind, size)) return
            setUpdateConcurrency(previous => ({ ...previous, [kind]: size }))
            try {
              if (size === undefined) window.localStorage.removeItem(concurrencyPreference(kind))
              else window.localStorage.setItem(concurrencyPreference(kind), String(size))
            } catch {
              setJobError('当前浏览器无法保存选择，本次设置仅在当前页面有效。')
            }
          }}
        >
          <option value="">{validUpdateConcurrency(kind, fallback) ? `默认 (${fallback})` : '默认'}</option>
          {Array.from({ length: updateConcurrencyLimits[kind] }, (_, index) => (
            <option key={index + 1} value={index + 1} disabled={limit !== undefined && index + 1 > limit}>{index + 1}</option>
          ))}
        </select>
        {current && <small role="status">
          {validUpdateConcurrency(kind, current.value) ? `后台已采用上限 ${current.value}` : '后台未回传并发数'}
          {validUpdateConcurrency(kind, reported) && (kind === 'rating' ? ` · 实际分配 ${reported}` : ` · 可用账号 ${reported}`)}
        </small>}
      </label>
    )
  }

  async function onRatingUpdate(mode: RatingUpdateMode) {
    setJobError(null)
    setOk(null)
    try {
      const onlyPendingMonth = mode === 'only-pending-month'
      if (!canStartUpdate('rating')) return
      setStarting(prev => ({ ...prev, rating: true }))
      const job = await startMonthlyRatingUpdate({ onlyPendingMonth, concurrency: updateConcurrency.rating })
      setAcceptedConcurrency(previous => ({ ...previous, rating: { id: job.jobId, value: job.concurrency } }))
      setActiveRatingJobId(job.jobId)
      setActiveRatingMode(mode)
      setRatingJob({
        id: job.jobId,
        type: 'rating-monthly-update',
        mode,
        status: 'running',
        createdAt: new Date().toISOString(),
        finishedAt: null,
        message: onlyPendingMonth ? '正在启动本月待评级补全更新' : '正在启动全部成员评级及名额更新',
        total: 0,
        success: 0,
        failed: 0,
        skipped: 0,
        results: [],
      })
    } catch (e) {
      setActiveRatingMode(null)
      setJobError(e instanceof Error ? e.message : '启动成员评级更新失败')
    } finally { setStarting(prev => ({ ...prev, rating: false })) }
  }

  async function onStopFullPool(kind: 'union' | 'member') {
    const id = kind === 'union' ? activeFullUnionJobId : activeFullMemberJobId
    if (!id || stopPending) return
    setStopPending(kind)
    setJobError(null)
    try {
      const result = await stopFullPoolUpdate(kind, id)
      if (kind === 'union') setFullUnionJob(current => current?.id === id ? { ...current, status: result.status, message: '停止请求已接收，正在确认采集进程退出；已入库数据保留' } : current)
      else setFullMemberJob(current => current?.id === id ? { ...current, status: result.status, message: '停止请求已接收，正在确认采集进程退出；已入库数据保留' } : current)
      // Keep polling and keep the active ID until the authoritative job says
      // stopped. A successful POST alone is not proof that the child is gone.
    } catch (e) {
      setJobError(e instanceof Error ? e.message : '停止尚未确认，请重试；任务没有被标记为已停止')
    } finally { setStopPending(null) }
  }

  async function onFullUnionUpdate(mode: BulkUpdateMode) {
    setJobError(null)
    setOk(null)
    try {
      const onlyPendingToday = mode === 'only-pending-today'
      if (!canStartUpdate('union')) return
      setStarting(prev => ({ ...prev, union: true }))
      const job = await startFullUnionUpdate({ onlyPendingToday, concurrency: updateConcurrency.union })
      setAcceptedConcurrency(previous => ({ ...previous, union: { id: job.jobId, value: job.concurrency } }))
      setActiveFullUnionJobId(job.jobId)
      setActiveFullUnionMode(mode)
      setFullUnionJob({
        id: job.jobId,
        type: 'full-union-update',
        mode,
        status: 'running',
        createdAt: new Date().toISOString(),
        finishedAt: null,
        message: onlyPendingToday ? '正在补充今日未成功的妖盟战力' : '正在启动全妖盟战力更新',
        total: 0,
        completed: 0,
        success: 0,
        unavailable: 0,
        failed: 0,
        stale: 0,
      })
    } catch (e) {
      setJobError(e instanceof Error ? e.message : '启动全妖盟更新失败')
    } finally { setStarting(prev => ({ ...prev, union: false })) }
  }

  async function onFullMemberUpdate(mode: BulkUpdateMode) {
    setJobError(null)
    setOk(null)
    try {
      const onlyPendingToday = mode === 'only-pending-today'
      if (!canStartUpdate('member')) return
      setStarting(prev => ({ ...prev, member: true }))
      const job = await startFullMemberUpdate({ onlyPendingToday, concurrency: updateConcurrency.member })
      setAcceptedConcurrency(previous => ({ ...previous, member: { id: job.jobId, value: job.concurrency } }))
      setActiveFullMemberJobId(job.jobId)
      setActiveFullMemberMode(mode)
      setFullMemberJob({
        id: job.jobId,
        type: 'full-member-update',
        mode,
        status: 'running',
        phase: 'sessions',
        createdAt: new Date().toISOString(),
        finishedAt: null,
        message: onlyPendingToday ? '正在补充今日未成功的成员数据' : '正在启动全妖盟成员更新',
        unionTotal: 0,
        unionCompleted: 0,
        unionSuccess: 0,
        unionFailed: 0,
        memberTotal: 0,
        memberCompleted: 0,
        attributeSuccess: 0,
        attributeFailed: 0,
      })
    } catch (e) {
      setJobError(e instanceof Error ? e.message : '启动全成员更新失败')
    } finally { setStarting(prev => ({ ...prev, member: false })) }
  }

  if (loading) return <div className="empty">加载中…</div>

  if (!user) {
    return (
      <div className="empty">
        <p>管理员板块需要登录。</p>
        <Link to="/login" className="btn">去登录</Link>
      </div>
    )
  }

  if (!isAdmin) {
    return <div className="empty"><p className="error">当前账号不是管理员，无法访问管理员板块。</p></div>
  }

  return (
    <div className="admin-workspace">
      <AdminSidebar activeSection={activeSection} onSelect={setActiveSection} />
      <div className="admin-workspace-main">
      {loadError?.section === activeSection && <p className="error">{loadError.message}</p>}
      {jobError && <p className="error">{jobError}</p>}
      {activeSection === 'admin-collection' && collectionControlError && <p className="error" role="alert">{collectionControlError}</p>}
      {activeSection === 'admin-collection' && Object.entries(pollErrors).map(([kind, message]) =>
        message && <p className="error" role="alert" key={kind}>{message}</p>)}
      {ok && <p className="hint">{ok}</p>}

      <Suspense fallback={<p className="hint" role="status">正在加载管理模块…</p>}>
      {activeSection === 'admin-overview' && <section className="section admin-site-overview">
        <div className="toolbar admin-site-overview__header">
          <div>
            <h2>站点运营概览</h2>
            <span className="hint">
              {siteStats ? `${siteStats.date} · ${formatDate(siteStats.generatedAt, true)} 更新` : '正在读取统计数据…'}
            </span>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void refreshSiteStats().catch(() => undefined)}
          >
            刷新
          </button>
        </div>
        <div className="grid-stats" aria-live="polite">
          <AdminStat label="今日点击" value={siteStats ? formatNumber(siteStats.todayClicks) : '—'} />
          <AdminStat label="今日浏览" value={siteStats ? formatNumber(siteStats.todayPageViews) : '—'} />
          <AdminStat label="今日注册" value={siteStats ? formatNumber(siteStats.todayRegistrations) : '—'} />
          <AdminStat label="用户总数" value={siteStats ? formatNumber(siteStats.totalUsers) : '—'} />
          <AdminStat label="会员用户" value={siteStats ? formatNumber(siteStats.memberUsers) : '—'} />
          <AdminStat label="有效会话" value={siteStats ? formatNumber(siteStats.activeSessions) : '—'} />
        </div>
      </section>}

      {activeSection === 'admin-users' && (
        <AdminUserPanel />
      )}

      {activeSection === 'admin-memberships' && (
        <AdminMembershipPanel />
      )}

      {activeSection === 'admin-alliance-tags' && (
        <AdminAllianceTagPanel />
      )}

      {activeSection === 'admin-alliances' && (
        <AdminAllianceManagementPanel />
      )}

      {activeSection === 'admin-guild-overviews' && (
        <AdminGuildOverviewsPanel />
      )}

      {activeSection === 'admin-cross-accounts' && (
        <AdminCrossAccountPanel />
      )}

      {activeSection === 'admin-rating-management' && (
        <AdminRatingManagementPanel
          onOpenAccounts={() => setActiveSection('admin-cross-accounts')}
          onOpenCollection={() => {
            focusRatingCollection.current = true
            setActiveSection('admin-collection')
          }}
        />
      )}

      {activeSection === 'admin-daily-updates' && (
      <AdminDailyUpdatePanel
        status={dailyUpdateStatus}
        onRefresh={refreshDailyUpdateStatus}
      />
      )}

      {activeSection === 'admin-jiuyou' && (
        <>
          <div id="admin-jiuyou-batch-entry" />
          <AdminJiuyouPanel batchEntryTargetId="admin-jiuyou-batch-entry" />
        </>
      )}
      {activeSection === 'admin-guixu' && <AdminGuixuPanel />}
      {activeSection === 'admin-latest-power' && <AdminLatestPowerPanel />}
      {activeSection === 'admin-announcements' && <AdminSiteAnnouncementsPanel />}
      {activeSection === 'admin-release-notes' && (
        <AdminReleaseNotesPanel />
      )}
      </Suspense>

      {activeSection === 'admin-collection' && <div className="admin-collection-page">
      <section className="section">
        <div className="grid-stats">
          <AdminStat label="已知跨服" value={formatNumber(coverage?.summary.total ?? 0)} />
          <AdminStat label="已采集" value={formatNumber(coverage?.summary.covered ?? 0)} />
          <AdminStat label="缺失" value={formatNumber(coverage?.summary.missing ?? 0)} />
        </div>
      </section>

      <section className="section">
        <div className="toolbar">
          <h2 style={{ margin: 0 }}>全妖盟战力更新</h2>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {concurrencyPicker('union', '全妖盟战力更新', Boolean(activeFullUnionJobId))}
            <button
              className="btn btn-ghost"
              type="button"
              disabled={Boolean(!collectionControlReady || starting.union || activeFullUnionJobId)}
              onClick={() => void onFullUnionUpdate('only-pending-today')}
            >
              {activeFullUnionJobId && activeFullUnionMode === 'only-pending-today' ? '更新中…' : '更新今日未成功'}
            </button>
            <button
              className="btn"
              type="button"
              disabled={Boolean(!collectionControlReady || starting.union || activeFullUnionJobId)}
              onClick={() => void onFullUnionUpdate('all-existing')}
            >
              {activeFullUnionJobId && activeFullUnionMode === 'all-existing' ? '更新中…' : '更新全部妖盟'}
            </button>
            {activeFullUnionJobId ? (
              <button className="btn btn-ghost" type="button" disabled={stopPending !== null}
                onClick={() => void onStopFullPool('union')}>
                {stopPending === 'union' ? '正在请求停止…' : fullUnionJob?.status === 'stopping' ? '停止中（可重试）' : '停止战力更新'}
              </button>
            ) : null}
          </div>
        </div>
        {fullUnionJob && (
          <div className="card" style={{ marginTop: '1rem' }}>
            <div className="grid-stats">
              <AdminStat label="进度" value={`${formatNumber(fullUnionJob.completed)}/${formatNumber(fullUnionJob.total)}`} />
              <AdminStat label="有效" value={formatNumber(fullUnionJob.success)} />
              <AdminStat label="沿用旧值" value={formatNumber(fullUnionJob.stale)} />
              <AdminStat label="失败" value={formatNumber(fullUnionJob.failed)} />
            </div>
            <PoolValidationProgress
              validation={fullUnionJob.validation}
              jobStatus={fullUnionJob.status}
              legacyValidationActive={fullUnionJob.status === 'running' && /(?:验证|校验).*账号池|账号池.*(?:验证|校验)/.test(fullUnionJob.message)}
            />
            <PoolPreparationProgress job={fullUnionJob} />
            <progress
              aria-label="妖盟战力进度"
              max={Math.max(1, fullUnionJob.total)}
              value={Math.min(fullUnionJob.completed, Math.max(1, fullUnionJob.total))}
              style={{ width: '100%' }}
            />
            <p className="hint">{fullUnionJob.message}</p>
          </div>
        )}
      </section>

      <section className="section">
        <div className="toolbar">
          <h2 style={{ margin: 0 }}>全妖盟成员每日更新</h2>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {concurrencyPicker('member', '全妖盟成员每日更新', Boolean(activeFullMemberJobId))}
            <button
              className="btn btn-ghost"
              type="button"
              disabled={Boolean(!collectionControlReady || starting.member || activeFullMemberJobId)}
              onClick={() => void onFullMemberUpdate('only-pending-today')}
            >
              {activeFullMemberJobId && activeFullMemberMode === 'only-pending-today' ? '更新中…' : '更新今日未成功'}
            </button>
            <button
              className="btn"
              type="button"
              disabled={Boolean(!collectionControlReady || starting.member || activeFullMemberJobId)}
              onClick={() => void onFullMemberUpdate('all-existing')}
            >
              {activeFullMemberJobId && activeFullMemberMode === 'all-existing' ? '更新中…' : '更新全部成员'}
            </button>
            {activeFullMemberJobId ? (
              <button className="btn btn-ghost" type="button" disabled={stopPending !== null}
                onClick={() => void onStopFullPool('member')}>
                {stopPending === 'member' ? '正在请求停止…' : fullMemberJob?.status === 'stopping' ? '停止中（可重试）' : '停止成员更新'}
              </button>
            ) : null}
          </div>
        </div>
        {fullMemberJob && (
          <div className="card" style={{ marginTop: '1rem' }}>
            <div className="grid-stats">
              <AdminStat
                label="妖盟清单"
                value={`${formatNumber(fullMemberJob.unionCompleted)}/${formatNumber(fullMemberJob.unionTotal)}`}
              />
              <AdminStat label="清单失败" value={formatNumber(fullMemberJob.unionFailed)} />
              <AdminStat
                label="成员六维"
                value={`${formatNumber(fullMemberJob.memberCompleted)}/${formatNumber(fullMemberJob.memberTotal)}`}
              />
              <AdminStat label="六维失败" value={formatNumber(fullMemberJob.attributeFailed)} />
              <AdminStat label="参与账号" value={formatNumber(fullMemberJob.participatingAccountCount ?? 0)} />
              <AdminStat
                label="已入库"
                value={`${formatNumber(fullMemberJob.persistedUnionCount ?? 0)} 盟 / ${formatNumber(fullMemberJob.persistedMemberCount ?? 0)} 人`}
              />
            </div>
            <PoolValidationProgress
              validation={fullMemberJob.validation}
              jobStatus={fullMemberJob.status}
              legacyValidationActive={fullMemberJob.phase === 'sessions'
                && (fullMemberJob.status === 'running' || fullMemberJob.status === 'stopping')}
            />
            <PoolPreparationProgress job={fullMemberJob} />
            <progress
              aria-label="妖盟清单进度"
              max={Math.max(1, fullMemberJob.unionTotal)}
              value={Math.min(fullMemberJob.unionCompleted, Math.max(1, fullMemberJob.unionTotal))}
              style={{ width: '100%' }}
            />
            <progress
              aria-label="成员属性进度"
              max={Math.max(1, fullMemberJob.memberTotal)}
              value={Math.min(fullMemberJob.memberCompleted, Math.max(1, fullMemberJob.memberTotal))}
              style={{ width: '100%', marginTop: '0.75rem' }}
            />
            <p className="hint">{fullMemberJob.message}</p>
            {!!fullMemberJob.participatingAccounts?.length && (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th className="num">序号</th>
                      <th>采集账号</th>
                      <th className="num">区服</th>
                      <th>会话</th>
                      <th className="num">妖盟进度</th>
                      <th className="num">已入库</th>
                    </tr>
                  </thead>
                  <tbody>
                    {fullMemberJob.participatingAccounts.map((account) => (
                      <tr key={account.accountId}>
                        <td className="num">{account.slot}</td>
                        <td>{account.accountId}</td>
                        <td className="num">{account.regionId}</td>
                        <td>{account.sessionSource === 'refreshed' ? '已刷新' : '已有 JSON'}</td>
                        <td className="num">
                          {formatNumber(account.completedUnionCount)}/{formatNumber(account.assignedUnionCount)}
                        </td>
                        <td className="num">
                          {formatNumber(account.persistedUnionCount)} 盟 / {formatNumber(account.persistedMemberCount)} 人
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      <section className="section" id="admin-rating-collection" style={{ scrollMarginTop: '5rem' }}>
        <div className="toolbar">
          <h2 style={{ margin: 0 }}>成员评级更新</h2>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {concurrencyPicker('rating', '成员评级更新', Boolean(activeRatingJobId))}
            <button
              className="btn btn-ghost"
              type="button"
              disabled={Boolean(!collectionControlReady || starting.rating || activeRatingJobId)}
              onClick={() => void onRatingUpdate('only-pending-month')}
            >
              {activeRatingJobId && activeRatingMode === 'only-pending-month' ? '更新中…' : '更新本月待补全'}
            </button>
            <button
              className="btn"
              type="button"
              disabled={Boolean(!collectionControlReady || starting.rating || activeRatingJobId)}
              onClick={() => void onRatingUpdate('all-rating')}
            >
              {activeRatingJobId && activeRatingMode === 'all-rating' ? '更新中…' : '一键更新所有'}
            </button>
          </div>
        </div>
        {ratingJob && (
          <div className="card" style={{ marginTop: '1rem' }}>
            <div className="grid-stats">
              <AdminStat label="总数" value={formatNumber(ratingJob.total)} />
              <AdminStat label="成功" value={formatNumber(ratingJob.success)} />
              <AdminStat label="失败" value={formatNumber(ratingJob.failed)} />
              <AdminStat label="跳过" value={formatNumber(ratingJob.skipped)} />
            </div>
            <p className="hint">{ratingJob.message}</p>
            {!!sortedRatingResults.length && (
              <div className="table-wrap">
                <table className="data">
                  <thead>
                    <tr>
                      <th className="num">regionId</th>
                      <th>跨服</th>
                      <th>状态</th>
                      <th>说明</th>
                      <th>完成时间</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedRatingResults.map((row) => (
                      <tr key={`${row.accountId}-${row.regionId}-${row.startedAt || ''}`}>
                        <td className="num">{row.regionId || '—'}</td>
                        <td>{row.crossServerName || row.accountId || '—'}</td>
                        <td>{row.status === 'success' ? '成功' : row.status === 'failed' ? '失败' : '跳过'}</td>
                        <td>{row.message || '—'}</td>
                        <td>{row.finishedAt ? formatDate(row.finishedAt, true) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>
      <Suspense fallback={null}><AdminManualRatingBlockLauncher /></Suspense>
      <Suspense fallback={null}><AdminManualRatingBackfillPanel /></Suspense>
      </div>}
      </div>
    </div>
  )
}

function AdminStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="card">
      <div className="card-body">
        <div className="card-title">{label}</div>
        <div className="card-value">{value}</div>
      </div>
    </div>
  )
}
