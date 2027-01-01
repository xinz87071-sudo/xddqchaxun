import { Check, ChevronDown, Download, FileUp, MessageSquareText, Play, Plus, RefreshCw, Save, Trash2, Undo2, Upload } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import '../styles/jiuyouWorkbench.css'
import {
  confirmJiuyouCapture,
  deleteJiuyouCapture,
  deleteAdminJiuyouDiscussionEntry,
  downloadJiuyouLocalExport,
  downloadJiuyouCaptureJson,
  downloadJiuyouMatchTable,
  fetchAdminJiuyouDiscussionEntries,
  fetchJiuyouAccounts,
  fetchJiuyouCaptureJob,
  fetchJiuyouCaptures,
  importJiuyouLocalPackage,
  publishJiuyouCapture,
  revokeJiuyouPublication,
  settleJiuyouCapture,
  startCrossAccountJiuyouGroupCapture,
  startJiuyouAllGroupCapture,
  startJiuyouAllBlocksCapture,
  startJiuyouFinalBlocksCapture,
  startJiuyouCapture,
  startJiuyouLocalExport,
  startJiuyouMumuLocalExport,
  updateJiuyouCaptureClassification,
  updateJiuyouGroupFactions,
} from '../localData/client'
import type {
  JiuyouAccountOption,
  JiuyouCapture,
  JiuyouCaptureJob,
  JiuyouDiscussionAdminEntry,
  JiuyouFaction,
  JiuyouGroupCapture,
  JiuyouHalf,
} from '../localData/types'
import { formatDate, formatPower } from '../utils/format'
import { isPageHidden } from '../utils/pageVisibility'
import { JIUYOU_ZONE_COUNT } from '../../shared/jiuyouMapping'
import {
  formatJiuyouBatchIntervalSeconds,
  parseJiuyouBatchConcurrency,
  parseJiuyouBatchIntervalSeconds,
  recentJiuyouAccountIdsFromOptions,
  requestJiuyouCatalogCapture,
  selectJiuyouAccountOptionPool,
  sortJiuyouAccountOptions,
} from './adminJiuyouAccountSelection'
import { filterAdminJiuyouCaptures, hasAdminJiuyouSettlementResult, isAdminJiuyouGroupSettled, type JiuyouSettlementFilter } from './adminJiuyouFilters'
import { AdminJiuyouPredictionPanel } from './AdminJiuyouPredictionPanel'
import {
  buildJiuyouSettlementAccountOptions,
  jiuyouSettlementAccountLabel,
  jiuyouSettlementStateLabel,
  jiuyouSettlementWarningLabel,
  requestJiuyouSettlementIfAvailable,
  selectedJiuyouSettlementAccountId,
} from './adminJiuyouSettlement'

const EMPTY_FORM = { account: '', password: '' }
type CaptureMode = 'local_export' | 'local_chained_export' | 'local_mumu_export' | 'local_import' | 'catalog' | 'credentials'
type AccountListMode = 'all' | 'recent' | 'used'
type LocalAccountSource = 'catalog' | 'credentials'
// The server accepts a bounded 1 MiB administrative import. Keep the browser
// preflight lower while allowing a complete multi-group Jiuyou package.
const MAX_LOCAL_IMPORT_BYTES = 512 * 1024
const MAX_LOCAL_IMPORT_FILES = 50

function isLocalJiuyouExportHost() {
  if (typeof window === 'undefined') return false
  return window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost'
}

function halfLabel(value: JiuyouHalf) {
  return value === 'upper' ? '上半区' : value === 'lower' ? '下半区' : '九幽决赛'
}

export function AdminJiuyouCaptureHeading({ capture }: {
  capture: Pick<JiuyouCapture, 'zone' | 'half' | 'groups'>
}) {
  // Summarize the complete capture, not only the group selected for review or
  // the subset left by the "unsettled" filter. Publication is independent.
  const total = capture.groups.length
  const settled = capture.groups.filter(isAdminJiuyouGroupSettled).length
  const partialResultCount = capture.groups.filter((group) => !isAdminJiuyouGroupSettled(group) && hasAdminJiuyouSettlementResult(group)).length
  const state = total > 0 && settled === total
    ? 'settled'
    : settled > 0 || partialResultCount > 0
      ? 'partial'
      : 'unsettled'
  const label = state === 'settled'
    ? '已结算'
    : state === 'partial'
      ? settled > 0 ? `部分结算（完整 ${settled}/${total} 组）` : `部分结果（完整 0/${total} 组）`
      : '未结算'
  return (
    <div className="jiuyou-capture-record__title">
      <strong>第 {capture.zone} 战区 · {halfLabel(capture.half)}</strong>
      <span className={`jiuyou-capture-settlement is-${state}`} aria-label={`结算状态：${label}`}>{label}</span>
    </div>
  )
}

export function AdminJiuyouPublishCaptureButton({ capture, busy, publishing = false, onPublish }: {
  capture: Pick<JiuyouCapture, 'status' | 'publishedAt'>
  busy: boolean
  publishing?: boolean
  onPublish: () => void
}) {
  const reviewed = capture.status === 'confirmed'
  return (
    <button
      type="button"
      className={reviewed ? 'btn btn-sm jiuyou-publish-button' : 'btn btn-sm jiuyou-confirm-button'}
      disabled={Boolean(capture.publishedAt) || busy || publishing}
      onClick={onPublish}
    >
      {reviewed ? <Upload size={15} aria-hidden="true" /> : <Check size={16} strokeWidth={2.5} aria-hidden="true" />}
      {publishing ? '发布中…' : reviewed ? '发布分组' : '审核并发布'}
    </button>
  )
}

export function AdminJiuyouExistingJsonAccountToggle({ checked, disabled, onChange }: {
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <label className="jiuyou-existing-json-only">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      只使用已有登录 JSON 的账号
    </label>
  )
}

function groupKey(group: JiuyouGroupCapture) {
  return `${group.gameType}:${group.groupId}`
}

function factionDraftKey(capture: JiuyouCapture, group: JiuyouGroupCapture) {
  return `${capture.id}:${groupKey(group)}`
}

function copyFactions(factions?: JiuyouFaction[]) {
  return (factions || []).map((faction) => ({
    label: faction.label,
    unionIds: [...faction.unionIds],
    neutral: faction.neutral === true,
  }))
}

function defaultGroup(capture: JiuyouCapture) {
  return capture.groups.find((group) => group.tier === 'divine' && group.groupLabel === '神威A')
    || capture.groups.find((group) => group.gameType === capture.primaryGameType && group.groupId === capture.primaryGroupId)
    || capture.groups[0]
}

function displayJiuyouJobFailure(message: string) {
  if (/player\/login|登录材料|候选区服|sdk|token|app_pst|wss/i.test(message)) {
    return '本次九幽分组暂无法完成，已停止继续尝试，请待管理员确认后再处理。'
  }
  return message
}

function displayJiuyouJobMessage(job: JiuyouCaptureJob) {
  if (job.type === 'jiuyou-settlement' && job.status === 'failed') {
    return displayJiuyouJobFailure(job.message)
  }
  if (job.type === 'jiuyou-settlement' && (job.status === 'success' || job.status === 'duplicate')) {
    const settlementLabel = jiuyouSettlementStateLabel(job.settlementState)
    if (settlementLabel) return settlementLabel
  }
  if (job.type === 'jiuyou-all-group-capture') {
    const accounts = job.accounts || []
    const total = job.accountTotal ?? accounts.length
    const completed = job.accountCompleted ?? accounts.filter((account) => account.status !== 'queued' && account.status !== 'running').length
    const failed = job.accountFailed ?? accounts.filter((account) => account.status === 'failed').length
    const skipped = job.accountSkipped ?? accounts.filter((account) => account.status === 'skipped').length
    const active = job.status === 'queued' || job.status === 'running'
    const partial = !active && (job.partial === true || job.status === 'failed' || failed > 0 || skipped > 0 || completed < total)
    const succeeded = job.accountSuccess ?? accounts.filter((account) => account.status === 'success' || account.status === 'duplicate').length
    const prefix = active
      ? job.status === 'running' ? '正在并发采集' : '批次排队中'
      : job.status === 'failed' && succeeded === 0
        ? '批次未完成'
        : partial ? '批次部分完成' : '批次已完成'
    return `${prefix}：成功 ${succeeded}，失败 ${failed}，跳过 ${skipped}。`
  }
  if (job.type === 'jiuyou-local-export'
    && job.status === 'success'
    && !job.missingRankCount
    && !job.missingPowerCount) {
    return '本地九幽采集包已导出，可在管理页导入审核'
  }
  return job.message
}

/** Ordinary capture coverage is shown alongside the original job message. */
export function AdminJiuyouCaptureJobSummary({ job }: { job: JiuyouCaptureJob }) {
  const powerMissingCount = job.powerMissingCount ?? job.missingPowerCount
  const hasCounts = job.groupCount != null
    || job.addedGroupCount != null
    || job.powerCollectedCount != null
    || job.warningCount != null
  return (
    <div className="jiuyou-capture-job-summary">
      <span>{displayJiuyouJobMessage(job)}</span>
      {hasCounts && (
        <div className="jiuyou-capture-job-summary__counts">
          {job.groupCount != null && <span>获取分组 {job.groupCount}</span>}
          {job.addedGroupCount != null && <span>新增入库 {job.addedGroupCount}</span>}
          {job.powerCollectedCount != null && <span>已读取妖盟战力 {job.powerCollectedCount} 项</span>}
          {job.warningCount != null && <span>需核验 {job.warningCount} 项</span>}
        </div>
      )}
      {job.status !== 'queued' && job.status !== 'running' && renderCapturedScopeSummary(job.capturedScopes)}
      {job.partial === true ? (
        <small role="alert">
          部分数据未获取
          {powerMissingCount != null ? `；妖盟战力缺失 ${powerMissingCount} 项` : ''}
          {job.missingRankCount != null ? `；积分/排名缺失 ${job.missingRankCount} 项` : ''}
        </small>
      ) : job.requiresAdminAttention === true ? (
        <small role="alert">本任务需管理员核验</small>
      ) : null}
    </div>
  )
}

