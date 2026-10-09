import { useState } from 'react'
import type {
  AdminDailyUpdateFailure,
  AdminDailyUpdateMetric,
  AdminDailyUpdateStatus,
} from '../localData/types'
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
          title="个人属性完整度"
          description="战力、境界、小世界与神脊均已写入"
          metric={status?.members ?? null}
        />
        <DailyMetricCard
          title="成员评级（当月）"
          description="本月有效评级，合区升档后需重新采集"
          metric={status?.ratings ?? null}
          remainingLabel="本月未返回"
        />
      </div>

      {status && <DailyFailures failures={status.failures || []} />}

      {status && (
        <p className="admin-daily-panel__checked">
          统计更新于 {formatDate(status.generatedAt, true)}
        </p>
      )}
    </section>
  )
}

function DailyFailures({ failures }: { failures: AdminDailyUpdateFailure[] }) {
  const allianceFailures = failures.filter((failure) => failure.scope === 'alliance-power')
  const memberFailures = failures.filter((failure) => failure.scope === 'member-data')
  if (!allianceFailures.length && !memberFailures.length) return null

  return (
    <section className="admin-daily-failures" aria-labelledby="admin-daily-failures-title">
      <div className="admin-daily-failures__heading">
        <div>
          <h3 id="admin-daily-failures-title">未完成采集</h3>
          <p>以下妖盟尚未完成今日数据写入</p>
        </div>
        <strong>{failures.length} 项</strong>
      </div>

      <div className="admin-daily-failures__grid">
        <FailureGroup title="妖盟总战力" failures={allianceFailures} />
        <FailureGroup title="个人属性完整度" failures={memberFailures} />
      </div>
    </section>
  )
}

function FailureGroup({ title, failures }: { title: string; failures: AdminDailyUpdateFailure[] }) {
  return (
    <article className="admin-daily-failure-group">
      <div className="admin-daily-failure-group__heading">
        <h4>{title}</h4>
        <span>{failures.length ? `${failures.length} 个妖盟` : '已完成'}</span>
      </div>

      {failures.length ? (
        <ul className="admin-daily-failure-list">
          {failures.map((failure) => (
            <li key={`${failure.scope}:${failure.regionId}:${failure.unionId}`}>
              <div className="admin-daily-failure-list__title">
                <strong>{failure.regionName} · {failure.allianceName}</strong>
                <span>
                  {failure.scope === 'member-data'
                    ? failure.missingCount > 0 ? `${failure.missingCount} 名成员未完成` : '成员清单未完成'
                    : '未完成'}
                </span>
              </div>
              <p>{failure.reason}</p>
              {failure.lastUpdatedAt && (
                <small>上次写入 {formatDate(failure.lastUpdatedAt, true)}</small>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="admin-daily-failure-group__complete">今日数据已全部写入</p>
      )}
    </article>
  )
}

function DailyMetricCard({
  title,
  description,
  metric,
  remainingLabel = '未更新',
}: {
  title: string
  description: string
  metric: AdminDailyUpdateMetric | null
  remainingLabel?: string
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
          <span>{remainingLabel} {metric ? formatNumber(metric.remaining) : '—'}</span>
          <span>
            最后更新 {metric?.lastUpdatedAt ? formatDate(metric.lastUpdatedAt, true) : '今日暂无'}
          </span>
        </div>
      </div>
    </article>
  )
}
