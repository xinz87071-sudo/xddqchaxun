import { useEffect, useMemo, useRef, useState } from 'react'
import {
  fetchManualRatingBlockBatch,
  fetchManualRatingBlocks,
  startManualRatingBlockBatch,
} from '../localData/client'
import type {
  ManualRatingBlockBatch,
  ManualRatingBlockBatchStatus,
  ManualRatingBlocksResponse,
} from '../localData/types'
import { formatDate, formatNumber } from '../utils/format'

function isBatchActive(status: ManualRatingBlockBatchStatus | undefined) {
  return status === 'pending' || status === 'running'
}

function batchStatusLabel(status: ManualRatingBlockBatchStatus) {
  if (status === 'pending') return '等待启动'
  if (status === 'running') return '区块采集中'
  if (status === 'completed') return '全部完成'
  if (status === 'completed_with_failures') return '完成，有缺失'
  return '采集失败'
}

function blockStatusLabel(status: string) {
  if (status === 'queued') return '排队中'
  if (status === 'running') return '采集中'
  if (status === 'completed') return '完成'
  if (status === 'completed_with_failures') return '有缺失'
  if (status === 'failed') return '失败'
  if (status === 'skipped') return '无目标'
  return '—'
}

function formatBlockRange(numbers: readonly number[]) {
  if (!numbers.length) return '无'
  const sorted = [...new Set(numbers)].sort((left, right) => left - right)
  const ranges: string[] = []
  let start = sorted[0]
  let previous = sorted[0]
  for (const value of sorted.slice(1)) {
    if (value === previous + 1) {
      previous = value
      continue
    }
    ranges.push(start === previous ? `区块${start}` : `区块${start}–${previous}`)
    start = value
    previous = value
  }
  ranges.push(start === previous ? `区块${start}` : `区块${start}–${previous}`)
  return ranges.join('、')
}

