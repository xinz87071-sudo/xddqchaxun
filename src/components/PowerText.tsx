import { formatPower } from '../utils/format'

export function PowerText({
  value,
  className = '',
  title,
}: {
  value: string | number | null | undefined
  className?: string
  title?: string
}) {
  return (
    <span className={className} title={title ?? String(value ?? '')}>
      {formatPower(value)}
    </span>
  )
}
