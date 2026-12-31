import type { ReactNode } from 'react'
import { formatPower } from '../utils/format'

export type MemberView = 'table' | 'list'

interface Props {
  index: number
  name: string
  badge?: ReactNode
  power: string
  powerLabel?: string
  onSelect?: () => void
  children: ReactNode
}

export function MemberListRow({ index, name, badge, power, powerLabel = '战力', onSelect, children }: Props) {
  const formatted = formatPower(power)
  const unit = formatted.match(/万亿$|[万亿京]$/)?.[0] ?? ''
  const content = <>
    <span className="guild-list-rank">{index + 1}</span>
    <span className="guild-list-identity">
      <span className="guild-list-name" title={name}>{name}</span>
      {badge}
    </span>
    <span className="guild-list-power" title={`${powerLabel} ${power}`}>
      <span className="sr-only">{powerLabel}</span>
      {unit ? <>{formatted.slice(0, -unit.length)}<small>{unit}</small></> : formatted}
    </span>
    <span className="guild-list-meta">{children}</span>
  </>
  return (
    <li>
      {onSelect
        ? <button type="button" className="guild-list-row" aria-haspopup="dialog" onClick={onSelect}>{content}</button>
        : <div className="guild-list-row">{content}</div>}
    </li>
  )
}
