import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  fetchRegistrationDiscoveryJob,
  startRegistrationDiscovery,
} from '../api/endpoints'
import type { RegistrationDiscoveryJob } from '../api/types'

interface RegistrationDiscoveryDialogProps {
  onClose: () => void
  onRestart: () => Promise<void> | void
}

function wait(milliseconds: number) {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds))
}

function requestMessage(reason: unknown, fallback: string) {
  const data = (reason as { response?: { data?: { message?: string; error?: string } } })?.response?.data
  return data?.message || data?.error || (reason instanceof Error ? reason.message : fallback)
}

export function RegistrationDiscoveryDialog({
  onClose,
  onRestart,
}: RegistrationDiscoveryDialogProps) {
  const [unionId, setUnionId] = useState('')
  const [job, setJob] = useState<RegistrationDiscoveryJob | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cancelled = useRef(false)

  useEffect(() => {
    cancelled.current = false
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      cancelled.current = true
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [busy, onClose])

  async function submit(event: FormEvent) {
    event.preventDefault()
    const normalized = unionId.trim().replace(/^#/, '')
    if (!/^\d{8,20}$/.test(normalized)) {
      setError('请输入正确的数字妖盟 ID')
      return
    }
    setBusy(true)
    setError(null)
    setJob({
      id: '',
      unionId: normalized,
      status: 'queued',
      phase: 'queued',
      message: '正在提交补录请求…',
      createdAt: new Date().toISOString(),
      finishedAt: null,
    })
    try {
      const started = await startRegistrationDiscovery(normalized)
      for (let attempt = 0; attempt < 180 && !cancelled.current; attempt += 1) {
        const next = await fetchRegistrationDiscoveryJob(started.jobId)
        if (cancelled.current) return
        setJob(next)
        if (next.status === 'success' || next.status === 'failed') return
        await wait(2000)
      }
      if (!cancelled.current) setError('采集仍在后台运行，请稍后重新打开注册页面查看')
    } catch (reason) {
      setError(requestMessage(reason, '妖盟补录失败'))
    } finally {
      if (!cancelled.current) setBusy(false)
    }
  }

  return (
    <div className="rating-dialog-backdrop" role="presentation" onMouseDown={() => { if (!busy) onClose() }}>
      <section
        className="rating-dialog registration-discovery-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="registration-discovery-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header>
          <h2 id="registration-discovery-title">添加未收录妖盟</h2>
          <button type="button" onClick={onClose} disabled={busy} aria-label="关闭">×</button>
        </header>
        <form onSubmit={submit}>
          <section className="rating-dialog-help">
            <h3>系统将自动完成</h3>
            <p>定位妖盟所属山头，采集妖盟和当前成员数据，并加入注册目录。通常需要 1-3 分钟。</p>
          </section>
          <label>
            <span>妖盟 ID</span>
            <input
              value={unionId}
              onChange={(event) => setUnionId(event.target.value.replace(/[^\d#]/g, ''))}
              inputMode="numeric"
              placeholder="例如 #3114326072"
              disabled={busy || job?.status === 'success'}
              autoFocus
            />
          </label>
          {job && (
            <div className={`registration-discovery-status status-${job.status}`} aria-live="polite">
              <span className="registration-discovery-status__mark" aria-hidden="true">
                {job.status === 'success' ? '✓' : job.status === 'failed' ? '!' : '…'}
              </span>
              <div>
                <strong>{job.status === 'success' ? '添加成功' : job.status === 'failed' ? '添加失败' : '正在自动抓取'}</strong>
                <p>{job.message}</p>
              </div>
            </div>
          )}
          {error && <p className="error" role="alert">{error}</p>}
          <footer>
            {job?.status === 'success' ? (
              <button type="button" className="rating-dialog-submit" onClick={() => void onRestart()}>
                重新开始注册
              </button>
            ) : (
              <button type="submit" className="rating-dialog-submit" disabled={busy}>
                {busy ? '正在自动抓取…' : '提交并自动抓取'}
              </button>
            )}
          </footer>
        </form>
      </section>
    </div>
  )
}
