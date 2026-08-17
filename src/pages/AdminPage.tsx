import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from '../router'
import { useAuth } from '../auth/AuthContext'
import { AdminMembershipPanel } from '../components/AdminMembershipPanel'
import { AdminAllianceTagPanel } from '../components/AdminAllianceTagPanel'
import { AdminDailyUpdatePanel } from '../components/AdminDailyUpdatePanel'
import { AdminAllianceManagementPanel } from '../components/AdminAllianceManagementPanel'
import { AdminCrossAccountPanel } from '../components/AdminCrossAccountPanel'
import { AdminJiuyouPanel } from '../components/AdminJiuyouPanel'
import { AdminReleaseNotesPanel } from '../components/AdminReleaseNotesPanel'
import { AdminSidebar, type AdminSectionId } from '../components/AdminSidebar'
import { AdminUserPanel } from '../components/AdminUserPanel'
import { fetchAdminSiteStats } from '../api/endpoints'
import type { AdminSiteStats } from '../api/types'
import {
  fetchAdminDailyUpdateStatus,
  fetchCollectionJob,
  fetchCrossAccounts,
  fetchRatingUpdateJob,
  fetchFullMemberUpdateJob,
  fetchFullUnionUpdateJob,
  fetchLocalCrossCoverage,
  startMonthlyRatingUpdate,
  startFullMemberUpdate,
  startFullUnionUpdate,
  startRatingAccountCollection,
} from '../localData/client'
import { sortByCrossRegionId } from '../localData/sort'
import type {
  AdminDailyUpdateStatus,
  CrossCoverage,
  BulkUpdateMode,
  FullMemberUpdateJob,
  FullUnionUpdateJob,
  RatingUpdateJob,
  RatingUpdateMode,
  CollectionJob,
  SafeCrossAccount,
} from '../localData/types'
import { formatDate, formatNumber } from '../utils/format'

