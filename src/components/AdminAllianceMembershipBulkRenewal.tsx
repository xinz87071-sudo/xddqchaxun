import { useRef, useState, type FormEvent } from 'react'
import { previewAllianceMembershipBulkRenewal, renewAllianceMembershipsInBulk } from '../api/endpoints'
import type { AllianceMembershipBulkRenewalInput, AllianceMembershipBulkRenewalPreview } from '../api/types'

type Scope = AllianceMembershipBulkRenewalInput['scope']
type RequestPhase = 'preview' | 'apply'

function explainError(reason: unknown, fallback: string) {
  const response = (reason as { response?: { status?: number; data?: { message?: string } } })?.response
  return { status: response?.status, message: response?.data?.message || fallback }
}

export function AdminAllianceMembershipBulkRenewal({ disabled, onPendingChange, onApplied }: {
  disabled: boolean
  onPendingChange: (pending: boolean) => void
  onApplied: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [scope, setScope] = useState<Scope>('active')
  const [daysInput, setDaysInput] = useState('')
  const [phase, setPhase] = useState<RequestPhase | null>(null)
  const [preview, setPreview] = useState<AllianceMembershipBulkRenewalPreview | null>(null)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const requestRunning = useRef(false)
  const days = Number(daysInput)
  const validDays = /^[0-9]+$/.test(daysInput) && Number.isInteger(days) && days >= 1 && days <= 3650
  const locked = disabled || phase !== null

  function resetFeedback() {
    setPreview(null)
    setMessage('')
    setError('')
  }

  function setPending(next: RequestPhase | null) {
    requestRunning.current = next !== null
    onPendingChange(next !== null)
    setPhase(next)
  }

  async function requestPreview(event: FormEvent) {
    event.preventDefault()
    if (requestRunning.current || disabled || !validDays) return
    resetFeedback()
    setPending('preview')
    try {
      setPreview(await previewAllianceMembershipBulkRenewal({ scope, days }))
    } catch (reason) {
      setError(explainError(reason, '无法预览批量加时，请重试').message)
    } finally {
      setPending(null)
    }
  }

  async function applyPreview() {
    if (requestRunning.current || disabled || !preview || preview.total <= 0) return
    const { scope, days, total, active, expired, unopened, previewToken } = preview
    const description = scope === 'all'
      ? `全部妖盟，其中有效 ${active} 个、已到期 ${expired} 个、未开通 ${unopened} 个`
      : '当前会员有效的妖盟'
    if (!window.confirm(`确认给${description}，共 ${total} 个妖盟各增加 ${days} 天会员时长？\n此操作会逐盟留下续费记录，不影响个人会员。`)) return
    resetFeedback()
    setPending('apply')
    try {
      const { updated } = await renewAllianceMembershipsInBulk({ scope, days, previewToken })
      setMessage(`已为 ${updated} 个妖盟增加 ${days} 天会员时长。`)
      await onApplied()
    } catch (reason) {
      const failure = explainError(reason, '未能确认批量加时的结果。请先核对续费记录，再决定是否重试。')
      setError(failure.status === 409 ? '预览已失效或已使用，请核对续费记录后重新预览。' : failure.message)
    } finally {
      setPending(null)
    }
  }

  return (
    <div className="admin-membership-bulk">
      <button className="btn btn-ghost" type="button" aria-expanded={open} disabled={locked}
        onClick={() => { resetFeedback(); setOpen(!open) }}>批量增加会员时长</button>
      {open && (
        <section className="admin-renew-card admin-membership-bulk__card" aria-label="批量增加会员时长">
          <p className="hint">按所选范围批量调整，与当前搜索条件无关。个人会员时长不变。</p>
          <form className="admin-renew-actions admin-membership-bulk__form" onSubmit={requestPreview}>
            <label>
              <span>加时范围</span>
              <select value={scope} disabled={locked} onChange={(event) => {
                resetFeedback()
                setScope(event.target.value === 'all' ? 'all' : 'active')
              }}>
                <option value="active">当前会员有效的妖盟</option>
                <option value="all">全部妖盟（含已到期、未开通）</option>
              </select>
            </label>
            <label>
              <span>每个妖盟增加天数</span>
              <input type="number" min={1} max={3650} step={1} placeholder="1–3650 天"
                value={daysInput} disabled={locked} onChange={(event) => {
                  resetFeedback()
                  setDaysInput(event.target.value)
                }} />
            </label>
            <button className="btn btn-ghost" type="submit" disabled={locked || !validDays}>
              {phase === 'preview' ? '正在预览…' : '预览影响范围'}
            </button>
          </form>
          <p className="hint">{scope === 'all'
            ? '有效会员从原到期时间加时；已到期或未开通的从操作时间开始计算。'
            : '只延长当前仍有效的妖盟会员，不重新开通已到期或未开通的妖盟。'}</p>
          {preview && (
            <div>
              <p>共 {preview.total} 个妖盟，每个增加 {preview.days} 天：有效 {preview.active} · 已到期 {preview.expired} · 未开通 {preview.unopened}。</p>
              {preview.total > 0 && (
                <button className="btn" type="button" disabled={locked} onClick={() => void applyPreview()}>确认批量加时</button>
              )}
            </div>
          )}
          {phase === 'apply' && !message && <p className="hint" role="status">正在应用批量加时…</p>}
          {error && <p className="error" role="alert">{error}</p>}
          {message && <p className="hint" role="status">{message}</p>}
        </section>
      )}
    </div>
  )
}
