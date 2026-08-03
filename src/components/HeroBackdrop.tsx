import { useEffect, useState, type CSSProperties } from 'react'
import { HERO_POSTER_DESKTOP, HERO_POSTER_MOBILE } from '../brand'

/**
 * 仙侠 Hero 背景：按设备加载对应构图，并叠加云雾与灵光粒子。
 */
export function HeroBackdrop() {
  const [reducedMotion, setReducedMotion] = useState(false)

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    setReducedMotion(mq.matches)
    const onChange = () => setReducedMotion(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  return (
    <div className="hero-backdrop" aria-hidden>
      <picture className="hero-poster">
        <source media="(max-width: 768px)" srcSet={HERO_POSTER_MOBILE} />
        <img src={HERO_POSTER_DESKTOP} alt="" decoding="async" fetchPriority="high" />
      </picture>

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