export function AdminPage() {
  const { user, loading } = useAuth()
  const [activeSection, setActiveSection] = useState<AdminSectionId>('admin-overview')
  const [coverage, setCoverage] = useState<CrossCoverage | null>(null)
  const [accounts, setAccounts] = useState<SafeCrossAccount[]>([])
  const [dailyUpdateStatus, setDailyUpdateStatus] = useState<AdminDailyUpdateStatus | null>(null)
  const [siteStats, setSiteStats] = useState<AdminSiteStats | null>(null)
  const [activeRatingJobId, setActiveRatingJobId] = useState<string | null>(null)
  const [activeRatingMode, setActiveRatingMode] = useState<RatingUpdateMode | null>(null)
  const [ratingJob, setRatingJob] = useState<RatingUpdateJob | null>(null)
  const [activeRatingAccountId, setActiveRatingAccountId] = useState<string | null>(null)
  const [ratingAccountJob, setRatingAccountJob] = useState<CollectionJob | null>(null)
  const [ratingAccountQuery, setRatingAccountQuery] = useState('')
  const [ratingAccountStatus, setRatingAccountStatus] = useState<'all' | 'pending' | 'ready' | 'review'>('all')
  const [activeFullUnionJobId, setActiveFullUnionJobId] = useState<string | null>(null)
  const [activeFullUnionMode, setActiveFullUnionMode] = useState<BulkUpdateMode | null>(null)
  const [fullUnionJob, setFullUnionJob] = useState<FullUnionUpdateJob | null>(null)
  const [activeFullMemberJobId, setActiveFullMemberJobId] = useState<string | null>(null)
  const [activeFullMemberMode, setActiveFullMemberMode] = useState<BulkUpdateMode | null>(null)
  const [fullMemberJob, setFullMemberJob] = useState<FullMemberUpdateJob | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  const isAdmin = user?.role === 'admin'

  const refreshCollectionData = useCallback(async () => {
    const [coverageData, accountRows] = await Promise.all([
      fetchLocalCrossCoverage(),
      fetchCrossAccounts(),
    ])
    setCoverage(coverageData)
    setAccounts(accountRows)
  }, [])

  const refreshDailyUpdateStatus = useCallback(async () => {
    setDailyUpdateStatus(await fetchAdminDailyUpdateStatus())
  }, [])

  const refreshSiteStats = useCallback(async () => {
    setSiteStats(await fetchAdminSiteStats())
  }, [])

  useEffect(() => {
    if (!isAdmin) return
    const request = activeSection === 'admin-overview'
      ? refreshSiteStats()
      : activeSection === 'admin-daily-updates'
        ? refreshDailyUpdateStatus()
        : activeSection === 'admin-collection'
          ? refreshCollectionData()
          : Promise.resolve()
    void request.catch((e: unknown) => {
      setError(e instanceof Error ? e.message : '加载管理员数据失败')
    })
  }, [activeSection, isAdmin, refreshCollectionData, refreshDailyUpdateStatus, refreshSiteStats])

  useEffect(() => {
    if (!isAdmin) return
    const timer = window.setInterval(() => {
      if (activeSection === 'admin-overview') void refreshSiteStats().catch(() => undefined)
      if (activeSection === 'admin-daily-updates') void refreshDailyUpdateStatus().catch(() => undefined)
    }, 30_000)
    return () => window.clearInterval(timer)
  }, [activeSection, isAdmin, refreshDailyUpdateStatus, refreshSiteStats])

  useEffect(() => {
    if (!activeRatingJobId) return
    const jobId = activeRatingJobId
    let cancelled = false
    const poll = async () => {
      try {
        const job = await fetchRatingUpdateJob(jobId)
        if (cancelled) return
        setRatingJob(job)
        if (job.status === 'running') return
        setActiveRatingJobId(null)
        setActiveRatingMode(null)
        if (job.status === 'success') {
          setOk(`成员评级更新结束：成功 ${job.success}，跳过 ${job.skipped}。`)
        } else {
          setError(`成员评级更新结束：成功 ${job.success}，失败 ${job.failed}，跳过 ${job.skipped}。`)
        }
        await refreshCollectionData()
      } catch (e) {
        if (!cancelled) {
          setActiveRatingJobId(null)
          setActiveRatingMode(null)
          setError(e instanceof Error ? e.message : '读取成员评级更新状态失败')
        }
      }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 2000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [activeRatingJobId, refreshCollectionData])

  useEffect(() => {
    if (!activeRatingAccountId || !ratingAccountJob) return
    const jobId = ratingAccountJob.id
    let cancelled = false
    const poll = async () => {
      try {
        const job = await fetchCollectionJob(jobId)
        if (cancelled) return
        setRatingAccountJob(job)
        if (job.status === 'running') return
        setActiveRatingAccountId(null)
        if (job.status === 'success') {
          setOk('该跨服评级已更新。')
        } else {
          setError('本次评级更新未完成，请待风控结束后重新采集。')
        }
        await refreshCollectionData()
      } catch (e) {
        if (!cancelled) {
          setActiveRatingAccountId(null)
          setError(e instanceof Error ? e.message : '读取评级更新状态失败')
        }
      }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 2000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [activeRatingAccountId, ratingAccountJob, refreshCollectionData])

  useEffect(() => {
    if (!activeFullUnionJobId) return
    const jobId = activeFullUnionJobId
    let cancelled = false
    const poll = async () => {
      try {
        const job = await fetchFullUnionUpdateJob(jobId)
        if (cancelled) return
        setFullUnionJob(job)
        if (job.status === 'running') return
        setActiveFullUnionJobId(null)
        setActiveFullUnionMode(null)
        if (job.status === 'success') {
          setOk(job.message)
        } else {
          setError(job.message)
        }
        await refreshCollectionData()
      } catch (e) {
        if (!cancelled) {
          setActiveFullUnionJobId(null)
          setActiveFullUnionMode(null)
          setError(e instanceof Error ? e.message : '读取全妖盟更新状态失败')
        }
      }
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
    const poll = async () => {
      try {
        const job = await fetchFullMemberUpdateJob(jobId)
        if (cancelled) return
        setFullMemberJob(job)
        if (job.status === 'running') return
        setActiveFullMemberJobId(null)
        setActiveFullMemberMode(null)
        if (job.status === 'success') {
          setOk(job.message)
        } else {
          setError(job.message)
        }
        await refreshCollectionData()
      } catch (e) {
        if (!cancelled) {
          setActiveFullMemberJobId(null)
          setActiveFullMemberMode(null)
          setError(e instanceof Error ? e.message : '读取全成员更新状态失败')
        }
      }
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

  const ratingAccounts = useMemo(
    () => sortByCrossRegionId(
      accounts.filter((account) => account.ratingAccount === true),
      (account) => Number(account.regionId || 0),
      (account) => regionOrderById.get(Number(account.regionId || 0)),
    ),
    [accounts, regionOrderById],
  )

  const visibleRatingAccounts = useMemo(() => {
    const normalized = ratingAccountQuery.trim().toLocaleLowerCase()
    return ratingAccounts.filter((account) => {
      const failed = account.tokenStatus === 'error' || account.tokenStatus === 'expired'
      const status = account.tokenStatus === 'valid' ? 'ready' : failed ? 'review' : 'pending'
      return (ratingAccountStatus === 'all' || ratingAccountStatus === status)
        && (!normalized || [
          account.id,
          account.label,
          account.crossServerName,
          account.regionId,
          account.serverRange,
        ].some((value) => String(value || '').toLocaleLowerCase().includes(normalized)))
    })
  }, [ratingAccountQuery, ratingAccountStatus, ratingAccounts])

  async function onRatingUpdate(mode: RatingUpdateMode) {
    setError(null)
    setOk(null)
    try {
      const onlyPendingMonth = mode === 'only-pending-month'
      const job = await startMonthlyRatingUpdate({ onlyPendingMonth })
      setActiveRatingJobId(job.jobId)
      setActiveRatingMode(mode)
      setRatingJob({
        id: job.jobId,
        type: 'rating-monthly-update',
        mode,
        status: 'running',
        createdAt: new Date().toISOString(),
        finishedAt: null,
        message: onlyPendingMonth ? '正在启动本月未成功评级更新' : '正在启动全部成员评级更新',
        total: 0,
        success: 0,
        failed: 0,
        skipped: 0,
        results: [],
      })
    } catch (e) {
      setActiveRatingMode(null)
      setError(e instanceof Error ? e.message : '启动成员评级更新失败')
    }
  }

  async function onRatingAccountCollection(account: SafeCrossAccount) {
    setError(null)
    setOk(null)
    try {
      const job = await startRatingAccountCollection(account.id)
      setActiveRatingAccountId(account.id)
      setRatingAccountJob({
        id: job.jobId,
        type: 'rating-account-update',
        accountId: account.id,
        regionId: Number(account.regionId || 0),
        status: 'running',
        createdAt: new Date().toISOString(),
        finishedAt: null,
        message: '正在更新评级数据',
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : '启动评级更新失败')
    }
  }

  async function onFullUnionUpdate(mode: BulkUpdateMode) {
    setError(null)
    setOk(null)
    try {
      const onlyPendingToday = mode === 'only-pending-today'
      const job = await startFullUnionUpdate({ onlyPendingToday })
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
      setError(e instanceof Error ? e.message : '启动全妖盟更新失败')
    }
  }

  async function onFullMemberUpdate(mode: BulkUpdateMode) {
    setError(null)
    setOk(null)
    try {
      const onlyPendingToday = mode === 'only-pending-today'
      const job = await startFullMemberUpdate({ onlyPendingToday })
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
      setError(e instanceof Error ? e.message : '启动全成员更新失败')
    }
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
      <header className="admin-workspace-hero">
        <div>
          <span>WENDINGTAI ADMIN</span>
          <h1 className="page-title">管理工作台</h1>
          <p>站点运营与数据维护</p>
        </div>
        <strong>{user.role_name}</strong>
      </header>

      {error && <p className="error">{error}</p>}
      {ok && <p className="hint">{ok}</p>}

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
            onClick={() => void refreshSiteStats().catch((e: unknown) => {
              setError(e instanceof Error ? e.message : '刷新运营统计失败')
            })}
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

      {activeSection === 'admin-cross-accounts' && (
        <AdminCrossAccountPanel />
      )}

      {activeSection === 'admin-daily-updates' && (
      <AdminDailyUpdatePanel
        status={dailyUpdateStatus}
        onRefresh={refreshDailyUpdateStatus}
      />
      )}

      {activeSection === 'admin-jiuyou' && (
        <AdminJiuyouPanel />
      )}
      {activeSection === 'admin-release-notes' && (
        <AdminReleaseNotesPanel />
      )}

      {activeSection === 'admin-collection' && <div className="admin-collection-page">
      <section className="section">
        <div className="grid-stats">
          <AdminStat label="已知跨服" value={formatNumber(coverage?.summary.total ?? 0)} />
          <AdminStat label="已采集" value={formatNumber(coverage?.summary.covered ?? 0)} />
          <AdminStat label="缺失" value={formatNumber(coverage?.summary.missing ?? 0)} />
          <AdminStat label="已录账号" value={formatNumber(accounts.length)} />
        </div>
      </section>

      <section className="section">
        <div className="toolbar">
          <div>
            <h2 style={{ margin: 0 }}>评级账号状态</h2>
            <span className="hint">待审核与待复核账号由管理员确认后处理</span>
          </div>
          <span className="hint">匹配 {visibleRatingAccounts.length} 个</span>
        </div>
        <div className="admin-list-filter admin-rating-account-filter" role="search" aria-label="评级账号筛选">
          <input
            type="search"
            value={ratingAccountQuery}
            onChange={(event) => setRatingAccountQuery(event.target.value)}
            placeholder="跨服、编号或服段"
          />
          <select value={ratingAccountStatus} onChange={(event) => setRatingAccountStatus(event.target.value as typeof ratingAccountStatus)} aria-label="评级账号状态">
            <option value="all">全部状态</option>
            <option value="pending">待审核</option>
            <option value="ready">可用</option>
            <option value="review">待复核</option>
          </select>
        </div>
        {visibleRatingAccounts.length ? (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th className="num">regionId</th>
                  <th>跨服</th>
                  <th>状态</th>
                  <th>审核说明</th>
                  <th>最后采集</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleRatingAccounts.map((account) => {
                  const failed = account.tokenStatus === 'error' || account.tokenStatus === 'expired'
                  const collecting = activeRatingAccountId === account.id
                  const status = collecting
                    ? '更新中'
                    : failed
                      ? '待复核'
                      : account.tokenStatus === 'valid'
                        ? '可用'
                        : '待审核'
                  const actionLabel = failed ? '重新采集' : account.tokenStatus === 'valid' ? '更新评级' : '开始采集'
                  return (
                    <tr key={account.id}>
                      <td className="num">{account.regionId || '—'}</td>
                      <td>{account.crossServerName || account.label}</td>
                      <td>{status}</td>
                      <td className={failed ? 'error' : 'muted'}>{failed ? '上次更新未完成，可在风控结束后重新采集。' : '—'}</td>
                      <td>{account.lastCollectedAt ? formatDate(account.lastCollectedAt, true) : '—'}</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={Boolean(activeRatingAccountId || activeRatingJobId || activeFullUnionJobId || activeFullMemberJobId)}
                          onClick={() => void onRatingAccountCollection(account)}
                        >
                          {collecting ? '更新中…' : actionLabel}
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">{ratingAccounts.length ? '没有匹配的评级账号' : '暂未配置评级账号'}</div>
        )}
      </section>

      <section className="section">
        <div className="toolbar">
          <h2 style={{ margin: 0 }}>全妖盟战力更新</h2>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <button
              className="btn btn-ghost"
              type="button"
              disabled={Boolean(activeFullUnionJobId || activeRatingJobId || activeFullMemberJobId)}
              onClick={() => void onFullUnionUpdate('only-pending-today')}
            >
              {activeFullUnionJobId && activeFullUnionMode === 'only-pending-today' ? '更新中…' : '更新今日未成功'}
            </button>
            <button
              className="btn"
              type="button"
              disabled={Boolean(activeFullUnionJobId || activeRatingJobId || activeFullMemberJobId)}
              onClick={() => void onFullUnionUpdate('all-existing')}
            >
              {activeFullUnionJobId && activeFullUnionMode === 'all-existing' ? '更新中…' : '更新全部妖盟'}
            </button>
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
            <progress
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
            <button
              className="btn btn-ghost"
              type="button"
              disabled={Boolean(activeFullMemberJobId || activeFullUnionJobId || activeRatingJobId)}
              onClick={() => void onFullMemberUpdate('only-pending-today')}
            >
              {activeFullMemberJobId && activeFullMemberMode === 'only-pending-today' ? '更新中…' : '更新今日未成功'}
            </button>
            <button
              className="btn"
              type="button"
              disabled={Boolean(activeFullMemberJobId || activeFullUnionJobId || activeRatingJobId)}
              onClick={() => void onFullMemberUpdate('all-existing')}
            >
              {activeFullMemberJobId && activeFullMemberMode === 'all-existing' ? '更新中…' : '更新全部成员'}
            </button>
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
            </div>
            <progress
              max={Math.max(1, fullMemberJob.unionTotal)}
              value={Math.min(fullMemberJob.unionCompleted, Math.max(1, fullMemberJob.unionTotal))}
              style={{ width: '100%' }}
            />
            <progress
              max={Math.max(1, fullMemberJob.memberTotal)}
              value={Math.min(fullMemberJob.memberCompleted, Math.max(1, fullMemberJob.memberTotal))}
              style={{ width: '100%', marginTop: '0.75rem' }}
            />
            <p className="hint">{fullMemberJob.message}</p>
          </div>
        )}
      </section>

      <section className="section">
        <div className="toolbar">
          <h2 style={{ margin: 0 }}>成员评级更新</h2>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <button
              className="btn btn-ghost"
              type="button"
              disabled={Boolean(activeRatingJobId || activeFullUnionJobId || activeFullMemberJobId)}
              onClick={() => void onRatingUpdate('only-pending-month')}
            >
              {activeRatingJobId && activeRatingMode === 'only-pending-month' ? '更新中…' : '更新本月未成功'}
            </button>
            <button
              className="btn"
              type="button"
              disabled={Boolean(activeRatingJobId || activeFullUnionJobId || activeFullMemberJobId)}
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
