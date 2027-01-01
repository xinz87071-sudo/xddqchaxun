import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, Download, MessageCircle, QrCode, X } from 'lucide-react'
import communityQR from '../assets/community-wechat.png'

// Update this deadline together with the WeChat group image. The date on the card is exclusive.
const expiresAt = Date.parse('2027-01-08T00:00:00+08:00')
const expiresLabel = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric',
}).format(expiresAt)

export function AccountCommunity() {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  return <>
    <button ref={trigger} type="button" className="account-row" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <MessageCircle aria-hidden="true" />微信交流群
      <span className="account-value account-community-hint"><QrCode size={16} aria-hidden="true" />入群二维码</span>
      <ChevronRight aria-hidden="true" />
    </button>
    {open && <CommunityDialog onClose={close} />}
  </>
}

function CommunityDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [expired, setExpired] = useState(() => Date.now() >= expiresAt)
  const [failed, setFailed] = useState(false)
  useLayoutEffect(() => {
    const element = dialog.current!
    const overflow = document.body.style.overflow
    if (element.showModal) element.showModal()
    else element.setAttribute('open', '')
    document.body.style.overflow = 'hidden'
    let timer: number | undefined
    function checkExpiry() {
      window.clearTimeout(timer)
      const remaining = expiresAt - Date.now()
      if (remaining <= 0) setExpired(true)
      else timer = window.setTimeout(checkExpiry, Math.min(remaining, 86_400_000))
    }
    checkExpiry()
    document.addEventListener('visibilitychange', checkExpiry)
    return () => {
      document.removeEventListener('visibilitychange', checkExpiry)
      window.clearTimeout(timer)
      element.close?.()
      document.body.style.overflow = overflow
    }
  }, [])

  return (
    <dialog ref={dialog} className="account-community" aria-labelledby="community-title" aria-modal="true"
      onCancel={onClose} onClick={event => { if (event.target === event.currentTarget) onClose() }}>
      <div className="account-community-body">
        <header>
          <h2 id="community-title">微信交流群</h2>
          <button className="account-close" type="button" aria-label="关闭交流群" onClick={onClose}><X size={20} /></button>
        </header>
        <p className="account-community-name">战力查询网站（云数推演）</p>
        {expired ? <p role="status">群二维码已过期，更新后可在这里扫码入群。</p>
          : failed ? <>
            <p role="alert">二维码加载失败，请检查网络后重试。</p>
            <button type="button" className="btn btn-ghost" onClick={() => setFailed(false)}>重新加载</button>
          </> : <>
            <img className="account-community-qr" src={communityQR} width={254} height={254}
              alt="战力查询网站（云数推演）微信群二维码" onError={() => setFailed(true)} />
            <p>用微信扫一扫，或长按识别二维码</p>
            <p className="account-community-expiry">{expiresLabel}前有效</p>
            <a href={communityQR} download="问鼎台-微信交流群.png" className="account-community-save">
              <Download size={17} aria-hidden="true" />保存二维码
            </a>
          </>}
      </div>
    </dialog>
  )
}
