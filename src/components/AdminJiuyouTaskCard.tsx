/* Hierarchy: scope + live status primary; account + progress secondary; editing/logs tertiary.
 * One page-primary action belongs to the workbench. Reuse --bg-s1/--bg-s2/--border/
 * --fg/--fg-secondary/--primary and --radius-control; do not introduce a new palette. */
import type { ReactNode } from 'react'
import { AdminLoginTaskStatus } from './AdminLoginTaskStatus'
import type { AccountJsonRefreshState } from './adminAccountJsonRefresh'
import type { JiuyouCaptureJob, JiuyouScheduleAccount } from '../localData/types'
import { loginDiagnosticLines, wssVerificationText } from '../localData/loginDiagnostics'

type TaskResult = NonNullable<JiuyouCaptureJob['accounts']>[number]
const stateLabels: Record<TaskResult['status'], string> = {
  queued: '等待中', running: '采集中', success: '已完成', duplicate: '重复结果', failed: '失败', skipped: '已跳过',
}
function timeLabel(value?: string | null) {
  if (!value) return '尚未记录'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '时间未知' : new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date)
}

export function AdminJiuyouTaskCard({ scopeLabel, account, result, jobId, busy, refreshing = false, loginTask, selection, queued, onRefresh, onStart, children }: {
  scopeLabel: string; account?: JiuyouScheduleAccount; result?: TaskResult; jobId?: string
  loginTask?: AccountJsonRefreshState; selection?: ReactNode; queued?: boolean
  busy: boolean; refreshing?: boolean; onRefresh: () => void; onStart: () => void; children?: ReactNode
}) {
  const diagnostics = loginDiagnosticLines(account?.loginDiagnostics)
  const status = result ? stateLabels[result.status] : queued ? '等待中' : '未运行'
  const progress = Math.min(100, Math.max(0, result?.progress ?? 0))
  return <article className={`jiuyou-task-card is-${result?.status || 'idle'}`}>
    <header className="jiuyou-task-card__header">
      <h4>{scopeLabel}</h4><span className="jiuyou-task-card__status" role="status">{status}</span>
    </header>
    <div className="jiuyou-task-card__account">
      <strong>{account?.mountainName || account?.crossServerName || account?.label || '尚未选择账号'}</strong>
      <span>{account?.maskedAccount || account?.accountId || '展开配置，选择采集账号'}</span>
      {account && <small>{account.serverRange || (account.serverId ? `角色区服 ${account.serverId}` : '服段尚未记录')}
        {account.regionId ? ` · 跨服 ${account.regionId}` : ''}</small>}
    </div>
    {account && <dl className="jiuyou-task-card__metadata">
      <div><dt>登录 JSON</dt><dd>{!account.hasLoginMaterial ? '未生成' : account.loginMaterialFileExists === false ? '文件缺失' : '已生成'}</dd></div>
      <div><dt>更新时间</dt><dd>{timeLabel(account.loginMaterialCapturedAt)}</dd></div>
      <div><dt>游戏 WSS</dt><dd title={wssVerificationText(account.loginDiagnostics)}>{wssVerificationText(account.loginDiagnostics).split('；')[0]}</dd></div>
    </dl>}
    {account && <AdminLoginTaskStatus task={loginTask} />}
    {selection}
    {loginTask && (loginTask.status === 'failed' || loginTask.status === 'unverified') &&
      <p className="error" role="alert">{loginTask.message}</p>}
    <div className="jiuyou-task-card__progress">
      <div><span>{result?.message || (queued ? '等待分组进度…' : refreshing ? '正在更新账号信息…' : '准备就绪后可立即启动')}</span>{result && <b>{progress}%</b>}</div>
      <progress max={100} value={progress} aria-label={`${scopeLabel}采集进度`} />
      {result?.partial && <small className="jiuyou-task-card__warning">部分数据缺失，请查看任务详情</small>}
    </div>
    <div className="jiuyou-task-card__actions">
      <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !account} onClick={onStart}
        aria-label={`采集所属完整区块：${scopeLabel}所在区块，覆盖两个战区和四个半区`}>采集区块</button>
      <button type="button" className="btn btn-ghost btn-sm" disabled={busy || !account} onClick={onRefresh}>{refreshing ? '刷新中…' : '刷新 JSON'}</button>
      {jobId && result?.status === 'success' && result.exportRelativePath && <a className="btn btn-ghost btn-sm"
        href={`/local-admin/jiuyou/jobs/${encodeURIComponent(jobId)}/exports/${result.index}`}>下载采集包</a>}
    </div>
    {children && <details className="jiuyou-task-card__details" open={!account || undefined}><summary>编辑分组配置</summary>{children}</details>}
    {(result || diagnostics.length > 0) && <details className="jiuyou-task-card__details">
      <summary>任务与账号详情</summary>
      {result && <div className="jiuyou-task-card__detail-body">
        <p>本次任务账号：{result.label}</p><p>{result.message || status}</p>
        {result.groupCount != null && <p>读取分组 {result.groupCount} · 战力 {result.powerCollectedCount ?? '—'} · 战力缺失 {result.powerMissingCount ?? '—'}</p>}
        {result.exportRelativePath && <p className="jiuyou-task-card__path">归档：{result.exportRelativePath}</p>}
      </div>}
      {diagnostics.map(line => <p key={line.phase}>{line.label}：{line.text}</p>)}
    </details>}
  </article>
}
