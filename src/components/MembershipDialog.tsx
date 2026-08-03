import { Check, Copy, Crown, Gift, Sparkles, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

export const MEMBERSHIP_WECHAT = 'a19308005193'

interface MembershipDialogProps {
  active: boolean
  onClose: () => void
}

export function MembershipDialog({ active, onClose }: MembershipDialogProps) {
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeButtonRef.current?.focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.body.style.overflow = previousOverflow
      previousFocus?.focus()
    }
  }, [onClose])

  async function copyWechat() {
    try {
      await navigator.clipboard.writeText(MEMBERSHIP_WECHAT)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div
      className="membership-dialog-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section
        className="membership-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="membership-dialog-title"
      >
        <header className="membership-dialog__header">
          <span className="membership-dialog__mark" aria-hidden="true"><Crown size={23} /></span>
          <div>
            <span className="membership-dialog__eyebrow">妖盟会员</span>
            <h2 id="membership-dialog-title">解锁全盟完整功能</h2>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="membership-dialog__close"
            onClick={onClose}
            aria-label="关闭会员说明"
          >
            <X size={20} />
          </button>
        </header>

        <div className="membership-dialog__body">
          <p className="membership-dialog__lead">
            妖盟开通会员功能后，全盟已验证成员账号均可解锁全部功能。
          </p>
          <ul className="membership-dialog__benefits" aria-label="会员功能">
            <li><Check size={17} aria-hidden="true" />完整排行榜与联盟筛选</li>
            <li><Check size={17} aria-hidden="true" />跨服分布与全站搜索</li>
            <li><Check size={17} aria-hidden="true" />成员六维、历史变化与数据导出</li>
          </ul>

          <div className={`membership-dialog__status ${active ? 'is-active' : ''}`}>
            <Sparkles size={18} aria-hidden="true" />
            <span>{active ? '当前账号所在妖盟已开通会员' : '当前账号所在妖盟暂未开通会员'}</span>
          </div>

          <p className="membership-dialog__bonus">
            <Gift size={18} aria-hidden="true" />
            <span>首次添加客服，赠送 <strong>7 日会员</strong></span>
          </p>

          <div className="membership-dialog__contact">
            <div>
              <span>开通会员请联系微信</span>
              <strong>{MEMBERSHIP_WECHAT}</strong>
            </div>
            <button type="button" onClick={() => void copyWechat()}>
              {copied ? <Check size={17} aria-hidden="true" /> : <Copy size={17} aria-hidden="true" />}
              {copied ? '已复制' : '复制微信号'}
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