export function AdminManualRatingBlockLauncher() {
  const [preview, setPreview] = useState<ManualRatingBlocksResponse | null>(null)
  const [selectedBlocks, setSelectedBlocks] = useState<Set<number>>(new Set())
  const [concurrency, setConcurrency] = useState(4)
  const [batch, setBatch] = useState<ManualRatingBlockBatch | null>(null)
  const [activeBatchId, setActiveBatchId] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const initializedRef = useRef(false)

  const runByBlock = useMemo(() => new Map(
    (batch?.blocks ?? []).map((row) => [row.block, row] as const),
  ), [batch])

  const batchActive = Boolean(activeBatchId) || isBatchActive(batch?.status)
  const selectedRunnable = useMemo(() => {
    if (!preview) return [] as number[]
    return [...selectedBlocks]
      .filter((block) => preview.blocks.some((row) => (
        row.block === block && row.targetUnionCount > 0 && row.account != null
      )))
      .sort((left, right) => left - right)
  }, [preview, selectedBlocks])

  useEffect(() => {
    let active = true
    setLoading(true)
    void fetchManualRatingBlocks()
      .then((result) => {
        if (!active) return
        setPreview(result)
        setError(null)
        if (!initializedRef.current) {
          initializedRef.current = true
          setConcurrency(result.concurrencyDefault)
          setSelectedBlocks(new Set(result.blocks
            .filter((row) => row.targetUnionCount > 0 && row.account != null)
            .map((row) => row.block)))
        }
        if (result.latestBatch) {
          setBatch(result.latestBatch)
          if (isBatchActive(result.latestBatch.status)) {
            setActiveBatchId(result.latestBatch.batchId)
          }
        }
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : '读取评级区块信息失败')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => { active = false }
  }, [refreshVersion])

  useEffect(() => {
    if (!activeBatchId) return
    let active = true
    let timer: number | undefined
    const poll = async () => {
      try {
        const result = await fetchManualRatingBlockBatch(activeBatchId)
        if (!active) return
        setBatch(result)
        setError(null)
        if (isBatchActive(result.status)) {
          timer = window.setTimeout(() => void poll(), 2000)
          return
        }
        setActiveBatchId(null)
        setRefreshVersion((value) => value + 1)
      } catch (reason) {
        if (!active) return
        setActiveBatchId(null)
        setError(reason instanceof Error ? reason.message : '读取评级区块批次失败')
      }
    }
    void poll()
    return () => {
      active = false
      if (timer !== undefined) window.clearTimeout(timer)
    }
  }, [activeBatchId])

  async function start() {
    if (!preview || !selectedRunnable.length) return
    setStarting(true)
    setError(null)
    try {
      const result = await startManualRatingBlockBatch({
        blocks: selectedRunnable,
        concurrency,
      })
      setActiveBatchId(result.batchId)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '启动评级区块采集失败')
    } finally {
      setStarting(false)
    }
  }

  function toggleBlock(block: number) {
    setSelectedBlocks((current) => {
      const next = new Set(current)
      if (next.has(block)) next.delete(block)
      else next.add(block)
      return next
    })
  }

  const totalTargets = (preview?.blocks ?? []).reduce((sum, row) => sum + row.targetUnionCount, 0)
  const availableAccounts = (preview?.blocks ?? []).filter((row) => row.account != null && row.targetUnionCount > 0).length
  const terminalBlocks = batch
    ? batch.blocks.filter((row) => ['completed', 'completed_with_failures', 'failed', 'skipped'].includes(row.status)).length
    : 0
  const runningBlocks = batch ? batch.blocks.filter((row) => row.status === 'running').map((row) => row.block) : []

  return (
    <section className="section admin-manual-rating-panel admin-rating-block-launcher">
      <div className="toolbar admin-manual-rating-panel__header">
        <div>
          <h2>评级区块启动器</h2>
          <p className="hint">
            评级接口按服号可见段分块返回成员评级。启动器按账号归属服段自动选用有效登录账号，
            启动每个区块时先刷新该账号登录 JSON，再只采本区块妖盟的当月评级与四档名额；不修改账号已保存的山头范围。
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={batchActive || starting || loading || !preview || !selectedRunnable.length}
          onClick={() => void start()}
        >
          {batchActive ? '区块采集中…' : starting ? '正在启动…' : '启动所选区块采集'}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}

      <div className="admin-manual-rating-metrics" aria-live="polite">
        <div className="admin-manual-rating-metric">
          <span>区块数</span>
          <strong>{formatNumber(preview?.blockCount ?? 0)}</strong>
        </div>
        <div className="admin-manual-rating-metric">
          <span>已知妖盟目标</span>
          <strong>{formatNumber(totalTargets)}</strong>
        </div>
        <div className="admin-manual-rating-metric">
          <span>有可用账号区块</span>
          <strong>{formatNumber(availableAccounts)}</strong>
        </div>
        <div className="admin-manual-rating-metric">
          <span>本次已选区块</span>
          <strong>{formatNumber(selectedRunnable.length)}</strong>
        </div>
      </div>

      {preview && (
        <div className="admin-rating-block-warnings">
          {preview.missingBlocks.length > 0 && (
            <p className="hint" role="status">
              以下区块有妖盟目标但缺少有效登录账号，无法采集：{formatBlockRange(preview.missingBlocks)}。
              请先为对应区块的跨服账号刷新有效登录 JSON，或在「账号配置」补充归属该区块的账号。
            </p>
          )}
          {preview.noTargetBlocks.length > 0 && (
            <p className="hint">当前目录暂无妖盟目标的区块：{formatBlockRange(preview.noTargetBlocks)}（自动跳过）。</p>
          )}
        </div>
      )}

      <div className="admin-rating-block-controls">
        <label>
          并发区块数
          <select
            aria-label="并发区块数"
            value={concurrency}
            disabled={batchActive || loading || !preview}
            onChange={(event) => setConcurrency(Number(event.target.value))}
          >
            {Array.from({ length: preview?.concurrencyMax ?? 12 }, (_, index) => index + 1).map((value) => (
              <option key={value} value={value}>{value}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={batchActive || loading || !preview}
          onClick={() => {
            if (!preview) return
            setSelectedBlocks(new Set(preview.blocks
              .filter((row) => row.targetUnionCount > 0 && row.account != null)
              .map((row) => row.block)))
          }}
        >
          全选可运行区块
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={batchActive || loading || !preview}
          onClick={() => setSelectedBlocks(new Set())}
        >
          清空选择
        </button>
        <span className="hint">同一登录身份的区块会自动排队，不会并发抢占。</span>
      </div>

      {batch && (
        <div className="admin-manual-rating-job admin-rating-block-batch">
          <div className="admin-manual-rating-job__heading">
            <strong>{batchStatusLabel(batch.status)}</strong>
            <span>
              {batch.createdAt ? `${formatDate(batch.createdAt, true)} 启动` : ''}
              {batch.finishedAt ? ` · ${formatDate(batch.finishedAt, true)} 结束` : ''}
            </span>
          </div>
          <div className="admin-manual-rating-metrics" role="group" aria-label="批次统计">
            <div className="admin-manual-rating-metric">
              <span>已结束区块</span>
              <strong>{formatNumber(terminalBlocks)} / {formatNumber(batch.blockCount)}</strong>
            </div>
            <div className="admin-manual-rating-metric">
              <span>成功区块</span>
              <strong>{formatNumber(batch.completedBlockCount)}</strong>
            </div>
            <div className="admin-manual-rating-metric">
              <span>有缺失 / 失败区块</span>
              <strong>{formatNumber(batch.failedBlockCount)}</strong>
            </div>
            <div className="admin-manual-rating-metric">
              <span>已入库成员评级</span>
              <strong>{formatNumber(batch.blocks.reduce((sum, row) => sum + row.persistedMemberRatingCount, 0))}</strong>
            </div>
          </div>
          <progress
            aria-label="区块批次进度"
            max={Math.max(1, batch.blockCount)}
            value={terminalBlocks}
          />
          <p className="hint">
            批次 {batch.batchId.slice(0, 8)} · 并发 {batch.concurrency}
            {runningBlocks.length > 0 ? ` · 正在采集：${formatBlockRange(runningBlocks)}` : ''}
          </p>
          {batch.blocks.some((row) => row.message) && (
            <ul className="admin-rating-block-messages">
              {batch.blocks.filter((row) => row.message).map((row) => (
                <li key={row.block}>区块{row.block}：{row.message}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="table-wrap admin-rating-block-table">
        <table className="data">
          <thead>
            <tr>
              <th>选</th>
              <th>区块</th>
              <th>服号段</th>
              <th>山头</th>
              <th className="num">目标妖盟</th>
              <th>选用账号（归属区块）</th>
              <th>状态</th>
              <th className="num">尝试</th>
              <th className="num">入库评级</th>
              <th className="num">无评级</th>
            </tr>
          </thead>
          <tbody>
            {(preview?.blocks ?? []).map((block) => {
              const run = runByBlock.get(block.block)
              const noTarget = block.targetUnionCount === 0
              const missingAccount = !noTarget && !block.account
              const selectable = !noTarget && !missingAccount
              const checked = selectable && selectedBlocks.has(block.block)
              const statusText = run?.status ? blockStatusLabel(run.status) : (noTarget ? '无目标' : (missingAccount ? '缺账号' : '待启动'))
              return (
                <tr key={block.block} data-status={run?.status ?? (noTarget ? 'skipped' : (missingAccount ? 'missing' : 'idle'))}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`选择区块${block.block}`}
                      checked={checked}
                      disabled={!selectable || batchActive}
                      onChange={() => toggleBlock(block.block)}
                    />
                  </td>
                  <td><strong>{block.block}</strong></td>
                  <td>{block.serverStart}–{block.serverEnd}</td>
                  <td>{block.minSid}–{block.maxSid}</td>
                  <td className="num">{formatNumber(block.targetUnionCount)}</td>
                  <td>
                    {block.account
                      ? `${block.account.label}（${block.account.id}）${block.account.loginHealth === 'failed' ? ' · 最近登录失败' : ''}`
                      : missingAccount ? '无可用有效登录账号' : '—'}
                  </td>
                  <td>{statusText}</td>
                  <td className="num">{run ? `${formatNumber(run.attemptCompleted)} / ${formatNumber(run.attemptTotal)}` : '—'}</td>
                  <td className="num">{run ? formatNumber(run.persistedMemberRatingCount) : '—'}</td>
                  <td className="num">{run ? formatNumber(run.successWithoutRateCount) : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
