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
import { isPageHidden } from '../utils/pageVisibility'
import { MountainRangeFilter } from './MountainRangeFilter'
import type { MountainRangeValue } from './mountainRange'
import {
  buildManualRatingAccountDiagnostics,
  formatManualRatingRanges,
  isManualRatingJobActive,
  mergeManualRatingRangesAcrossNoTargetGaps,
} from './manualRatingBackfillViewModel'

const FALLBACK_CATALOG_MAX_SID = 1035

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
  const pendingRatingRanges = useMemo(() => mergeManualRatingRangesAcrossNoTargetGaps(
    coverage?.pendingBackfillRanges ?? coverage?.currentCompleteMissingRanges ?? [],
    coverage?.currentNoTargetRanges ?? [],
  ), [coverage?.pendingBackfillRanges, coverage?.currentCompleteMissingRanges, coverage?.currentNoTargetRanges])
  const currentIncompleteRatingRanges = useMemo(() => mergeManualRatingRangesAcrossNoTargetGaps(
    coverage?.currentCompleteMissingRanges ?? [],
    coverage?.currentNoTargetRanges ?? [],
  ), [coverage?.currentCompleteMissingRanges, coverage?.currentNoTargetRanges])
  const jobIncompleteMountainRanges = useMemo(() => mergeManualRatingRangesAcrossNoTargetGaps(
    job?.completeMissingMountainRanges ?? [],
    job?.noTargetMountainRanges ?? [],
  ), [job?.completeMissingMountainRanges, job?.noTargetMountainRanges])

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
      if (isPageHidden()) return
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
          <p className="hint">按账号已保存的责任山头范围补采；成员评级和四档名额均齐，才算补全。</p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={running || starting || loadingCoverage || !coverage?.participatingAccountCount || !coverage?.targetUnionTotal}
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
      {coverage?.backfillDataAvailable === false && (
        <p className="hint" role="status">名额补全状态暂未核验，目标仍保留为待补全</p>
      )}
      {coverage && coverage.targetUnionTotal === 0 && !loadingCoverage && (
        <p className="error" role="alert">山头 {coverage.requestedMinSid}–{coverage.requestedMaxSid}：当前网站目录未找到可采集的妖盟目标，任务不会启动。</p>
      )}

      <div className="admin-manual-rating-ranges">
        <ManualRatingRangeRow label="无人负责范围" ranges={coverage?.unassignedRanges || []} />
        <ManualRatingRangeRow label={`${coverage?.ratingMonth || '本月'} ${coverage?.pendingBackfillRanges ? '待评级补全范围' : '未完成评级范围'}`} ranges={pendingRatingRanges} />
        <ManualRatingRangeRow label={`${coverage?.ratingMonth || '本月'} 未完整覆盖评级山头`} ranges={currentIncompleteRatingRanges} />
        <ManualRatingRangeRow label={`${coverage?.ratingMonth || '本月'} 尚未核查山头`} ranges={coverage?.uncheckedRanges || []} />
      </div>

      {job && (
        <div className="admin-manual-rating-job">
          <div className="admin-manual-rating-job__heading">
            <strong>{statusLabel(job.status)}</strong>
            <span>{job.updatedAt ? `${formatDate(job.updatedAt, true)} 更新` : ''}</span>
          </div>
          {job.backfillCounts ? (
            <div className="admin-manual-rating-metrics" role="group" aria-label="妖盟补全结果">
              <ManualRatingMetric label="评级和名额均齐" value={formatNumber(job.backfillCounts.complete)} />
              <ManualRatingMetric label="只缺成员评级" value={formatNumber(job.backfillCounts.rating_missing)} />
              <ManualRatingMetric label="只缺名额" value={formatNumber(job.backfillCounts.quota_missing)} />
              <ManualRatingMetric label="两项均缺" value={formatNumber(job.backfillCounts.both_missing)} />
              <ManualRatingMetric label="待核查" value={formatNumber(job.backfillCounts.unknown)} />
            </div>
          ) : !isManualRatingJobActive(job.status) && (
            <p className="hint">本轮未记录名额补全统计。</p>
          )}
          <div className="admin-manual-rating-metrics" role="group" aria-label="账号尝试统计">
            <ManualRatingMetric
              label="已处理账号尝试"
              value={`${formatNumber(job.attemptCompleted)} / ${formatNumber(job.attemptTotal)}`}
            />
            <ManualRatingMetric
              label="实际请求数"
              value={formatNumber(job.requestSentCount)}
            />
            {!job.backfillCounts && <ManualRatingMetric label="评级成功" value={formatNumber(job.targetUnionSuccess)} />}
            <ManualRatingMetric label="有成员但无评级" value={formatNumber(job.successWithoutRateCount)} />
            <ManualRatingMetric label="服务端拒绝" value={formatNumber(job.serverRejectedCount)} />
            <ManualRatingMetric label="疑似限流" value={formatNumber(job.suspectedRateLimitCount)} />
            <ManualRatingMetric label="停止后未执行" value={formatNumber(job.notExecutedAfterStopCount)} />
            <ManualRatingMetric label="登录失败" value={formatNumber(job.loginUnavailableCount)} />
            <ManualRatingMetric label="已入库评级" value={formatNumber(job.persistedMemberRatingCount)} />
          </div>
          <progress
            aria-label="已处理妖盟"
            max={Math.max(1, job.targetUnionTotal)}
            value={Math.min(job.targetUnionCompleted, Math.max(1, job.targetUnionTotal))}
          />
          {job.message && <p className="hint">{job.message}</p>}
          <div className="admin-manual-rating-ranges">
            <ManualRatingRangeRow label="本轮未完整覆盖山头" ranges={jobIncompleteMountainRanges} />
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
