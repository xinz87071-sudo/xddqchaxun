import { useEffect, useState, type FormEvent } from 'react'
import { configureCrossRegionRatingAccount } from '../localData/client'

interface RatingAccountDialogProps {
  regionId: number
  unionId: string
  regionName: string
  onClose: () => void
  onConfigured: (ready: boolean) => void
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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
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
    setMessage('正在提交审核…')
    try {
      const result = await configureCrossRegionRatingAccount(regionId, unionId, {
        account: account.trim(),
        password,
      })
      onConfigured(false)
      setAccount('')
      setPassword('')
      setMessage(result.message)
    } catch {
      setError('提交审核失败，请稍后重试')
      setMessage(null)
    } finally {
      setSubmitting(false)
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
              仅当未获取到评级数据，或评级数据不完整时需要提交配置。账号使用同一数据范围内可登录的游戏小号即可，
              不要求是本盟成员；提交后等待管理员审核，当前评级显示正常时可以不配置。
            </p>
          </section>
          <p className="rating-dialog-security">
            提交后将进入审核。审核通过后会用于补充评级数据，账号不会在网页或小程序公开显示。审核进度和评级结果会在
            <strong>{regionId} · {regionName}</strong> 的成员页面更新。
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
              {submitting ? '提交中…' : '提交审核'}
            </button>
          </footer>
        </form>
      </section>
    </div>
  )
}