/** Explicit server coverage prevents reading scores from being presented as complete settlement. */
export function AdminJiuyouSettlementJobSummary({ job }: { job: JiuyouCaptureJob }) {
  if (job.type !== 'jiuyou-settlement' || (job.status !== 'success' && job.status !== 'duplicate')) return null
  const hasSummary = job.settlementState != null
    || job.fullySettledGroupCount != null
    || job.partialSettlementGroupCount != null
    || job.pendingSettlementGroupCount != null
    || Boolean(job.settlementWarnings?.length)
  if (!hasSummary) return null

  const warnings = (job.settlementWarnings || []).slice(0, 6)
  return (
    <div className="jiuyou-settlement-job-summary" aria-label="赛后结算覆盖">
      <strong>{jiuyouSettlementStateLabel(job.settlementState) || '结算覆盖待核对'}</strong>
      <div className="jiuyou-capture-job-summary__counts">
        {job.fullySettledGroupCount != null && <span>完整 {job.fullySettledGroupCount}</span>}
        {job.partialSettlementGroupCount != null && <span>部分 {job.partialSettlementGroupCount}</span>}
        {job.pendingSettlementGroupCount != null && <span>待结果 {job.pendingSettlementGroupCount}</span>}
      </div>
      {warnings.length > 0 && (
        <small role={job.settlementState === 'settled' ? 'status' : 'alert'}>
          {warnings.map((warning) => {
            const group = Number.isFinite(warning.groupId)
              ? `分组 ${warning.groupId}：`
              : ''
            return `${group}${jiuyouSettlementWarningLabel(warning.code)}`
          }).join('；')}
        </small>
      )}
    </div>
  )
}

export function AdminJiuyouAllGroupCaptureControl({
  accountOptions,
  existingJsonAccountOptions,
  accountsLoading,
  busy,
  existingLoginJsonOnly,
  concurrencyValue,
  intervalSecondsValue,
  settingsError,
  onExistingLoginJsonOnlyChange,
  onConcurrencyChange,
  onIntervalSecondsChange,
  onSettingsError,
  onStart,
  confirmStart,
}: {
  accountOptions: JiuyouAccountOption[]
  existingJsonAccountOptions: JiuyouAccountOption[]
  accountsLoading: boolean
  busy: boolean
  existingLoginJsonOnly: boolean
  concurrencyValue: string
  intervalSecondsValue: string
  settingsError?: string | null
  onExistingLoginJsonOnlyChange: (checked: boolean) => void
  onConcurrencyChange: (value: string) => void
  onIntervalSecondsChange: (value: string) => void
  onSettingsError?: (message: string | null) => void
  onStart: (settings: { existingLoginJsonOnly: boolean; concurrency: number; intervalSeconds: number }) => void
  confirmStart?: (message: string) => boolean
}) {
  // Keep the two server-provided batch pools separate; neither uses the
  // single-account selector's filters or historical account rows.
  const selectedAccountOptions = existingLoginJsonOnly ? existingJsonAccountOptions : accountOptions
  const readyCount = selectedAccountOptions.filter((account) => account.ready).length
  const disabled = busy || accountsLoading || readyCount === 0
  const toggleDisabled = busy || accountsLoading
  const requestStart = () => {
    if (disabled) return
    const concurrency = parseJiuyouBatchConcurrency(concurrencyValue)
    if (concurrency == null) {
      onSettingsError?.('并发数须为 1–16 的整数')
      return
    }
    const intervalSeconds = parseJiuyouBatchIntervalSeconds(intervalSecondsValue)
    if (intervalSeconds == null) {
      onSettingsError?.('账号启动间隔须为 0–300 秒')
      return
    }
    onSettingsError?.(null)
    const message = existingLoginJsonOnly
      ? `将只使用已有登录 JSON 账号采集九幽分组、积分排名与妖盟战力；会话失效时仅重新登录一次，渠道要求验证码时自动处理；验证码处理失败、超时或取消即停止。并发 ${concurrency}，账号启动间隔 ${formatJiuyouBatchIntervalSeconds(intervalSeconds)} 秒。自动去重并补齐已有分组；结果齐全时结算，可审核发布，不自动发布。开始吗？`
      : `将使用跨服采集账号池采集九幽分组、积分排名与妖盟战力。渠道要求验证码时自动处理；验证码处理失败、超时或取消即停止。并发 ${concurrency}，账号启动间隔 ${formatJiuyouBatchIntervalSeconds(intervalSeconds)} 秒。自动去重并补齐已有分组；结果齐全时结算，可审核发布，不自动发布。开始吗？`
    const confirmed = confirmStart ? confirmStart(message) : window.confirm(message)
    if (confirmed) onStart({ existingLoginJsonOnly, concurrency, intervalSeconds })
  }
  return (
    <div className="jiuyou-schedule-toolbar jiuyou-all-group-capture-control">
      <button
        type="button"
        className="btn btn-secondary"
        disabled={disabled}
        onClick={requestStart}
      >
        <Play size={15} aria-hidden="true" />
        全部账号获取分组
      </button>
      <label>
        <input
          type="checkbox"
          checked={existingLoginJsonOnly}
          disabled={toggleDisabled}
          onChange={(event) => onExistingLoginJsonOnlyChange(event.currentTarget.checked)}
        />
        只使用已有登录 JSON 的账号
      </label>
      <label className="jiuyou-batch-setting">
        <span>并发数</span>
        <input
          aria-label="并发数"
          type="number"
          min={1}
          max={16}
          step={1}
          inputMode="numeric"
          value={concurrencyValue}
          disabled={toggleDisabled}
          onChange={(event) => { onSettingsError?.(null); onConcurrencyChange(event.currentTarget.value) }}
        />
      </label>
      <label className="jiuyou-batch-setting">
        <span>账号启动间隔（秒）</span>
        <input
          aria-label="账号启动间隔（秒）"
          type="number"
          min={0}
          max={300}
          step="any"
          inputMode="decimal"
          value={intervalSecondsValue}
          disabled={toggleDisabled}
          onChange={(event) => { onSettingsError?.(null); onIntervalSecondsChange(event.currentTarget.value) }}
        />
      </label>
      {settingsError && <small className="jiuyou-all-group-capture-control__error" role="alert">{settingsError}</small>}
      <span className="hint">并发 1–16 · 间隔 0–300 秒</span>
      <small className="jiuyou-all-group-capture-control__counts">
        {accountsLoading
          ? existingLoginJsonOnly ? '正在读取已有登录 JSON 账号…' : '正在读取跨服采集账号池…'
          : existingLoginJsonOnly
            ? `已有登录 JSON ${selectedAccountOptions.length} 个 · 可用 ${readyCount} 个`
            : `跨服账号池 ${selectedAccountOptions.length} 个 · 可用 ${readyCount} 个`}
      </small>
      {!accountsLoading && readyCount === 0 && (
        <small className="jiuyou-all-group-capture-control__empty" role="status">
          {existingLoginJsonOnly ? '已有登录 JSON 中暂无可用账号。' : '跨服采集账号池暂无可用账号，请先检查账号池配置。'}
        </small>
      )}
    </div>
  )
}

function jiuyouBatchAccountStatusLabel(status: NonNullable<JiuyouCaptureJob['accounts']>[number]['status']) {
  switch (status) {
    case 'queued': return '等待中'
    case 'running': return '采集中'
    case 'success': return '成功'
    case 'duplicate': return '重复，已去重'
    case 'failed': return '失败'
    case 'skipped': return '跳过'
  }
}

export function AdminJiuyouAllBlocksProgress({ job }: { job: JiuyouCaptureJob }) {
  if (job.type !== 'jiuyou-all-group-capture' || job.blockMode !== true) return null
  const finalMode = job.finalBlockMode === true
  const accounts = job.accounts || []
  const total = job.accountTotal ?? accounts.length
  const completed = job.accountCompleted ?? accounts.filter(account => account.status !== 'queued' && account.status !== 'running').length
  const succeeded = job.accountSuccess ?? accounts.filter(account => account.status === 'success' || account.status === 'duplicate').length
  const failed = job.accountFailed ?? accounts.filter(account => account.status === 'failed').length
  const active = job.status === 'queued' || job.status === 'running'
  const valueOf = (account: NonNullable<JiuyouCaptureJob['accounts']>[number]) => {
    if (account.status === 'success' || account.status === 'duplicate') return 100
    if (typeof account.progress === 'number' && Number.isFinite(account.progress)) {
      return Math.min(100, Math.max(0, Math.round(account.progress)))
    }
    return account.status === 'skipped' || account.status === 'failed' ? 100 : 0
  }
  const overall = !active
    ? 100
    : accounts.length
      ? Math.round(accounts.reduce((sum, account) => sum + valueOf(account), 0) / accounts.length)
      : Math.min(100, Math.max(0, Math.round(job.progress || 0)))
  return (
    <section className="jiuyou-all-blocks-progress" aria-label={finalMode ? '16战区决赛采集进度' : '16战区采集进度'}>
      <div className="jiuyou-all-blocks-progress__overall">
        <div>
          <strong>{finalMode ? '决赛总进度' : '总进度'} {overall}%</strong>
          <span>{finalMode ? '决赛区块' : '区块'} {completed}/{total} 已完成 · 成功 {succeeded} · 失败 {failed}</span>
        </div>
        <progress max={100} value={overall} aria-label={finalMode ? '16战区决赛采集总进度' : '16战区采集总进度'} />
      </div>
      {accounts.length > 0 && <ul className="jiuyou-all-blocks-progress__blocks">
        {accounts.map(account => {
          const value = valueOf(account)
          return <li key={account.index}>
            <div>
              <span>{finalMode ? '决赛区块' : '区块'} {account.index}{account.label ? ` · ${account.label}` : ''}</span>
              <strong>{jiuyouBatchAccountStatusLabel(account.status)} {value}%</strong>
            </div>
            <progress max={100} value={value} aria-label={`${finalMode ? '决赛区块' : '区块'}${account.index}采集进度`} />
          </li>
        })}
      </ul>}
    </section>
  )
}

