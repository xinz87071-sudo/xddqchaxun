import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import {
  fetchCrossAccounts,
  fetchDailyUpdateJob,
  fetchLocalCrossCoverage,
  startDailyUpdateCrossAccounts,
} from '../localData/client'
import { sortByCrossRegionId } from '../localData/sort'
import type {
  CrossCoverage,
  DailyUpdateJob,
  DailyUpdateMode,
  SafeCrossAccount,
} from '../localData/types'
import { formatDate, formatNumber } from '../utils/format'

export function AdminPage() {
  const { user, loading } = useAuth()
  const [coverage, setCoverage] = useState<CrossCoverage | null>(null)
  const [accounts, setAccounts] = useState<SafeCrossAccount[]>([])
  const [activeDailyJobId, setActiveDailyJobId] = useState<string | null>(null)
  const [activeDailyMode, setActiveDailyMode] = useState<DailyUpdateMode | null>(null)
  const [dailyJob, setDailyJob] = useState<DailyUpdateJob | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)

  const isAdmin = user?.role === 'admin'

  const refreshAdminData = useCallback(async () => {
    const [coverageData, accountRows] = await Promise.all([
      fetchLocalCrossCoverage(),
      fetchCrossAccounts(),
    ])
    setCoverage(coverageData)
    setAccounts(accountRows)
  }, [])

  useEffect(() => {
    if (!isAdmin) return
    void refreshAdminData().catch((e: unknown) => {
      setError(e instanceof Error ? e.message : '加载管理员数据失败')
    })
  }, [isAdmin, refreshAdminData])

  useEffect(() => {
    if (!activeDailyJobId) return
    const jobId = activeDailyJobId
    let cancelled = false
    const poll = async () => {
      try {
        const job = await fetchDailyUpdateJob(jobId)
        if (cancelled) return
        setDailyJob(job)
        if (job.status === 'running') return
        setActiveDailyJobId(null)
        setActiveDailyMode(null)
        if (job.status === 'success') {
          setOk(`每日更新结束：成功 ${job.success}，跳过 ${job.skipped}。`)
        } else {
          setError(`每日更新结束：成功 ${job.success}，失败 ${job.failed}，跳过 ${job.skipped}。`)
        }
        await refreshAdminData()
      } catch (e) {
        if (!cancelled) {
          setActiveDailyJobId(null)
          setActiveDailyMode(null)
          setError(e instanceof Error ? e.message : '读取每日更新状态失败')
        }
      }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 2000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [activeDailyJobId, refreshAdminData])

  const regionOrderById = useMemo(() => {
    const map = new Map<number, number>()
    for (const row of coverage?.rows || []) map.set(row.id, row.sortOrder)
    return map
  }, [coverage])

  const sortedDailyResults = useMemo(
    () => sortByCrossRegionId(
      dailyJob?.results || [],
      (row) => row.regionId,
      (row) => regionOrderById.get(Number(row.regionId || 0)),
    ),
    [dailyJob, regionOrderById],
  )

  async function onDailyUpdate(mode: DailyUpdateMode) {
    setError(null)
    setOk(null)
    try {
      const onlyPendingToday = mode === 'only-pending-today'
      const job = await startDailyUpdateCrossAccounts({ onlyPendingToday })
      setActiveDailyJobId(job.jobId)
      setActiveDailyMode(mode)
      setDailyJob({
        id: job.jobId,
        type: 'daily-update',
        mode,
        status: 'running',
        createdAt: new Date().toISOString(),
        finishedAt: null,
        message: onlyPendingToday ? '正在启动今日未成功更新脚本' : '正在启动每日更新脚本',
        total: 0,
        success: 0,
        failed: 0,
        skipped: 0,
        results: [],
      })
    } catch (e) {
      setActiveDailyMode(null)
      setError(e instanceof Error ? e.message : '启动每日更新失败')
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
    <div>
      <h1 className="page-title">管理员板块</h1>

      {error && <p className="error">{error}</p>}
      {ok && <p className="hint">{ok}</p>}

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
          <h2 style={{ margin: 0 }}>每日更新</h2>
          <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <button
              className="btn btn-ghost"
              type="button"
              disabled={Boolean(activeDailyJobId)}
              onClick={() => void onDailyUpdate('only-pending-today')}
            >
              {activeDailyJobId && activeDailyMode === 'only-pending-today' ? '更新中…' : '更新今日未成功'}
            </button>
            <button
              className="btn"
              type="button"
              disabled={Boolean(activeDailyJobId)}
              onClick={() => void onDailyUpdate('all-existing')}
            >
              {activeDailyJobId && activeDailyMode === 'all-existing' ? '每日更新中…' : '一键更新已有跨服'}
            </button>
          </div>
        </div>
        {dailyJob && (
          <div className="card" style={{ marginTop: '1rem' }}>
            <div className="grid-stats">
              <AdminStat label="总数" value={formatNumber(dailyJob.total)} />
              <AdminStat label="成功" value={formatNumber(dailyJob.success)} />
              <AdminStat label="失败" value={formatNumber(dailyJob.failed)} />
              <AdminStat label="跳过" value={formatNumber(dailyJob.skipped)} />
            </div>
            <p className="hint">{dailyJob.message}</p>
            {!!sortedDailyResults.length && (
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
                    {sortedDailyResults.map((row) => (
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
