import { SITE_NAME } from '../brand'

/** 问鼎台品牌头像。 */
export function LogoMark({
  size = 32,
  className = '',
  animated = false,
}: {
  size?: number
  className?: string
  animated?: boolean
}) {
  return (
    <img
      className={`logo-mark ${animated ? 'logo-mark-anim' : ''} ${className}`.trim()}
      src="/images/wendingtai-avatar-128.webp"
      srcSet="/images/wendingtai-avatar-128.webp 1x, /images/wendingtai-avatar-256.webp 2x"
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable="false"
      decoding="async"
    />
  )
}

export function BrandLockup({ compact = false, showName = true }: { compact?: boolean; showName?: boolean }) {
  return (
    <span className={`brand-lockup ${compact ? 'compact' : ''}`}>
      <LogoMark size={compact ? 28 : 34} animated />
      {showName && (
        <span className="brand-text">
          <span className="brand-name">{SITE_NAME}</span>
          {!compact && <span className="brand-tag">XIANXIA</span>}
        </span>
      )}
    </span>
  )
}
