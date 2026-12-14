import { useEffect, useRef, useState } from 'react'
import { useAuth } from '../auth/AuthContext'
import { POINTS_EVENT, type PointsReceipt } from '../localData/pointsFeedback'
import { MembershipDialog } from './MembershipDialog'
import './PointsFeedback.css'

type Notice = { mode: 'rules' | 'toast'; remaining: number } | { mode: 'exhausted'; ads: number } | { mode: 'membership' }

export function PointsFeedback() {
  const { user } = useAuth()
  if (user?.role !== 'user' || !user.personalPointsAvailable) return null
  return <AccountNotice key={user.id} userId={user.id} />
}

function AccountNotice({ userId }: { userId: number }) {
  const [notice, setNotice] = useState<Notice | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const receive = (event: Event) => {
      const receipt = (event as CustomEvent<PointsReceipt>).detail
      if (receipt.kind === 'exhausted') {
        setNotice({ mode: 'exhausted', ads: receipt.ads })
        return
      }
      const key = `wendingtai:points-rules:v1:${userId}`
      let first = false
      try {
        first = !localStorage.getItem(key)
        if (first) localStorage.setItem(key, '1')
      } catch { /* A receipt is still useful with storage disabled. */ }
      setNotice(previous => {
        if (previous?.mode === 'exhausted' || previous?.mode === 'membership') return previous
        return { mode: first || previous?.mode === 'rules' ? 'rules' : 'toast', remaining: receipt.remaining }
      })
    }
    window.addEventListener(POINTS_EVENT, receive)
    return () => window.removeEventListener(POINTS_EVENT, receive)
  }, [userId])

  useEffect(() => {
    if (notice?.mode === 'toast') {
      const timeout = window.setTimeout(() => setNotice(null), notice.remaining <= 1 ? 3000 : 2000)
      return () => window.clearTimeout(timeout)
    }
    if (dialog.current && !dialog.current.open) dialog.current.showModal()
  }, [notice])

  const close = () => setNotice(null)
  if (!notice) return null
  if (notice.mode === 'membership') return <MembershipDialog active={false} onClose={close} />
  const balance = 'remaining' in notice && (notice.remaining === 1 ? '仅剩 1 分' : `今日剩余 ${notice.remaining} 分`)
  if (notice.mode === 'toast') return <div className="points-receipt" role="status">积分 −1 · {balance}</div>
  return (
    <dialog ref={dialog} className="points-dialog" aria-labelledby="points-title" onCancel={close}>
      <h2 id="points-title">{notice.mode === 'rules' ? `本次扣 1 分，${balance}` : '今日积分已用完'}</h2>
      {notice.mode === 'exhausted' ? <>
        <p>北京时间明天 0 点恢复。扣分后 5 分钟内可免费重看同一内容。</p>
        {notice.ads > 0 && <p>在小程序「我的」完整观看一次视频可得 5 分，今日还可领取 {notice.ads} 次。</p>}
      </> : <>
        <p>完整排行榜、九幽、搜索、属性对比、妖盟详情和趋势每项 1 分，本盟也一样。跨服列表免费。</p>
        <p>与小程序共用积分。同一内容 5 分钟内重复查看不再扣分，失败或无结果不扣分。</p>
      </>}
      <footer>
        <button className="btn btn-primary" type="button" onClick={close}>知道了</button>
        {notice.mode === 'exhausted' && <button className="btn" type="button" onClick={() => setNotice({ mode: 'membership' })}>了解会员权益</button>}
      </footer>
    </dialog>
  )
}
