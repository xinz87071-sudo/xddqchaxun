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
  const [reducedMotion, setReducedMotion] = useState(false)

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    setReducedMotion(mq.matches)
    const onChange = () => setReducedMotion(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    const v = videoRef.current
    if (!v || reducedMotion) return
    v.play().catch(() => setVideoOk(false))
  }, [reducedMotion, videoOk])

  return (
    <div className="hero-backdrop" aria-hidden>
      {/* 静态/视频层 */}
      <div
        className="hero-poster"
        style={{ backgroundImage: `url(${HERO_POSTER})` }}
      />
      {videoOk && !reducedMotion && (
        <video
          ref={videoRef}
          className="hero-video"
          autoPlay
          muted
          loop
          playsInline
          preload="metadata"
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

      {/* 远山剪影 */}
      <svg className="hero-peaks" viewBox="0 0 1200 200" preserveAspectRatio="none">
        <path
          d="M0 200 L0 140 L80 110 L160 150 L280 70 L360 120 L480 40 L560 100 L700 55 L820 130 L940 80 L1080 125 L1200 90 L1200 200 Z"
          fill="url(#peakGrad)"
        />
        <defs>
          <linearGradient id="peakGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#1a2238" stopOpacity="0.85" />
            <stop offset="100%" stopColor="#0c0e14" stopOpacity="0.95" />
          </linearGradient>
        </defs>
      </svg>

      <div className="hero-grid" />
      <div className="hero-glow" />
    </div>
  )
}
