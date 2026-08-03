import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { HERO_POSTER, HERO_VIDEO_SRC } from '../brand'

/**
 * 仙侠 Hero 背景：
 * 1. 可选循环视频（失败则隐藏）
 * 2. CSS 云雾 / 灵光粒子（始终可用）
 */
export function HeroBackdrop() {
  const videoRef = useRef<HTMLVideoElement>(null)
  const [videoOk, setVideoOk] = useState(true)
  const [videoReady, setVideoReady] = useState(false)
  const [reducedMotion, setReducedMotion] = useState(false)

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    setReducedMotion(mq.matches)
    const onChange = () => setReducedMotion(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    if (reducedMotion || !videoOk) {
      setVideoReady(false)
      return
    }

    const compactScreen = window.matchMedia('(max-width: 768px)').matches
    const connection = (navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string }
    }).connection
    const constrainedNetwork = connection?.saveData
      || connection?.effectiveType === 'slow-2g'
      || connection?.effectiveType === '2g'

    if (compactScreen || constrainedNetwork) return

    const idleWindow = window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    let timerId: number | undefined
    let idleId: number | undefined
    if (idleWindow.requestIdleCallback) {
      idleId = idleWindow.requestIdleCallback(() => setVideoReady(true), { timeout: 2_000 })
    } else {
      timerId = window.setTimeout(() => setVideoReady(true), 1_200)
    }

    return () => {
      if (idleId != null) idleWindow.cancelIdleCallback?.(idleId)
      if (timerId != null) window.clearTimeout(timerId)
    }
  }, [reducedMotion, videoOk])

  useEffect(() => {
    const v = videoRef.current
    if (!v || reducedMotion || !videoReady) return
    v.play().catch(() => setVideoOk(false))
  }, [reducedMotion, videoOk, videoReady])

  return (
    <div className="hero-backdrop" aria-hidden>
      {/* 静态/视频层 */}
      <div
        className="hero-poster"
        style={{ backgroundImage: `url(${HERO_POSTER})` }}
      />
      {videoOk && videoReady && !reducedMotion && (
        <video
          ref={videoRef}
          className="hero-video"
          autoPlay
          muted
          loop
          playsInline
          preload="none"
          poster={HERO_POSTER}
          onError={() => setVideoOk(false)}
          onLoadedData={() => setVideoOk(true)}
        >
          <source src={HERO_VIDEO_SRC} type="video/mp4" />
        </video>
      )}

      {/* 暗角 + 金色罩，保证文字可读 */}
      <div className="hero-veil" />

      {/* 流动云雾 */}
      <div className="hero-mist mist-a" />
      <div className="hero-mist mist-b" />
      <div className="hero-mist mist-c" />

      {/* 灵光粒子 */}
      {!reducedMotion && (
        <div className="hero-orbs">
          {Array.from({ length: 18 }).map((_, i) => (
            <span key={i} className={`orb orb-${i % 6}`} style={{ '--i': i } as CSSProperties} />
          ))}
        </div>
      )}

      <div className="hero-grid" />
      <div className="hero-glow" />
    </div>
  )
}
