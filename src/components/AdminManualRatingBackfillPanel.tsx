import { useEffect, useMemo, useRef, useState } from 'react'
import {
  fetchManualRatingBackfillJob,
  fetchManualRatingCoverage,
  startManualRatingBackfill,
} from '../localData/client'
import type {
  ManualRatingBackfillJob,
  ManualRatingBackfillStatus,
  ManualRatingMissingRange,
} from '../localData/types'
import { formatDate, formatNumber } from '../utils/format'
import { MountainRangeFilter } from './MountainRangeFilter'
import type { MountainRangeValue } from './mountainRange'

const FALLBACK_CATALOG_MAX_SID = 1035

export function formatManualRatingRanges(ranges: readonly ManualRatingMissingRange[]) {
  if (!ranges.length) return '无'
  return ranges.map((range) => (
    range.minSid === range.maxSid
      ? `${range.minSid} 山头`
      : `${range.minSid}–${range.maxSid} 山头`
  )).join('、')
}

export function isManualRatingJobActive(status: ManualRatingBackfillStatus) {
  return status === 'pending' || status === 'running'
}

export function buildManualRatingAccountDiagnostics(job: ManualRatingBackfillJob) {
  return job.participatingAccounts.map((account) => {
    const attempts = job.attempts.filter((attempt) => attempt.accountId === account.accountId)
    return {
      accountLabel: account.accountLabel,
      homeMountainSid: account.homeMountainSid,
      responsibilityMinSid: account.responsibilityMinSid,
      responsibilityMaxSid: account.responsibilityMaxSid,
      successCount: attempts.filter((attempt) => attempt.status === 'success').length,
      failedCount: attempts.filter((attempt) => attempt.status !== 'success').length,
      errorCategories: [...new Set(attempts.flatMap((attempt) => (
        attempt.status !== 'success' && attempt.errorCategory ? [attempt.errorCategory] : []
      )))].sort(),
    }
  })
}

function statusLabel(status: ManualRatingBackfillStatus) {
  if (status === 'pending') return '等待启动'
  if (status === 'running') return '正在采集'
  if (status === 'completed') return '已完成'
  if (status === 'completed_with_failures') return '已完成，有缺失'
  return '失败'
}

function ManualRatingMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="admin-manual-rating-metric">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

function ManualRatingRangeRow({ label, ranges }: { label: string; ranges: readonly ManualRatingMissingRange[] }) {
  return (
    <div className="admin-manual-rating-range-row">
      <strong>{label}</strong>
      <span>{formatManualRatingRanges(ranges)}</span>
    </div>
  )
}

