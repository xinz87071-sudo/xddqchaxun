import type { AccountJsonRefreshState } from './adminAccountJsonRefresh'
import '../styles/adminLoginTask.css'

const taskLabels = {
  starting: '提交中', running: '进行中', success: '材料就绪', failed: '未完成',
  needs_selection: '待选区服', unverified: '待核对',
} satisfies Record<AccountJsonRefreshState['status'], string>

/** A material task is not proof of WSS verification or of a completed collection. */
export function AdminLoginTaskStatus({ task }: { task?: AccountJsonRefreshState }) {
  const provider = task?.loginProvider === 'legacy' ? '常规登录'
    : task?.loginProvider === 'ni' ? (task.sessionResumed === true ? 'NI 续登' : 'NI 登录')
      : task?.loginProvider === 'authorized_resume' ? '授权续登' : '未上报'
  return <div className="admin-login-task" role="status" aria-atomic="true" data-status={task?.status || 'idle'}>
    {task?.configuredMethod && !task.loginProvider && task.status === 'failed' ? (
      <span>本次配置：{task.configuredMethod === 'ni' ? 'NI 登录' : '常规登录'}</span>
    ) : null}
    <span>实际登录方案 <strong>{provider}</strong></span>
    <span>登录任务 <strong>{task ? taskLabels[task.status] : '本页无记录'}</strong></span>
  </div>
}
