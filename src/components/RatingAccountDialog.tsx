import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  configureCrossRegionRatingAccount,
  fetchRatingAccountJob,
} from '../localData/client'

interface RatingAccountDialogProps {
  regionId: number
  unionId: string
  regionName: string
  onClose: () => void
  onConfigured: (ready: boolean) => void
}

function wait(milliseconds: number) {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds))
}

export function RatingAccountDialog({
  regionId,
  unionId,
  regionName,
  onClose,
  onConfigured,
}: RatingAccountDialogProps) {
  const [account, setAccount] = useState('')
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const cancelled = useRef(false)

  useEffect(() => {
    cancelled.current = false
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      cancelled.current = true
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (!account.trim() || !password) {
      setError('请输入游戏账号和密码')
      return
    }
    setSubmitting(true)
    setError(null)
    setMessage('正在保存评级账号…')
    try {
      const result = await configureCrossRegionRatingAccount(regionId, unionId, {
        account: account.trim(),
        password,
      })
      onConfigured(false)
      setPassword('')
      if (!result.jobId) {
        setMessage('评级账号和密码已保存到跨服账号表')
        if (result.refreshError) setError(`登录材料未刷新：${result.refreshError}`)
        return
      }
      setMessage('账号和密码已保存到跨服账号表，正在刷新登录材料并采集本跨服评级…')
      for (let attempt = 0; attempt < 120 && !cancelled.current; attempt += 1) {
        await wait(2000)
        if (cancelled.current) return
        const job = await fetchRatingAccountJob(regionId, unionId, result.jobId)
        if (job.status === 'running') {
          setMessage(job.progress?.message || job.message || '正在刷新登录材料…')
          continue
        }
        if (job.status === 'success') {
          onConfigured(true)
          setMessage('评级账号已配置，本跨服评级已更新')
        } else {
          setError(job.message || '评级账号刷新或采集失败，异常已记录给管理员')
          setMessage('评级账号和密码已保存到跨服账号表')
        }
        return
      }
      if (!cancelled.current) setError('评级采集超时，异常已保留在管理员板块')
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : '评级账号配置失败')
      setMessage(null)
    } finally {
      if (!cancelled.current) setSubmitting(false)
    }
  }

  return (
    <div className="rating-dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="rating-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rating-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <h2 id="rating-dialog-title">配置评级账号</h2>
          <button type="button" onClick={onClose} aria-label="关闭评级账号配置">×</button>
        </header>
        <form onSubmit={onSubmit}>
          <section className="rating-dialog-help" aria-labelledby="rating-dialog-help-title">
            <h3 id="rating-dialog-help-title">什么时候需要配置？</h3>
            <p>
              评级数据通常由系统自动获取。仅当未获取到评级数据，或评级数据不完整时需要手动配置。
              账号使用同一跨服内任意小号即可，不要求是本盟成员；当前评级显示正常时可以不配置。
            </p>
          </section>
          <p className="rating-dialog-security">
            账号密码仅写入服务器私密凭据表，网页不会回显。系统将使用该账号刷新登录材料，
            并更新 <strong>{regionId} · {regionName}</strong> 的成员评级。
          </p>
          <label>
            <span className="sr-only">游戏账号</span>
            <input
              value={account}
              onChange={(event) => setAccount(event.target.value)}
              autoComplete="username"
              placeholder="游戏账号"
              disabled={submitting}
              autoFocus
            />
          </label>
          <label>
            <span className="sr-only">游戏密码</span>
            <input
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
              placeholder="游戏密码"
              disabled={submitting}
            />
          </label>
          {message && <p className="rating-dialog-message" aria-live="polite">{message}</p>}
          {error && <p className="error" role="alert">{error}</p>}
          <footer>
            <button type="submit" className="rating-dialog-submit" disabled={submitting}>
              {submitting ? '正在更新评级…' : '保存并更新评级'}
            </button>
          </footer>
        </form>
      </section>
    </div>
  )
}