export function AdminManualRatingBackfillPanel() {
  const [range, setRange] = useState<MountainRangeValue>({ minSid: 1, maxSid: FALLBACK_CATALOG_MAX_SID })
  const [rangeCustomized, setRangeCustomized] = useState(false)
  const [coverage, setCoverage] = useState<Awaited<ReturnType<typeof fetchManualRatingCoverage>> | null>(null)
  const [coverageRefreshKey, setCoverageRefreshKey] = useState(0)
  const [jobId, setJobId] = useState<string | null>(null)
  const [job, setJob] = useState<ManualRatingBackfillJob | null>(null)
  const [loadingCoverage, setLoadingCoverage] = useState(false)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const coverageBootstrapped = useRef(false)

  const catalog = useMemo(() => ({
    minSid: 1,
    maxSid: coverage?.catalogMaxSid || FALLBACK_CATALOG_MAX_SID,
    names: [] as string[],
  }), [coverage?.catalogMaxSid])

  useEffect(() => {
    let active = true
    const timer = window.setTimeout(() => {
      setLoadingCoverage(true)
      setError(null)
      const request = !coverageBootstrapped.current && !rangeCustomized
        ? fetchManualRatingCoverage()
        : fetchManualRatingCoverage(range)
      void request
        .then((result) => {
          if (!active) return
          coverageBootstrapped.current = true
          setCoverage(result)
          if (!rangeCustomized && (range.minSid !== 1 || range.maxSid !== result.catalogMaxSid)) {
            setRange({ minSid: 1, maxSid: result.catalogMaxSid })
          }
        })
        .catch((reason: unknown) => {
          if (active) setError(reason instanceof Error ? reason.message : '读取手动补评级范围失败')
        })
        .finally(() => {
          if (active) setLoadingCoverage(false)
        })
    }, 160)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [coverageRefreshKey, range, rangeCustomized])

  useEffect(() => {
    if (!jobId) return
    let active = true
    const poll = async () => {
      try {
        const result = await fetchManualRatingBackfillJob(jobId)
        if (!active) return
        setJob(result)
        if (isManualRatingJobActive(result.status)) return
        setJobId(null)
        setCoverageRefreshKey((value) => value + 1)
      } catch (reason) {
        if (!active) return
        setJobId(null)
        setError(reason instanceof Error ? reason.message : '读取手动补评级任务状态失败')
      }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 2000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [jobId])

  async function start() {
    setStarting(true)
    setError(null)
    setJob(null)
    try {
      const result = await startManualRatingBackfill(range)
      setJobId(result.jobId)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '启动手动补评级任务失败')
    } finally {
      setStarting(false)
    }
  }

  const running = Boolean(jobId) || Boolean(job && isManualRatingJobActive(job.status))
  const diagnostics = job ? buildManualRatingAccountDiagnostics(job) : []

  return (
    <section className="section admin-manual-rating-panel">
      <div className="toolbar admin-manual-rating-panel__header">
        <div>
          <h2>手动补采游戏评级</h2>
          <p className="hint">按账号已保存的责任山头范围补采；范围允许重叠，不影响现有评级更新任务。</p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={running || starting || loadingCoverage || !coverage?.participatingAccountCount}
          onClick={() => void start()}
        >
          {running || starting ? '补采中…' : '开始手动补评级'}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}

      <div className="admin-manual-rating-range">
        <MountainRangeFilter
          heading="补采山头范围"
          catalog={catalog}
          value={range}
          disabled={running}
          onChange={(value) => {
            setRangeCustomized(true)
            setRange(value)
          }}
          onReset={() => {
            setRangeCustomized(false)
            setRange({ minSid: catalog.minSid, maxSid: catalog.maxSid })
          }}
        />
      </div>

      <div className="admin-manual-rating-metrics" aria-live="polite">
        <ManualRatingMetric label="目标山头数" value={formatNumber(coverage?.targetMountainTotal ?? 0)} />
        <ManualRatingMetric label="目标妖盟数" value={formatNumber(coverage?.targetUnionTotal ?? 0)} />
        <ManualRatingMetric label="可参与账号数" value={formatNumber(coverage?.participatingAccountCount ?? 0)} />
        <ManualRatingMetric label="未配置范围账号数" value={formatNumber(coverage?.unconfiguredAccountCount ?? 0)} />
      </div>
      <p className="hint admin-manual-rating-count-note">目标妖盟数按唯一妖盟统计；账号尝试数按责任范围重叠的账号分别统计。</p>

      <div className="admin-manual-rating-ranges">
        <ManualRatingRangeRow label="无人负责范围" ranges={coverage?.unassignedRanges || []} />
        <ManualRatingRangeRow label="当前完全缺失范围" ranges={coverage?.currentCompleteMissingRanges || []} />
        <ManualRatingRangeRow label="当前无目标范围" ranges={coverage?.currentNoTargetRanges || []} />
        <ManualRatingRangeRow label="尚未核查范围" ranges={coverage?.uncheckedRanges || []} />
      </div>

      {job && (
        <div className="admin-manual-rating-job">
          <div className="admin-manual-rating-job__heading">
            <strong>{statusLabel(job.status)}</strong>
            <span>{job.updatedAt ? `${formatDate(job.updatedAt, true)} 更新` : ''}</span>
          </div>
          <div className="admin-manual-rating-metrics">
            <ManualRatingMetric
              label="目标妖盟数"
              value={`${formatNumber(job.targetUnionCompleted)}/${formatNumber(job.targetUnionTotal)}`}
            />
            <ManualRatingMetric
              label="账号尝试数"
              value={`${formatNumber(job.attemptCompleted)}/${formatNumber(job.attemptTotal)}`}
            />
            <ManualRatingMetric label="成功目标" value={formatNumber(job.targetUnionSuccess)} />
            <ManualRatingMetric label="已入库评级" value={formatNumber(job.persistedMemberRatingCount)} />
          </div>
          <progress
            max={Math.max(1, job.targetUnionTotal)}
            value={Math.min(job.targetUnionCompleted, Math.max(1, job.targetUnionTotal))}
          />
          {job.message && <p className="hint">{job.message}</p>}
          <div className="admin-manual-rating-ranges">
            <ManualRatingRangeRow label="本轮完全缺失" ranges={job.completeMissingMountainRanges} />
            <ManualRatingRangeRow label="本轮无目标" ranges={job.noTargetMountainRanges} />
          </div>

          {!!diagnostics.length && (
            <div className="table-wrap admin-manual-rating-diagnostics">
              <table className="data">
                <thead>
                  <tr>
                    <th>账号</th>
                    <th>所在山头</th>
                    <th>责任范围</th>
                    <th className="num">成功 / 失败</th>
                    <th>错误类别</th>
                  </tr>
                </thead>
                <tbody>
                  {diagnostics.map((row, index) => (
                    <tr key={`${row.accountLabel}-${index}`}>
                      <td>{row.accountLabel}</td>
                      <td>{row.homeMountainSid ?? '未知'}</td>
                      <td>{row.responsibilityMinSid && row.responsibilityMaxSid
                        ? `${row.responsibilityMinSid}–${row.responsibilityMaxSid} 山头`
                        : '未配置'}</td>
                      <td className="num">{formatNumber(row.successCount)} / {formatNumber(row.failedCount)}</td>
                      <td>{row.errorCategories.join('、') || '无'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