export function AdminJiuyouAllGroupCaptureSummary({ job }: { job: JiuyouCaptureJob }) {
  if (job.type !== 'jiuyou-all-group-capture') return null
  const accounts = job.accounts || []
  const total = job.accountTotal ?? accounts.length
  const completed = job.accountCompleted ?? accounts.filter((account) => account.status !== 'queued' && account.status !== 'running').length
  const succeeded = job.accountSuccess ?? accounts.filter((account) => account.status === 'success' || account.status === 'duplicate').length
  const failed = job.accountFailed ?? accounts.filter((account) => account.status === 'failed').length
  const skipped = job.accountSkipped ?? accounts.filter((account) => account.status === 'skipped').length
  const partial = job.partial === true || job.status === 'failed' || failed > 0 || skipped > 0 || completed < total
  const completedJob = job.status !== 'queued' && job.status !== 'running'

  return (
    <section className={`jiuyou-job-status jiuyou-all-group-capture-status is-${job.status}`} aria-live="polite">
      <strong>{displayJiuyouJobMessage(job)}</strong>
      {(job.status === 'queued' || job.status === 'running') && <progress max={100} value={job.progress} />}
      <div className="jiuyou-all-group-capture-status__summary">
        <span>账号进度 {completed}/{total}</span>
        <span>并发中 {job.activeAccountCount ?? 0}/{job.concurrency ?? 16}</span>
        <span>成功 {succeeded}</span>
        <span>失败 {failed}</span>
        <span>跳过 {skipped}</span>
      </div>
      <div className="jiuyou-all-group-capture-status__groups">
        <span>唯一分组 {job.groupCount ?? 0}</span>
        <span>新增入库 {job.addedGroupCount ?? 0}</span>
        <span>跨账号重复 {job.duplicateGroupCount ?? 0}</span>
        {job.powerCollectedCount != null && <span>已读取妖盟战力 {job.powerCollectedCount} 项</span>}
        {job.powerMissingCount != null && <span>战力缺失 {job.powerMissingCount} 项</span>}
        {job.missingRankCount != null && <span>积分/排名缺失 {job.missingRankCount} 项</span>}
        {job.updatedCount != null && <span>更新已有记录 {job.updatedCount} 条</span>}
      </div>
      {completedJob && <AdminJiuyouSettlementJobSummary job={job} />}
      {completedJob && renderCapturedScopeSummary(job.capturedScopes)}
      {partial && (job.status !== 'queued' && job.status !== 'running') && (
        <small role="alert">
          {failed > 0 || skipped > 0 || job.status === 'failed'
            ? '本批次未全部成功；已完成的账号结果已刷新，请展开核对失败或跳过项。'
            : (job.powerMissingCount ?? 0) > 0 || (job.missingRankCount ?? 0) > 0
              ? '本批次存在战力或积分/排名缺失；已保留返回数据，请展开核对逐账号说明。'
              : '本批次存在需核验的分组响应；已保留返回数据，请展开核对逐账号说明。'}
        </small>
      )}
      {accounts.length > 0 && (
        <details className="jiuyou-all-group-capture-status__details">
          <summary>查看逐账号结果（{accounts.length}）</summary>
          <ul>
            {accounts.map((account) => (
              <li key={account.index}>
                <span>{account.label || '采集账号'}（{account.index}）</span>
                <strong>{jiuyouBatchAccountStatusLabel(account.status)}</strong>
                {account.progress != null && <progress max={100} value={Math.min(100, Math.max(0, account.progress))}
                  aria-label={`${account.label || '账号'}采集进度`} />}
                {account.groupCount != null && <span>{account.groupCount} 个分组</span>}
                {account.originalWSFailureReason === 'login_no_response' && <small>已有会话无响应</small>}
                {account.originalWSFailureReason === 'session_expired' && <small>已有会话已失效</small>}
                {account.sessionRefreshAttempted === true && <small>已尝试重新登录</small>}
                {account.sessionRefreshRecovered === true && <small>重新登录后已恢复</small>}
                {account.message && <small>{displayJiuyouJobFailure(account.message)}</small>}
                {account.status === 'success' && account.exportRelativePath && <a className="btn btn-ghost btn-sm"
                  href={`/local-admin/jiuyou/jobs/${encodeURIComponent(job.id)}/exports/${account.index}`}>下载采集包</a>}
                {completedJob && renderCapturedScopeSummary(account.capturedScopes)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

export function displayJiuyouFailureStage(stage: JiuyouCaptureJob['failureStage']) {
  switch (stage) {
    case 'session': return '登录会话'
    case 'group': return '分组读取'
    case 'rank_snapshot': return '积分读取'
    case 'member_power': return '妖盟战力汇总'
    case 'settlement': return '结算校验'
    case 'finalize': return '结果整理'
    default: return null
  }
}

function capturedScopeLabels(scopes?: Array<{ zone: number; half: JiuyouHalf }>) {
  if (!scopes?.length) return []
  const halfOrder: Record<JiuyouHalf, number> = { upper: 0, lower: 1, final: 2 }
  const validScopes = scopes.filter((scope) => Number.isSafeInteger(scope.zone) && scope.zone > 0
    && (scope.half === 'upper' || scope.half === 'lower' || scope.half === 'final'))
  const uniqueScopes = new Map(validScopes.map((scope) => [`${scope.zone}:${scope.half}`, scope]))
  return [...uniqueScopes.values()]
    .sort((left, right) => left.zone - right.zone || halfOrder[left.half] - halfOrder[right.half])
    .map((scope) => `第${scope.zone}战区·${halfLabel(scope.half)}`)
}

function renderCapturedScopeSummary(scopes?: Array<{ zone: number; half: JiuyouHalf }>) {
  const labels = capturedScopeLabels(scopes)
  return labels.length > 0
    ? <small className="jiuyou-captured-scopes">实际采集范围：{labels.join('、')}</small>
    : null
}

export function AdminJiuyouReviewDisclosure({ captureId, children }: {
  captureId: string
  children: ReactNode
}) {
  const contentId = `jiuyou-review-${captureId}`
  return (
    <details className="jiuyou-review-details">
      <summary className="jiuyou-review-details__toggle" aria-controls={contentId}>
        <span className="jiuyou-review-details__label">
          <ChevronDown size={16} aria-hidden="true" />
          <span className="is-collapsed">展开战区审核</span>
          <span className="is-expanded">收起战区审核</span>
        </span>
      </summary>
      <div className="jiuyou-review-details__content" id={contentId}>
        {children}
      </div>
    </details>
  )
}

function JiuyouBatchEntryPlacement({ targetId, children }: { targetId?: string; children: ReactNode }) {
  const [host, setHost] = useState<HTMLElement | null>(null)
  useEffect(() => {
    setHost(targetId ? document.getElementById(targetId) : null)
  }, [targetId])
  return host ? createPortal(children, host) : children
}

export function AdminJiuyouPanel({ batchEntryTargetId }: { batchEntryTargetId?: string } = {}) {
  const [captures, setCaptures] = useState<JiuyouCapture[]>([])
  const [monthCaptures, setMonthCaptures] = useState<JiuyouCapture[]>([])
  const [captureMonths, setCaptureMonths] = useState<string[]>([])
  const [captureZones, setCaptureZones] = useState<number[]>([])
  const [blockCapture, setBlockCapture] = useState<{ blockCount: number; zoneCount: number } | null>(null)
  const [defaultPeriod, setDefaultPeriod] = useState<{ eventMonth: string; weekIndex: number } | null>(null)
  const [captureEventMonth, setCaptureEventMonth] = useState('')
  const [captureWeekIndex, setCaptureWeekIndex] = useState<number | null>(null)
  const [captureZone, setCaptureZone] = useState<number | null>(null)
  const [captureSettlement, setCaptureSettlement] = useState<JiuyouSettlementFilter>('all')
  const [matchExportScope, setMatchExportScope] = useState<'zone' | JiuyouHalf>('zone')
  const [accountOptions, setAccountOptions] = useState<JiuyouAccountOption[]>([])
  const [batchAccountOptions, setBatchAccountOptions] = useState<JiuyouAccountOption[]>([])
  const [settlementAccountSelections, setSettlementAccountSelections] = useState<Record<string, string>>({})
  const [existingJsonBatchAccountOptions, setExistingJsonBatchAccountOptions] = useState<JiuyouAccountOption[]>([])
  const [existingLoginJsonOnly, setExistingLoginJsonOnly] = useState(false)
  const [singleAccountExistingJsonOnly, setSingleAccountExistingJsonOnly] = useState(false)
  const [batchConcurrencyInput, setBatchConcurrencyInput] = useState('16')
  const [batchIntervalSecondsInput, setBatchIntervalSecondsInput] = useState('0')
  const [batchSettingsError, setBatchSettingsError] = useState<string | null>(null)
  const [batchError, setBatchError] = useState<string | null>(null)
  const [recentAccountIds, setRecentAccountIds] = useState<string[]>([])
  const [mode, setMode] = useState<CaptureMode>(isLocalJiuyouExportHost() ? 'local_export' : 'local_import')
  const [accountListMode, setAccountListMode] = useState<AccountListMode>('all')
  const [localAccountSource, setLocalAccountSource] = useState<LocalAccountSource>('catalog')
  const [accountQuery, setAccountQuery] = useState('')
  const [selectedAccountId, setSelectedAccountId] = useState('')
  const [form, setForm] = useState(EMPTY_FORM)
  const [localImportFiles, setLocalImportFiles] = useState<File[]>([])
  const localImportInputRef = useRef<HTMLInputElement>(null)
  const [activeJobId, setActiveJobId] = useState<string | null>(null)
  const [job, setJob] = useState<JiuyouCaptureJob | null>(null)
  const [selectedGroups, setSelectedGroups] = useState<Record<string, string>>({})
  const [classification, setClassification] = useState<Record<string, { zone: string; half: JiuyouHalf }>>({})
  const [factionDrafts, setFactionDrafts] = useState<Record<string, JiuyouFaction[]>>({})
  const [loading, setLoading] = useState(true)
  const [accountsLoading, setAccountsLoading] = useState(true)
  const [busyKey, setBusyKey] = useState('')
  const captureExportLocks = useRef(new Set<string>())
  const [exportingCaptureIds, setExportingCaptureIds] = useState<Set<string>>(() => new Set())
  const captureDeleteLocks = useRef(new Set<string>())
  const [deletingCaptureIds, setDeletingCaptureIds] = useState<Set<string>>(() => new Set())
  const captureLoadVersion = useRef(0)
  const scopeKeyRef = useRef('')
  const monthScopeRef = useRef('')
  const selectionRef = useRef<{ eventMonth: string; weekIndex: number | null; zone: number | null }>({
    eventMonth: '', weekIndex: null, zone: null,
  })
  selectionRef.current = { eventMonth: captureEventMonth, weekIndex: captureWeekIndex, zone: captureZone }
  const publishLock = useRef(false)
  const [publishProgress, setPublishProgress] = useState<{ id: string; current: number; total: number } | null>(null)
  const [publishReport, setPublishReport] = useState<{ succeeded: number; failures: string[] } | null>(null)
  const isPublishing = publishProgress !== null
  useEffect(() => { setPublishReport(null) }, [captureEventMonth, captureWeekIndex, captureZone, captureSettlement])
  const [error, setError] = useState<string | null>(null)
  const [accountsError, setAccountsError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [discussionEntries, setDiscussionEntries] = useState<JiuyouDiscussionAdminEntry[]>([])
  const [discussionLoading, setDiscussionLoading] = useState(false)
  const [discussionError, setDiscussionError] = useState<string | null>(null)
  const [discussionOpen, setDiscussionOpen] = useState(false)

  const loadMonthScope = useCallback((month: string) => {
    if (!month) return
    monthScopeRef.current = month
    void fetchJiuyouCaptures({ scope: 'month', eventMonth: month })
      .then((result) => {
        if (monthScopeRef.current === month) setMonthCaptures(result.rows)
      })
      .catch(() => {
        if (monthScopeRef.current === month) monthScopeRef.current = ''
      })
  }, [])

  const patchCaptureLists = useCallback((updater: (items: JiuyouCapture[]) => JiuyouCapture[]) => {
    setCaptures(updater)
    setMonthCaptures(updater)
  }, [])

  const load = useCallback(async () => {
    const version = ++captureLoadVersion.current
    const selection = selectionRef.current
    setLoading(true)
    setAccountsLoading(true)
    setError(null)
    setAccountsError(null)
    const capturesRequest = fetchJiuyouCaptures({
      scope: 'week',
      ...(selection.eventMonth
        ? { eventMonth: selection.eventMonth, weekIndex: selection.weekIndex ?? undefined }
        : {}),
      ...(selection.zone != null ? { zone: selection.zone } : {}),
    })
    const accountsRequest = fetchJiuyouAccounts()
    try {
      const result = await capturesRequest
      if (version === captureLoadVersion.current) {
        setCaptures(result.rows)
        setActiveJobId(result.activeJobId)
        setDefaultPeriod(result.defaultPeriod)
        if (result.months) setCaptureMonths(result.months)
        if (result.zones) setCaptureZones(result.zones)
        if (result.blockCapture) setBlockCapture(result.blockCapture)
        const effectiveMonth = result.scope?.eventMonth || result.defaultPeriod.eventMonth
        const effectiveWeek = result.scope?.weekIndex ?? result.defaultPeriod.weekIndex
        const effectiveZone = result.scope?.zone ?? null
        scopeKeyRef.current = `${effectiveMonth}|${effectiveWeek}|${effectiveZone ?? ''}`
        if (!selection.eventMonth && result.scope && result.scope.eventMonth !== result.defaultPeriod.eventMonth) {
          setCaptureEventMonth(result.scope.eventMonth)
          setCaptureWeekIndex(result.scope.weekIndex ?? null)
        }
        monthScopeRef.current = ''
        loadMonthScope(effectiveMonth)
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '加载九幽分组失败')
    } finally {
      setLoading(false)
    }
    try {
      const result = await accountsRequest
      setAccountOptions(result.rows)
      setBatchAccountOptions(result.batchRows || [])
      setExistingJsonBatchAccountOptions(result.existingJsonBatchRows || [])
      setRecentAccountIds(result.recentAccountIds || [])
    } catch (reason) {
      setAccountOptions([])
      setBatchAccountOptions([])
      setExistingJsonBatchAccountOptions([])
      setRecentAccountIds([])
      setAccountsError(reason instanceof Error ? reason.message : '加载九幽账号库失败')
    } finally {
      setAccountsLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    if (!defaultPeriod) return
    const month = captureEventMonth || defaultPeriod.eventMonth
    const week = captureWeekIndex ?? defaultPeriod.weekIndex
    const key = `${month}|${week}|${captureZone ?? ''}`
    if (scopeKeyRef.current === key) return
    scopeKeyRef.current = key
    let cancelled = false
    void fetchJiuyouCaptures({
      scope: 'week',
      eventMonth: month,
      weekIndex: week,
      ...(captureZone != null ? { zone: captureZone } : {}),
    }).then((result) => {
      if (cancelled) return
      setCaptures(result.rows)
      setActiveJobId(result.activeJobId)
      if (result.months) setCaptureMonths(result.months)
      if (result.zones) setCaptureZones(result.zones)
      if (result.blockCapture) setBlockCapture(result.blockCapture)
      if (monthScopeRef.current !== month) loadMonthScope(month)
    }).catch((reason: unknown) => {
      if (cancelled) return
      scopeKeyRef.current = ''
      setError(reason instanceof Error ? reason.message : '加载九幽分组失败')
    })
    return () => { cancelled = true }
  }, [captureEventMonth, captureWeekIndex, captureZone, defaultPeriod, loadMonthScope])

  useEffect(() => {
    if (!activeJobId) return
    let cancelled = false
    const poll = async () => {
      if (cancelled || isPageHidden()) return
      try {
        const next = await fetchJiuyouCaptureJob(activeJobId)
        if (cancelled) return
        setJob(next)
        if (next.status === 'queued' || next.status === 'running') return
        setActiveJobId(null)
        if (next.status === 'failed') {
          setMessage(null)
          if (next.type === 'jiuyou-all-group-capture') {
            // A batch may save successful accounts before a later one fails.
            // Refresh the authoritative capture list without changing the
            // existing single-account failed-job behavior.
            await load()
          }
          setError(next.type === 'jiuyou-all-group-capture'
            ? displayJiuyouJobMessage(next)
            : displayJiuyouJobFailure(next.message))
          return
        }
        setMessage(next.type === 'jiuyou-all-group-capture' ? displayJiuyouJobMessage(next) : next.message)
        await load()
      } catch (reason) {
        if (!cancelled) {
          setActiveJobId(null)
          setError(reason instanceof Error ? reason.message : '读取九幽采集进度失败')
        }
      }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 2000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [activeJobId, load])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (mode === 'local_import' && !localImportFiles.length) {
      setError('请选择本地采集包')
      return
    }
    if (usesAccountCatalog && !selectedAccountId) {
      setError('请选择账号库中的账号')
      return
    }
    if (usesAccountCredentials && (!form.account.trim() || !form.password)) {
      setError('请输入账号和密码')
      return
    }
    setBusyKey('capture')
    setError(null)
    setMessage(null)
    try {
      if (mode === 'local_import') {
        if (localImportFiles.length > MAX_LOCAL_IMPORT_FILES) {
          throw new Error(`一次最多导入 ${MAX_LOCAL_IMPORT_FILES} 个本地采集包`)
        }
        const inputs: unknown[] = []
        for (const file of localImportFiles) {
          if (file.size > MAX_LOCAL_IMPORT_BYTES) {
            throw new Error(`本地采集包过大：${file.name}`)
          }
          let input: unknown
          try {
            input = JSON.parse(await file.text())
          } catch {
            throw new Error(`本地采集包不是有效的 JSON 文件：${file.name}`)
          }
          inputs.push(input)
        }
        const results = []
        for (const input of inputs) results.push(await importJiuyouLocalPackage(input))
        setLocalImportFiles([])
        if (localImportInputRef.current) localImportInputRef.current.value = ''
        setMessage(results.length === 1
          ? results[0].message
          : `已依次导入 ${results.length} 个本地采集包`)
        await load()
        return
      }
      if (mode === 'local_mumu_export') {
        const result = await startJiuyouMumuLocalExport()
        setJob(null)
        setActiveJobId(result.jobId)
        setMessage('当前 MuMu 九幽采集已启动，完成后可下载导入包')
        return
      }
      const input = usesAccountCatalog
        ? { accountId: selectedAccountId }
        : { account: form.account.trim(), password: form.password }
      const isLocalExport = mode === 'local_export' || mode === 'local_chained_export'
      const result = isLocalExport
        ? await startJiuyouLocalExport({
          ...input,
          ...(mode === 'local_chained_export' ? { collectionMode: 'vpn_chained_socks5' as const } : {}),
        })
        : mode === 'catalog'
          ? await requestJiuyouCatalogCapture(selectedAccountId, singleAccountExistingJsonOnly, {
            startCatalog: startJiuyouCapture,
            startExistingJson: startCrossAccountJiuyouGroupCapture,
          })
          : await startJiuyouCapture(input)
      setForm(EMPTY_FORM)
      setSelectedAccountId('')
      setJob(null)
      setActiveJobId(result.jobId)
      setMessage(
        mode === 'local_chained_export'
          ? '本机分段采集已启动，完成后可下载导入包'
          : mode === 'local_export'
            ? '本机九幽采集已启动，完成后可下载导入包'
            : '九幽分组采集已启动',
      )
    } catch (reason) {
      setForm((current) => ({ ...current, password: '' }))
      setError(reason instanceof Error ? reason.message : '启动九幽采集失败')
    } finally {
      setBusyKey('')
    }
  }

  const blockZoneCount = blockCapture?.zoneCount ?? 16
  const blockAccountCount = blockCapture?.blockCount ?? 8

  async function startAllBlocksCapture() {
    if (busyKey) return
    setBusyKey('all-blocks-capture')
    setBatchError(null)
    setError(null)
    setMessage(null)
    try {
      const result = await startJiuyouAllBlocksCapture()
      setJob(null)
      setActiveJobId(result.jobId)
      const zoneCount = result.zoneCount ?? blockZoneCount
      setMessage(`${zoneCount} 战区 ${result.blockCount ?? blockAccountCount} 区块并发采集已启动（${result.blockCount ?? blockAccountCount} 个区块账号，0.12 秒请求间隔）。`)
    } catch (reason) {
      setBatchError(reason instanceof Error ? reason.message : `启动 ${blockZoneCount} 战区并发采集失败`)
    } finally {
      setBusyKey('')
    }
  }

  async function startFinalBlocksCapture() {
    if (busyKey) return
    setBusyKey('final-blocks-capture')
    setBatchError(null)
    setError(null)
    setMessage(null)
    try {
      const result = await startJiuyouFinalBlocksCapture()
      setJob(null)
      setActiveJobId(result.jobId)
      setMessage(`16 战区 8 区块决赛分组采集已启动（${result.blockCount ?? 8} 个区块账号，0.12 秒请求间隔）。`)
    } catch (reason) {
      setBatchError(reason instanceof Error ? reason.message : '启动 16 战区决赛并发采集失败')
    } finally {
      setBusyKey('')
    }
  }

  async function startAllGroupCapture(settings: {
    existingLoginJsonOnly: boolean
    concurrency: number
    intervalSeconds: number
  }) {
    setBusyKey('all-group-capture')
    setBatchError(null)
    setError(null)
    setMessage(null)
    try {
      const result = await startJiuyouAllGroupCapture(settings)
      setJob(null)
      setActiveJobId(result.jobId)
      setMessage(settings.existingLoginJsonOnly
        ? `已有登录 JSON 账号采集已启动，并发 ${settings.concurrency}，账号启动间隔 ${formatJiuyouBatchIntervalSeconds(settings.intervalSeconds)} 秒。`
        : `全部账号九幽分组采集已启动，并发 ${settings.concurrency}，账号启动间隔 ${formatJiuyouBatchIntervalSeconds(settings.intervalSeconds)} 秒。`)
    } catch (reason) {
      setBatchError(reason instanceof Error ? reason.message : '启动全部账号九幽分组采集失败')
    } finally {
      setBusyKey('')
    }
  }

  async function saveClassification(capture: JiuyouCapture) {
    if (captureDeleteLocks.current.has(capture.id)) return
    const draft = classification[capture.id] || { zone: String(capture.zone), half: capture.half }
    setBusyKey(`classification:${capture.id}`)
    setError(null)
    setMessage(null)
    try {
      const result = await updateJiuyouCaptureClassification(capture.id, {
        zone: Number(draft.zone),
        half: draft.half,
      })
      patchCaptureLists((current) => current.map((item) => item.id === capture.id ? result.capture : item))
      setMessage('战区划分已保存，请重新审核并发布')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存战区划分失败')
    } finally {
      setBusyKey('')
    }
  }

  function factionsFor(capture: JiuyouCapture, group: JiuyouGroupCapture) {
    const key = factionDraftKey(capture, group)
    return factionDrafts[key] || copyFactions(group.factions)
  }

  function updateFactionDraft(capture: JiuyouCapture, group: JiuyouGroupCapture, factions: JiuyouFaction[]) {
    const key = factionDraftKey(capture, group)
    setFactionDrafts((current) => ({ ...current, [key]: factions }))
  }

  async function saveFactions(capture: JiuyouCapture, group: JiuyouGroupCapture) {
    if (captureDeleteLocks.current.has(capture.id)) return
    const key = factionDraftKey(capture, group)
    setBusyKey(`factions:${key}`)
    setError(null)
    setMessage(null)
    try {
      const result = await updateJiuyouGroupFactions(capture.id, {
        gameType: group.gameType,
        groupId: group.groupId,
        factions: factionsFor(capture, group),
      })
      patchCaptureLists((current) => current.map((item) => item.id === capture.id ? result.capture : item))
      setFactionDrafts((current) => {
        const next = { ...current }
        delete next[key]
        return next
      })
      setMessage('阵营划分已保存，请重新审核并发布')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存阵营划分失败')
    } finally {
      setBusyKey('')
    }
  }

  function applyPublicationUpdate(updated: JiuyouCapture) {
    // A list request started before this write must not restore the previous status.
    captureLoadVersion.current += 1
    patchCaptureLists((current) => current.map((item) => item.id === updated.id ? updated : item))
  }

  async function publishCaptures(selection: JiuyouCapture[]) {
    if (publishLock.current || busyKey || loading) return
    const targets = selection.filter((capture) => !capture.publishedAt && !captureDeleteLocks.current.has(capture.id))
    if (!targets.length) return
    publishLock.current = true
    setBusyKey('publish')
    setError(null)
    setMessage(null)
    setPublishReport(null)
    const failures: string[] = []
    try {
      for (const [index, capture] of targets.entries()) {
        setPublishProgress({ id: capture.id, current: index + 1, total: targets.length })
        let reviewed = capture.status === 'confirmed'
        try {
          if (!reviewed) {
            const result = await confirmJiuyouCapture(capture.id)
            if (result.capture.id !== capture.id || result.capture.status !== 'confirmed') throw new Error('未收到审核成功的结果')
            applyPublicationUpdate(result.capture)
            reviewed = true
            if (result.capture.publishedAt) continue
          }
          const result = await publishJiuyouCapture(capture.id)
          if (result.capture.id !== capture.id || !result.capture.publishedAt) throw new Error('未收到发布成功的结果')
          applyPublicationUpdate(result.capture)
        } catch (reason) {
          const detail = reason instanceof Error ? reason.message : '请稍后重试'
          failures.push('第 ' + capture.zone + ' 战区 · ' + halfLabel(capture.half) + (reviewed ? '：发布失败，' : '：审核失败，') + detail)
        }
      }
      setPublishReport({ succeeded: targets.length - failures.length, failures })
    } finally {
      publishLock.current = false
      setPublishProgress(null)
      setBusyKey('')
    }
  }

  async function revokePublication(capture: JiuyouCapture) {
    if (captureDeleteLocks.current.has(capture.id)) return
    setPublishReport(null)
    setBusyKey('revoke:' + capture.id)
    setError(null)
    setMessage(null)
    try {
      const result = await revokeJiuyouPublication(capture.id)
      patchCaptureLists((current) => current.map((item) => item.id === capture.id ? result.capture : item))
      setMessage('九幽分组已撤回发布，会员暂不可查看')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '撤回九幽分组发布失败')
    } finally {
      setBusyKey('')
    }
  }

  async function settle(capture: JiuyouCapture, accountId: string) {
    if (accountsLoading || Boolean(busyKey) || captureDeleteLocks.current.has(capture.id)) return
    setBusyKey(`settlement:${capture.id}`)
    setError(null)
    setMessage(null)
    try {
      const result = await requestJiuyouSettlementIfAvailable(
        capture.id,
        accountId,
        settlementAccountOptions,
        settleJiuyouCapture,
      )
      if (!result) return
      setJob(null)
      setActiveJobId(result.jobId)
      setMessage('正在获取赛后累计积分并结算分组')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '启动九幽赛后结算失败')
    } finally {
      setBusyKey('')
    }
  }

  async function exportCaptureJson(captureId: string) {
    if (captureExportLocks.current.has(captureId) || captureDeleteLocks.current.has(captureId)) return
    captureExportLocks.current.add(captureId)
    setExportingCaptureIds(new Set(captureExportLocks.current))
    setError(null)
    setMessage(null)
    try {
      const source = await downloadJiuyouCaptureJson(captureId)
      setMessage(source === 'original'
        ? '已导出原始采集 JSON（全部小组，可通过导入 JSON 回导）'
        : '已导出可回导的入库数据 JSON（原始采集文件未保留或不可用，并非原文件）')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '导出九幽 JSON 失败')
    } finally {
      captureExportLocks.current.delete(captureId)
      setExportingCaptureIds(new Set(captureExportLocks.current))
    }
  }

  async function removeCapture(capture: JiuyouCapture) {
    if (captureDeleteLocks.current.has(capture.id)) return
    const publishedNotice = capture.publishedAt ? '\n已发布的内容也将从前台移除。' : ''
    if (!window.confirm(
      `确定删除第 ${capture.zone} 战区 · ${halfLabel(capture.half)}吗？\n`
      + `${capture.eventMonth} 第 ${capture.weekIndex} 周 · ${formatDate(capture.createdAt, true)}\n`
      + `将删除整张卡片及其全部 ${capture.groups.length} 个小组。${publishedNotice}\n`
      + '原始归档和已导出的文件会保留。',
    )) return
    setPublishReport(null)
    captureDeleteLocks.current.add(capture.id)
    setDeletingCaptureIds(new Set(captureDeleteLocks.current))
    setError(null)
    setMessage(null)
    try {
      await deleteJiuyouCapture(capture.id)
      captureLoadVersion.current += 1
      patchCaptureLists((current) => current.filter((item) => item.id !== capture.id))
      setMessage('九幽分组已删除')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '删除九幽分组失败')
    } finally {
      captureDeleteLocks.current.delete(capture.id)
      setDeletingCaptureIds(new Set(captureDeleteLocks.current))
    }
  }

  async function downloadLocalExport() {
    if (!job || job.type !== 'jiuyou-local-export' || job.status !== 'success') return
    const key = `local-export:${job.id}`
    setBusyKey(key)
    setError(null)
    setMessage(null)
    try {
      await downloadJiuyouLocalExport(job.id)
      setMessage('本地九幽采集包已下载，请在公网管理页导入审核')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '下载本地采集包失败')
    } finally {
      setBusyKey('')
    }
  }

  async function loadDiscussionEntries() {
    setDiscussionLoading(true)
    setDiscussionError(null)
    try {
      const result = await fetchAdminJiuyouDiscussionEntries()
      setDiscussionEntries(result.rows)
    } catch (reason) {
      setDiscussionError(reason instanceof Error ? reason.message : '加载讨论审核列表失败')
    } finally {
      setDiscussionLoading(false)
    }
  }

  async function removeDiscussionEntry(entry: JiuyouDiscussionAdminEntry) {
    const key = `discussion:${entry.kind}:${entry.id}`
    setBusyKey(key)
    setDiscussionError(null)
    try {
      await deleteAdminJiuyouDiscussionEntry(entry.kind, entry.id, '管理员审核')
      setDiscussionEntries((current) => current.map((item) => item.kind === entry.kind && item.id === entry.id
        ? { ...item, deleted: true, deletedAt: new Date().toISOString() }
        : item))
      setMessage('讨论记录已删除')
    } catch (reason) {
      setDiscussionError(reason instanceof Error ? reason.message : '删除讨论记录失败')
    } finally {
      setBusyKey('')
    }
  }

  const visibleAccountOptions = useMemo(() => {
    const query = accountQuery.trim().toLocaleLowerCase()
    const recentIds = new Set(mode === 'catalog' && singleAccountExistingJsonOnly
      ? recentJiuyouAccountIdsFromOptions(existingJsonBatchAccountOptions)
      : recentAccountIds)
    return selectJiuyouAccountOptionPool(accountOptions, existingJsonBatchAccountOptions, mode === 'catalog' && singleAccountExistingJsonOnly)
      .filter((option) => (
        (accountListMode === 'all'
          || (accountListMode === 'recent' && recentIds.has(option.accountId))
          || (accountListMode === 'used' && option.captureCount > 0))
        && (!query || [option.accountId, option.label, option.crossServerName, option.maskedAccount]
        .some((value) => value.toLocaleLowerCase().includes(query)))
      ))
  }, [accountListMode, accountOptions, accountQuery, existingJsonBatchAccountOptions, mode, recentAccountIds, singleAccountExistingJsonOnly])

  const settlementAccountOptions = useMemo(
    () => sortJiuyouAccountOptions(buildJiuyouSettlementAccountOptions(batchAccountOptions, accountOptions)),
    [accountOptions, batchAccountOptions],
  )

  const emptyAccountLabel = accountListMode === 'recent'
    ? '暂无最近九幽采集账号'
    : accountListMode === 'used'
      ? '暂无已用九幽采集账号'
      : '暂无可用账号'

  useEffect(() => {
    if (!selectedAccountId) return
    if (!visibleAccountOptions.some((option) => option.accountId === selectedAccountId)) setSelectedAccountId('')
  }, [accountListMode, selectedAccountId, visibleAccountOptions])

  const selectedEventMonth = captureEventMonth || defaultPeriod?.eventMonth || ''
  const selectedWeekIndex = captureWeekIndex || defaultPeriod?.weekIndex || 1
  const captureMonthOptions = useMemo(() => [...new Set([
    defaultPeriod?.eventMonth,
    ...(captureMonths.length ? captureMonths : captures.map((capture) => capture.eventMonth)),
  ].filter((value): value is string => Boolean(value)))].sort((left, right) => right.localeCompare(left)), [captureMonths, captures, defaultPeriod])
  const captureZoneOptions = useMemo(() => [...new Set(
    captureZones.length ? captureZones : captures.map((capture) => capture.zone),
  )].sort((left, right) => left - right), [captureZones, captures])
  const filteredCaptures = useMemo(() => selectedEventMonth
    ? filterAdminJiuyouCaptures(captures, {
      eventMonth: selectedEventMonth,
      weekIndex: selectedWeekIndex,
      zone: captureZone,
      settlement: captureSettlement,
    })
    : [], [captures, captureSettlement, captureZone, selectedEventMonth, selectedWeekIndex])
  const totalGroups = useMemo(
    () => filteredCaptures.reduce((total, item) => total + item.groups.length, 0),
    [filteredCaptures],
  )
  const unpublished = filteredCaptures.filter(({ capture }) => !capture.publishedAt).map(({ capture }) => capture)
  const publicationGroupCount = unpublished.reduce((count, capture) => count + capture.groups.length, 0)
  const pendingReviewCount = useMemo(
    () => filteredCaptures.filter(({ capture }) => capture.status === 'pending_review').length,
    [filteredCaptures],
  )
  const isLocalExportMode = mode === 'local_export' || mode === 'local_chained_export'
  const usesAccountCatalog = isLocalExportMode
    ? localAccountSource === 'catalog'
    : mode === 'catalog'
  const usesAccountCredentials = isLocalExportMode
    ? localAccountSource === 'credentials'
    : mode === 'credentials'
  const matchExportHalves = useMemo(() => new Set(
    captures
      .filter((capture) => capture.eventMonth === selectedEventMonth
        && capture.weekIndex === selectedWeekIndex
        && capture.zone === captureZone)
      .map((capture) => capture.half),
  ), [captureZone, captures, selectedEventMonth, selectedWeekIndex])
  const selectedMatchScopeReady = captureZone != null
    && (matchExportScope === 'zone'
      ? matchExportHalves.has('upper') && matchExportHalves.has('lower')
      : matchExportHalves.has(matchExportScope))
  const failureStage = job?.status === 'failed' ? displayJiuyouFailureStage(job.failureStage) : null

  async function exportMatchTable() {
    if (captureZone == null) return
    setBusyKey('match-table')
    setError(null)
    setMessage(null)
    try {
      await downloadJiuyouMatchTable({
        eventMonth: selectedEventMonth,
        weekIndex: selectedWeekIndex,
        zone: captureZone,
        scope: matchExportScope,
      })
      setMessage('九幽对阵表已下载')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '导出九幽对阵表失败')
    } finally {
      setBusyKey('')
    }
  }

  return (
    <section className="section admin-jiuyou-panel">
      <div className="toolbar admin-jiuyou-heading">
        <div>
          <h2>九幽管理</h2>
          <p className="hint">待审核 {pendingReviewCount} 份 · 已采集 {totalGroups} 个分组</p>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" disabled={loading || accountsLoading || isPublishing} onClick={() => void load()}>
          <RefreshCw size={15} aria-hidden="true" />
          {loading || accountsLoading ? '刷新中…' : '刷新'}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {message && <p className="hint" role="status">{message}</p>}

      <div className="jiuyou-admin-filters" aria-label="九幽分组筛选">
        <label>
          <span>月份</span>
          <select
            value={selectedEventMonth}
            disabled={isPublishing || (!defaultPeriod && loading)}
            onChange={(event) => {
              const nextMonth = event.target.value
              setCaptureEventMonth(nextMonth)
              setCaptureWeekIndex(nextMonth === defaultPeriod?.eventMonth ? null : 1)
            }}
          >
            {!selectedEventMonth && <option value="">正在加载当前周期…</option>}
            {captureMonthOptions.map((month) => <option key={month} value={month}>{month}</option>)}
          </select>
        </label>
        <label>
          <span>周次</span>
          <select disabled={isPublishing} value={selectedWeekIndex} onChange={(event) => setCaptureWeekIndex(Number(event.target.value))}>
            {[1, 2, 3, 4].map((weekIndex) => <option key={weekIndex} value={weekIndex}>第 {weekIndex} 周</option>)}
          </select>
        </label>
        <label>
          <span>战区</span>
          <select disabled={isPublishing} value={captureZone ?? ''} onChange={(event) => setCaptureZone(event.target.value ? Number(event.target.value) : null)}>
            <option value="">全部战区</option>
            {captureZoneOptions.map((zone) => <option key={zone} value={zone}>第 {zone} 战区</option>)}
          </select>
        </label>
        <label>
          <span>结算</span>
          <select disabled={isPublishing} value={captureSettlement} onChange={(event) => setCaptureSettlement(event.target.value as JiuyouSettlementFilter)}>
            <option value="all">全部状态</option>
            <option value="unsettled">待自动结算</option>
          </select>
        </label>
      </div>

      <form className={`jiuyou-capture-form${mode === 'local_import' ? ' is-local-import' : ''}`} onSubmit={submit}>
        <label className="jiuyou-capture-mode">
          <span>分组来源</span>
          <select value={mode} onChange={(event) => setMode(event.target.value as CaptureMode)}>
            {isLocalJiuyouExportHost() && <option value="local_export">本机采集并下载包</option>}
            {isLocalJiuyouExportHost() && <option value="local_chained_export">本机分段采集</option>}
            {isLocalJiuyouExportHost() && <option value="local_mumu_export">当前 MuMu 登录态</option>}
            <option value="local_import">导入本地采集包</option>
            {!isLocalJiuyouExportHost() && <option value="catalog">选择账号库</option>}
            {!isLocalJiuyouExportHost() && <option value="credentials">账号密码</option>}
          </select>
        </label>
        {isLocalExportMode && (
          <div className="jiuyou-account-source" role="group" aria-label="本机采集账号来源">
            <button type="button" className={localAccountSource === 'catalog' ? 'is-active' : undefined} aria-pressed={localAccountSource === 'catalog'} onClick={() => setLocalAccountSource('catalog')}>账号库</button>
            <button type="button" className={localAccountSource === 'credentials' ? 'is-active' : undefined} aria-pressed={localAccountSource === 'credentials'} onClick={() => setLocalAccountSource('credentials')}>账号密码</button>
          </div>
        )}
        {mode === 'local_import' ? (
          <label className="jiuyou-local-import-field">
            <span>本地采集包</span>
            <input
              ref={localImportInputRef}
              required
              type="file"
              accept="application/json,.json"
              multiple
              onChange={(event) => setLocalImportFiles(Array.from(event.target.files || []))}
            />
            <small>
              {localImportFiles.length
                ? `已选择 ${localImportFiles.length} 个文件：${localImportFiles.map((file) => file.name).join('、')}`
                : '可多选 JSON 文件'}
            </small>
          </label>
        ) : mode === 'local_mumu_export' ? (
          <p className="jiuyou-mumu-capture-note">
            使用当前 MuMu 的登录态获取分组。请先在 MuMu 中切换到目标半区账号；页面不会读取或显示登录材料。
          </p>
        ) : usesAccountCatalog ? (
          <>
            <label>
              <span>账号列表</span>
              <select value={accountListMode} onChange={(event) => setAccountListMode(event.target.value as AccountListMode)}>
                <option value="all">全部账号</option>
                <option value="recent">最近 20 个九幽采集账号</option>
                <option value="used">已用九幽采集账号</option>
              </select>
            </label>
            <label>
              <span>编号或跨服</span>
              <input
                type="search"
                value={accountQuery}
                onChange={(event) => setAccountQuery(event.target.value)}
                placeholder="采集编号、跨服或账号"
              />
            </label>
            <div className="jiuyou-account-picker">
              {mode === 'catalog' && (
                <AdminJiuyouExistingJsonAccountToggle
                  checked={singleAccountExistingJsonOnly}
                  disabled={accountsLoading || busyKey === 'capture'}
                  onChange={(checked) => {
                    setSingleAccountExistingJsonOnly(checked)
                    setSelectedAccountId('')
                  }}
                />
              )}
              <label>
                <span>九幽账号</span>
                <select
                  required
                  value={selectedAccountId}
                  disabled={accountsLoading || !visibleAccountOptions.length}
                  onChange={(event) => setSelectedAccountId(event.target.value)}
                >
                  <option value="">{accountsLoading ? '正在加载账号库…' : visibleAccountOptions.length ? '请选择账号' : emptyAccountLabel}</option>
                  {visibleAccountOptions.map((option) => (
                    <option key={option.accountId} value={option.accountId}>
                      {option.label || option.crossServerName || '未命名账号'}
                      {' · 编号 ' + option.accountId}
                      {option.maskedAccount && ' · ' + option.maskedAccount}
                      {option.captureCount > 0 && ` · 已采集 ${option.captureCount} 次`}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </>
        ) : (
          <>
            <label>
              <span>账号</span>
              <input
                required
                autoComplete="off"
                maxLength={64}
                value={form.account}
                onChange={(event) => setForm({ ...form, account: event.target.value })}
              />
            </label>
            <label>
              <span>密码</span>
              <input
                required
                type="password"
                autoComplete="new-password"
                maxLength={128}
                value={form.password}
                onChange={(event) => setForm({ ...form, password: event.target.value })}
              />
            </label>
          </>
        )}
        <button
          type="submit"
          className="btn jiuyou-capture-submit"
          disabled={isPublishing || busyKey === 'capture' || (usesAccountCatalog && !visibleAccountOptions.length)}
        >
          {mode === 'local_import' ? <FileUp size={16} aria-hidden="true" /> : <Play size={16} fill="currentColor" aria-hidden="true" />}
          {busyKey === 'capture' ? '启动中…' : mode === 'local_import' ? '导入分组' : mode === 'local_mumu_export' ? '开始 MuMu 采集' : mode === 'local_chained_export' ? '开始分段采集' : mode === 'local_export' ? '开始本机采集' : '采集分组'}
        </button>
      </form>

      <JiuyouBatchEntryPlacement targetId={batchEntryTargetId}>
        <div className="jiuyou-all-blocks-capture">
          <button type="button" className="btn" disabled={Boolean(busyKey) || isPublishing
            || (activeJobId != null && (job?.status === 'queued' || job?.status === 'running'))}
            onClick={() => void startAllBlocksCapture()}>
            <Play size={16} fill="currentColor" aria-hidden="true" />
            {busyKey === 'all-blocks-capture' ? '正在启动…' : `一键采集${blockZoneCount}战区`}
          </button>
          <p className="hint">自动选取 {blockAccountCount} 个区块账号并发采集 {blockZoneCount} 个战区（每账号 0.12 秒间隔），跑完后在下方核对/发布新增分组。</p>
          {job?.type === 'jiuyou-all-group-capture' && job.blockMode === true && job.finalBlockMode !== true && <AdminJiuyouAllBlocksProgress job={job} />}
        </div>
        <div className="jiuyou-all-blocks-capture">
          <button type="button" className="btn" disabled={Boolean(busyKey) || isPublishing
            || (activeJobId != null && (job?.status === 'queued' || job?.status === 'running'))}
            onClick={() => void startFinalBlocksCapture()}>
            <Play size={16} fill="currentColor" aria-hidden="true" />
            {busyKey === 'final-blocks-capture' ? '正在启动…' : '一键采集16战区决赛'}
          </button>
          <p className="hint">沿用同样的 8 个区块账号，每个账号同时读取相邻两个战区的九幽决赛分组（每账号 0.12 秒间隔），跑完后在下方核对/发布新增分组。</p>
          {job?.type === 'jiuyou-all-group-capture' && job.blockMode === true && job.finalBlockMode === true && <AdminJiuyouAllBlocksProgress job={job} />}
        </div>
        <details className="jiuyou-all-group-capture-entry jiuyou-workbench__settings">
          <summary>全部账号扫描（高级）<small>未配置范围时使用；占用账号自动跳过</small></summary>
          <AdminJiuyouAllGroupCaptureControl
            accountOptions={batchAccountOptions}
            existingJsonAccountOptions={existingJsonBatchAccountOptions}
            accountsLoading={accountsLoading}
            busy={Boolean(busyKey)}
            existingLoginJsonOnly={existingLoginJsonOnly}
            concurrencyValue={batchConcurrencyInput}
            intervalSecondsValue={batchIntervalSecondsInput}
            settingsError={batchSettingsError}
            onExistingLoginJsonOnlyChange={setExistingLoginJsonOnly}
            onConcurrencyChange={setBatchConcurrencyInput}
            onIntervalSecondsChange={setBatchIntervalSecondsInput}
            onSettingsError={setBatchSettingsError}
            onStart={(settings) => void startAllGroupCapture(settings)}
          />
          {busyKey === 'all-group-capture' && <p className="hint" role="status">正在启动分组任务…</p>}
          {batchError && <p className="error" role="alert">{batchError}</p>}
          {job?.type === 'jiuyou-all-group-capture' && <AdminJiuyouAllGroupCaptureSummary job={job} />}
        </details>
      </JiuyouBatchEntryPlacement>

      <section className="jiuyou-match-export" aria-labelledby="jiuyou-match-export-title">
        <div>
          <h3 id="jiuyou-match-export-title">导出对阵表</h3>
          <p className="hint">
            {captureZone == null
              ? '先在上方筛选中选择战区'
              : matchExportScope === 'zone'
                ? matchExportHalves.has('upper') && matchExportHalves.has('lower')
                  ? '将导出当前战区的上下半区'
                  : '当前战区缺少一个半区，暂不能合并导出'
              : matchExportHalves.has(matchExportScope)
                  ? `将导出第 ${captureZone} 战区${halfLabel(matchExportScope)}`
                  : `当前战区暂无${halfLabel(matchExportScope)}分组`}
          </p>
        </div>
        <div className="jiuyou-match-export-actions">
          <label>
            <span>范围</span>
            <select value={matchExportScope} onChange={(event) => setMatchExportScope(event.target.value as 'zone' | JiuyouHalf)}>
              <option value="zone">整战区（上下半区）</option>
              <option value="upper">上半区</option>
              <option value="lower">下半区</option>
              <option value="final">九幽决赛</option>
            </select>
          </label>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={isPublishing || !selectedMatchScopeReady || busyKey === 'match-table'}
            onClick={() => void exportMatchTable()}
          >
            <Download size={15} aria-hidden="true" />
            {busyKey === 'match-table' ? '导出中…' : '导出对阵表'}
          </button>
        </div>
      </section>

      <AdminJiuyouPredictionPanel
        captures={monthCaptures.length ? monthCaptures : captures}
        eventMonth={selectedEventMonth}
        zone={captureZone}
        disabled={isPublishing}
      />

      {accountsError && (
        <div className="jiuyou-account-error" role="alert">
          <span>{accountsError}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void load()}>重试账号库</button>
        </div>
      )}

      {job && job.type !== 'jiuyou-all-group-capture' && (
        <div className={`jiuyou-job-status is-${job.status}`} aria-live="polite">
          <AdminJiuyouCaptureJobSummary job={job} />
          <AdminJiuyouSettlementJobSummary job={job} />
          {failureStage && <small>失败阶段：{failureStage}</small>}
          {job.status === 'failed' ? <strong>已停止</strong> : <strong>{job.progress}%</strong>}
          {job.status !== 'failed' && <progress max={100} value={job.progress} />}
          {job.type === 'jiuyou-local-export' && job.status === 'success' && (
            <button type="button" className="btn btn-ghost btn-sm" disabled={busyKey === `local-export:${job.id}`} onClick={() => void downloadLocalExport()}>
              <Download size={15} aria-hidden="true" />
              下载采集包
            </button>
          )}
        </div>
      )}

      {filteredCaptures.length > 0 && (
        <div className="jiuyou-publish-bar">
          <div>
            <strong>{selectedEventMonth} 第 {selectedWeekIndex} 周 · {captureZone == null ? '全部战区' : '第 ' + captureZone + ' 战区'}</strong>
            <span className="hint">
              {captureSettlement === 'unsettled' && '筛选未结算，按整张卡发布 · '}
              {unpublished.length ? <>待发布 {unpublished.length} 份，共 {publicationGroupCount} 个小组</> : '当前分组已全部发布'}
            </span>
          </div>
          <button type="button" className="btn btn-sm jiuyou-confirm-button" data-jiuyou-publish-all=""
            disabled={!unpublished.length || loading || Boolean(busyKey) || isPublishing || unpublished.some((item) => deletingCaptureIds.has(item.id))}
            onClick={() => void publishCaptures(unpublished)}>
            <Upload size={15} aria-hidden="true" />
            {publishProgress ? <>正在发布 {publishProgress.current}/{publishProgress.total}</> : '一键审核并发布所有分组'}
          </button>
        </div>
      )}
      {publishReport && (
        <div className={publishReport.failures.length ? 'error' : 'hint'} role={publishReport.failures.length ? 'alert' : 'status'}>
          已发布 {publishReport.succeeded} 份{publishReport.failures.length ? <>，失败 {publishReport.failures.length} 份。再次点击只处理未发布的分组。</> : '，会员现在可以查看。'}
          {publishReport.failures.map((failure, index) => <div key={index}>{failure}</div>)}
        </div>
      )}

      <div className="jiuyou-capture-list">
        {filteredCaptures.map(({ capture, groups }) => {
          const preferred = defaultGroup({ ...capture, groups })
          const selectedKey = selectedGroups[capture.id] || (preferred ? groupKey(preferred) : '')
          const selected = groups.find((group) => groupKey(group) === selectedKey) || preferred
          const draft = classification[capture.id] || { zone: String(capture.zone), half: capture.half }
          const selectedSettled = selected ? isAdminJiuyouGroupSettled(selected) : false
          const isFinalCapture = capture.half === 'final'
          const isDeleting = deletingCaptureIds.has(capture.id)
          const captureBusy = busyKey.endsWith(`:${capture.id}`) || busyKey.startsWith(`factions:${capture.id}:`)
          const settlementAccountId = selectedJiuyouSettlementAccountId(capture, settlementAccountSelections, settlementAccountOptions)
          const settlementUnavailable = isPublishing || accountsLoading
            || isDeleting
            || busyKey === 'all-group-capture'
            || settlementAccountOptions.length === 0
            || !settlementAccountId
            || busyKey === `settlement:${capture.id}`
          const selectedFactions = selected ? factionsFor(capture, selected) : []
          return (
            <article className="jiuyou-capture-record" key={capture.id} aria-busy={isDeleting || publishProgress?.id === capture.id}>
              <header className="jiuyou-capture-record__header">
                <div>
                  <AdminJiuyouCaptureHeading capture={capture} />
                  <small>{capture.eventMonth} 第 {capture.weekIndex} 周 · {formatDate(capture.createdAt, true)}</small>
                </div>
                <div className="jiuyou-review-actions">
                  <span className={`jiuyou-review-state is-${capture.status}`}>
                    {capture.publishedAt ? '已发布' : capture.status === 'confirmed' ? '已审核' : '待审核'}
                  </span>
                  {!capture.publishedAt && (
                    <AdminJiuyouPublishCaptureButton
                      capture={capture}
                      busy={isDeleting || loading || Boolean(busyKey) || isPublishing}
                      publishing={publishProgress?.id === capture.id}
                      onPublish={() => void publishCaptures([capture])}
                    />
                  )}
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    data-jiuyou-export={capture.id}
                    disabled={isDeleting || exportingCaptureIds.has(capture.id)}
                    title="导出全部小组，可通过导入 JSON 回导；优先原始采集文件，未保留时标注入库数据"
                    aria-label={`导出第 ${capture.zone} 战区${halfLabel(capture.half)}全部分组 JSON`}
                    onClick={() => void exportCaptureJson(capture.id)}
                  >
                    <Download size={15} aria-hidden="true" />
                    {exportingCaptureIds.has(capture.id) ? '导出中…' : '导出 JSON'}
                  </button>
                  <label className="jiuyou-settlement-account">
                    <span>结算账号</span>
                    <select
                      aria-label="结算账号"
                      value={settlementAccountId}
                      disabled={isDeleting || accountsLoading || busyKey === 'all-group-capture' || settlementAccountOptions.length === 0 || busyKey === `settlement:${capture.id}`}
                      style={{ width: '10rem', maxWidth: '12rem', minWidth: 0 }}
                      onChange={(event) => {
                        const accountId = event.currentTarget.value
                        setSettlementAccountSelections((current) => ({
                          ...current,
                          [capture.id]: accountId,
                        }))
                      }}
                    >
                      <option value="">
                        {accountsLoading ? '正在加载账号…' : settlementAccountOptions.length ? '选择结算账号' : '暂无可用账号'}
                      </option>
                      {settlementAccountOptions.map((option) => (
                        <option key={option.accountId} value={option.accountId}>
                          {jiuyouSettlementAccountLabel(option)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    disabled={settlementUnavailable}
                    onClick={() => void settle(capture, settlementAccountId)}
                  >
                    <RefreshCw size={15} aria-hidden="true" />
                    {busyKey === `settlement:${capture.id}`
                      ? '结算启动中…'
                      : isFinalCapture
                        ? selectedSettled ? '重新读取结束排名' : '读取结束排名'
                        : selectedSettled ? '重新获取结束分数' : '结算并获取结束分数'}
                  </button>
                  {accountsLoading && <small className="muted">正在加载可用结算账号</small>}
                  {!accountsLoading && settlementAccountOptions.length === 0 && <small className="muted">暂无可用结算账号</small>}
                  {(busyKey === 'all-group-capture' || (activeJobId && job?.type === 'jiuyou-all-group-capture' && (job.status === 'queued' || job.status === 'running'))) && (
                    <small className="muted">批采任务运行中，暂不可结算</small>
                  )}
                  {capture.publishedAt && (
                    <button
                      type="button"
                      className="btn btn-sm jiuyou-revoke-button"
                      disabled={isPublishing || isDeleting || busyKey === 'revoke:' + capture.id}
                      onClick={() => void revokePublication(capture)}
                    >
                      <Undo2 size={15} aria-hidden="true" />
                      撤回发布
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    data-jiuyou-delete={capture.id}
                    disabled={isPublishing || isDeleting || captureBusy || exportingCaptureIds.has(capture.id)}
                    aria-label={`删除第 ${capture.zone} 战区${halfLabel(capture.half)}全部分组`}
                    onClick={() => void removeCapture(capture)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                    {isDeleting ? '删除中…' : '删除'}
                  </button>
                </div>
              </header>

              <AdminJiuyouReviewDisclosure captureId={capture.id}>
              <div className="jiuyou-classification-row">
                <label>
                  <span>战区</span>
                  <select
                    value={draft.zone}
                    onChange={(event) => setClassification({
                      ...classification,
                      [capture.id]: { ...draft, zone: event.target.value },
                    })}
                  >
                    {Array.from({ length: JIUYOU_ZONE_COUNT }, (_, index) => index + 1).map((zone) => (
                      <option value={zone} key={zone}>第 {zone} 战区</option>
                    ))}
                  </select>
                </label>
                <label>
                  <span>半区</span>
                  <select
                    value={draft.half}
                    onChange={(event) => setClassification({
                      ...classification,
                      [capture.id]: { ...draft, half: event.target.value as JiuyouHalf },
                    })}
                  >
                    <option value="upper">上半区</option>
                    <option value="lower">下半区</option>
                    <option value="final">九幽决赛（不分半区）</option>
                  </select>
                </label>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={isPublishing || isDeleting || busyKey === `classification:${capture.id}`}
                  onClick={() => void saveClassification(capture)}
                >
                  <Save size={15} aria-hidden="true" />
                  保存划分
                </button>
              </div>

              <p className="jiuyou-detection-note">
                自动识别：第 {capture.detectedZone} 战区 · {halfLabel(capture.detectedHalf)}
                {capture.half === 'final'
                  ? '（九幽决赛不分半区）'
                  : capture.detectedZone !== capture.zone || capture.detectedHalf !== capture.half
                    ? '（当前已手动调整）'
                    : '（与当前划分一致）'}
              </p>

              <div className="jiuyou-group-toolbar">
                <label>
                  <span>分组</span>
                  <select
                    value={selectedKey}
                    onChange={(event) => setSelectedGroups({ ...selectedGroups, [capture.id]: event.target.value })}
                  >
                    {groups.map((group) => (
                      <option value={groupKey(group)} key={groupKey(group)}>
                        {group.groupLabel}
                      </option>
                    ))}
                  </select>
                </label>
                <span className={selectedSettled ? 'jiuyou-score-ready' : 'muted'}>
                  {isFinalCapture
                    ? selectedSettled
                      ? '已读取九幽决赛结束排名，结算状态已解锁'
                      : '等待完整的九幽决赛结束排名'
                    : selectedSettled
                      ? `已按第 ${capture.resultWeekIndex} 周结束累计积分结算`
                      : capture.hasSettledScores
                        ? `已读取第 ${capture.resultWeekIndex} 周赛后积分；完整结算仍以分组校验为准`
                        : '游戏累计积分暂未返回'}
                </span>
              </div>

              {selected ? (
                <>
                  <section className="jiuyou-faction-editor" aria-labelledby={`jiuyou-factions-${capture.id}`}>
                    <div className="jiuyou-faction-editor__header">
                      <div>
                        <h4 id={`jiuyou-factions-${capture.id}`}>阵营划分</h4>
                        <p className="hint">中立阵营仅展示，不参与胜负预测。</p>
                      </div>
                      <div className="jiuyou-faction-editor__actions">
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={selectedFactions.length >= 12}
                          onClick={() => updateFactionDraft(capture, selected, [
                            ...selectedFactions,
                            { label: `阵营${selectedFactions.length + 1}`, unionIds: [], neutral: false },
                          ])}
                        >
                          <Plus size={15} aria-hidden="true" />
                          添加阵营
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          disabled={selectedFactions.length >= 12 || selectedFactions.some((faction) => faction.neutral)}
                          onClick={() => updateFactionDraft(capture, selected, [
                            ...selectedFactions,
                            { label: '中立阵营', unionIds: [], neutral: true },
                          ])}
                        >
                          <Plus size={15} aria-hidden="true" />
                          添加中立阵营
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={isPublishing || isDeleting || busyKey === `factions:${factionDraftKey(capture, selected)}`}
                          onClick={() => void saveFactions(capture, selected)}
                        >
                          <Save size={15} aria-hidden="true" />
                          {busyKey === `factions:${factionDraftKey(capture, selected)}` ? '保存中…' : '保存阵营划分'}
                        </button>
                      </div>
                    </div>
                    {selectedFactions.length ? (
                      <div className="jiuyou-faction-list">
                        {selectedFactions.map((faction, factionIndex) => (
                          <div className="jiuyou-faction-row" key={`${factionIndex}:${faction.label}`}>
                            <label>
                              <span className="sr-only">阵营名称</span>
                              <input
                                aria-label={`阵营 ${factionIndex + 1} 名称`}
                                maxLength={24}
                                value={faction.label}
                                onChange={(event) => updateFactionDraft(capture, selected, selectedFactions.map((item, index) => (
                                  index === factionIndex ? { ...item, label: event.target.value } : item
                                )))}
                              />
                            </label>
                            <label className="jiuyou-faction-neutral">
                              <input
                                type="checkbox"
                                checked={faction.neutral}
                                onChange={(event) => updateFactionDraft(capture, selected, selectedFactions.map((item, index) => (
                                  index === factionIndex
                                    ? { ...item, neutral: event.target.checked }
                                    : event.target.checked ? { ...item, neutral: false } : item
                                )))}
                              />
                              <span>中立，不参与押注</span>
                            </label>
                            <span className="jiuyou-faction-count">{faction.unionIds.length} 个妖盟</span>
                            <button
                              type="button"
                              className="icon-btn"
                              title="删除阵营"
                              aria-label={`删除${faction.label || `阵营 ${factionIndex + 1}`}`}
                              onClick={() => updateFactionDraft(capture, selected, selectedFactions.filter((_, index) => index !== factionIndex))}
                            >
                              <Trash2 size={15} aria-hidden="true" />
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : <p className="hint">暂未划分阵营。添加阵营后，可在下方为妖盟分配归属。</p>}
                  </section>

                  <div className="table-wrap jiuyou-group-table">
                  <table className="data">
                    <thead>
                      <tr>
                        <th className="num">初始排名</th>
                        <th>妖盟</th>
                        <th className="num">战力</th>
                        <th>盟主</th>
                        {!isFinalCapture && <th className="num">{selectedSettled ? '结束累计积分' : '当前累计积分'}</th>}
                        {!isFinalCapture && <th className="num">组内分数</th>}
                        {!isFinalCapture && <th className="num">总榜</th>}
                        <th>阵营</th>
                        <th className="num">gameType</th>
                        <th className="num">groupId</th>
                        {selectedSettled && <th className="num">结束排名</th>}
                        {selectedSettled && !isFinalCapture && <th className="num">本周加分</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {selected.alliances.map((alliance) => (
                        <tr key={alliance.unionId}>
                          <td className="num">{alliance.seedRank || '—'}</td>
                        <td>{alliance.name || '未命名妖盟'}</td>
                        <td className="num">{alliance.power ? formatPower(alliance.power) : '—'}</td>
                        <td>{alliance.leaderName || '—'}</td>
                          {!isFinalCapture && <td className="num">{alliance.score == null ? '—' : `${alliance.score} 分`}</td>}
                          {!isFinalCapture && <td className="num">{alliance.cityScore == null ? '—' : `${alliance.cityScore} 分`}</td>}
                          {!isFinalCapture && <td className="num">{alliance.overallRank || '—'}</td>}
                          <td className="jiuyou-faction-assignment">
                            <select
                              aria-label={`${alliance.name || '妖盟'}阵营`}
                              value={selectedFactions.find((faction) => faction.unionIds.includes(alliance.unionId))?.label || ''}
                              onChange={(event) => {
                                const label = event.target.value
                                updateFactionDraft(capture, selected, selectedFactions.map((faction) => {
                                  const withoutAlliance = faction.unionIds.filter((unionId) => unionId !== alliance.unionId)
                                  return faction.label === label
                                    ? { ...faction, unionIds: [...withoutAlliance, alliance.unionId] }
                                    : { ...faction, unionIds: withoutAlliance }
                                }))
                              }}
                            >
                              <option value="">未划分</option>
                              {selectedFactions.map((faction, index) => (
                                <option value={faction.label} key={`${index}:${faction.label}`}>
                                  {faction.label || `阵营 ${index + 1}`}{faction.neutral ? '（中立）' : ''}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="num">{selected.gameType}</td>
                          <td className="num">{selected.groupId}</td>
                          {selectedSettled && <td className="num">
                            {alliance.finalRank}
                            {isFinalCapture && selected.gameType === 4 && alliance.finalRank === 1 && <span className="jiuyou-final-champion">九幽冠军</span>}
                          </td>}
                          {selectedSettled && !isFinalCapture && (
                            <td className="num jiuyou-weekly-points">+{alliance.weeklyPoints}</td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                </>
              ) : <div className="empty">本次采集没有可审核的分组</div>}
              </AdminJiuyouReviewDisclosure>
            </article>
          )
        })}
        {!filteredCaptures.length && !loading && <div className="empty">当前筛选条件下暂无九幽分组</div>}
        {loading && !captures.length && <div className="empty">正在加载九幽分组…</div>}
      </div>

      <details
        className="jiuyou-discussion-moderation"
        open={discussionOpen}
        onToggle={(event) => {
          const open = event.currentTarget.open
          setDiscussionOpen(open)
          if (open && !discussionEntries.length && !discussionLoading) void loadDiscussionEntries()
        }}
      >
        <summary>
          <span><MessageSquareText size={17} aria-hidden="true" />讨论审核</span>
          <small>最近 {discussionEntries.length} 条</small>
        </summary>
        <div className="jiuyou-discussion-moderation__toolbar">
          <span className="hint">客户端的分组讨论在此独立处理。</span>
          <button type="button" className="btn btn-ghost btn-sm" disabled={discussionLoading} onClick={() => void loadDiscussionEntries()}>
            <RefreshCw size={15} aria-hidden="true" />
            {discussionLoading ? '刷新中…' : '刷新'}
          </button>
        </div>
        {discussionError && <p className="error" role="alert">{discussionError}</p>}
        {discussionLoading && !discussionEntries.length ? <div className="empty">正在加载讨论审核列表…</div> : (
          <div className="table-wrap jiuyou-discussion-moderation__table">
            <table className="data">
              <thead>
                <tr>
                  <th>分组</th>
                  <th>类型</th>
                  <th>作者</th>
                  <th>内容</th>
                  <th>时间</th>
                  <th>状态</th>
                  <th aria-label="操作" />
                </tr>
              </thead>
              <tbody>
                {discussionEntries.map((entry) => (
                  <tr key={`${entry.kind}:${entry.id}`}>
                    <td>第 {entry.zone} 战区·{halfLabel(entry.half)}·{entry.groupLabel}</td>
                    <td>{entry.kind === 'topic' ? '主题' : '回复'}</td>
                    <td>{entry.authorName}</td>
                    <td className="jiuyou-discussion-moderation__body">
                      {entry.title && <strong>{entry.title}</strong>}
                      <span>{entry.body}</span>
                    </td>
                    <td>{formatDate(entry.createdAt, true)}</td>
                    <td>{entry.deleted ? '已删除' : '可见'}</td>
                    <td>
                      {!entry.deleted && (
                        <button
                          type="button"
                          className="icon-btn jiuyou-discussion-delete"
                          disabled={busyKey === `discussion:${entry.kind}:${entry.id}`}
                          title="删除讨论记录"
                          aria-label="删除讨论记录"
                          onClick={() => void removeDiscussionEntry(entry)}
                        >
                          <Trash2 size={15} aria-hidden="true" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!discussionEntries.length && <div className="empty">暂无需审核的讨论记录</div>}
          </div>
        )}
      </details>
    </section>
  )
}
