import { useId } from 'react'
import { SITE_NAME } from '../brand'

/** 问鼎台 Logo：金锋入云 · 三峰问鼎 */
export function LogoMark({
  size = 32,
  className = '',
  animated = false,
}: {
  size?: number
  className?: string
  animated?: boolean
}) {
  const uid = useId().replace(/:/g, '')
  const peak = `wd-peak-${uid}`
  const beam = `wd-beam-${uid}`

  return (
    <svg
      className={`logo-mark ${animated ? 'logo-mark-anim' : ''} ${className}`.trim()}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
    >
      <defs>
        <linearGradient id={peak} x1="12" y1="8" x2="52" y2="56" gradientUnits="userSpaceOnUse">
          <stop stopColor="#F5D76E" />
          <stop offset="0.4" stopColor="#E8A317" />
          <stop offset="1" stopColor="#8B5A12" />
        </linearGradient>
        <linearGradient id={beam} x1="32" y1="4" x2="32" y2="36" gradientUnits="userSpaceOnUse">
          <stop stopColor="#FFF3C4" />
          <stop offset="1" stopColor="#F0B429" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="14" fill="#121826" />
      <path className="logo-beam" d="M32 6 L37 24 L32 21 L27 24 Z" fill={`url(#${beam})`} />
      <path d="M8 50 L22 28 L32 40 L42 22 L56 50 Z" fill={`url(#${peak})`} />
      <path d="M8 50 H56" stroke="#F0C14B" strokeOpacity="0.4" strokeWidth="1.5" />
      <circle className="logo-star" cx="32" cy="16" r="2.4" fill="#FFF3C4" />
    </svg>
  )
}

export function BrandLockup({ compact = false }: { compact?: boolean }) {
  return (
    <span className={`brand-lockup ${compact ? 'compact' : ''}`}>
      <LogoMark size={compact ? 28 : 34} animated />
      <span className="brand-text">
        <span className="brand-name">{SITE_NAME}</span>
        {!compact && <span className="brand-tag">XIANXIA</span>}
      </span>
    </span>
  )
}
