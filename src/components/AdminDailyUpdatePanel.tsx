import { useState } from 'react'
import type { AdminDailyUpdateMetric, AdminDailyUpdateStatus } from '../localData/types'
import { formatDate, formatNumber } from '../utils/format'

interface Props {
  status: AdminDailyUpdateStatus | null
  onRefresh: () => Promise<void>
}

export function AdminDailyUpdatePanel({ status, onRefresh }: Props) {
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState('')

  async function handleRefresh() {
    setRefreshing(true)
    setRefreshError('')
    try {
      await onRefresh()
    } catch (error) {
      setRefreshError(error instanceof Error ? error.message : '刷新今日统计失败')
    } finally {
      setRefreshing(false)
    }
  }

  return (
    <section className="section admin-daily-panel" aria-labelledby="admin-daily-title">
      <div className="toolbar admin-daily-panel__header">
        <div>
          <h2 id="admin-daily-title">今日更新概览</h2>
          <p>{status?.day || '正在读取今日进度'}</p>
        </div>
        <button className="btn btn-ghost" type="button" disabled={refreshing} onClick={() => void handleRefresh()}>
          {refreshing ? '刷新中…' : '刷新统计'}
        </button>
      </div>

      {refreshError && <p className="error">{refreshError}</p>}

      <div className="admin-daily-grid" aria-busy={!status}>
        <DailyMetricCard
          title="妖盟总战力"
          description="今日已写入数据库的妖盟总战力"
          metric={status?.alliances ?? null}
        />
        <DailyMetricCard
          title="个人战力与等级"
          description="今日已写入数据库的当前成员数据"
          metric={status?.members ?? null}
        />
      </div>

      {status && (
        <p className="admin-daily-panel__checked">
          统计刷新于 {formatDate(status.generatedAt, true)}
        </p>
      )}
    </section>
  )
}

function DailyMetricCard({
  title,
  description,
  metric,
}: {
  title: string
  description: string
  metric: AdminDailyUpdateMetric | null
}) {
  const total = metric?.total ?? 0
  const updated = metric?.updated ?? 0
  return (
    <article className="card admin-daily-card">
      <div className="card-body">
        <div className="admin-daily-card__heading">
          <div>
            <h3>{title}</h3>
            <p>{description}</p>
          </div>
          <strong>{metric ? `${metric.percent.toFixed(1)}%` : '—'}</strong>
        </div>

        <div className="admin-daily-card__value">
          <strong>{metric ? formatNumber(updated) : '—'}</strong>
          <span> / {metric ? formatNumber(total) : '—'}</span>
        </div>

        <progress max={Math.max(1, total)} value={Math.min(updated, Math.max(1, total))}>
          {metric?.percent ?? 0}%
        </progress>

        <div className="admin-daily-card__meta">
          <span>未更新 {metric ? formatNumber(metric.remaining) : '—'}</span>
          <span>
            最后更新 {metric?.lastUpdatedAt ? formatDate(metric.lastUpdatedAt, true) : '今日暂无'}
          </span>
        </div>
      </div>
    </article>
  )
}
