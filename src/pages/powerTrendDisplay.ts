import { formatPower } from '../utils/format'
import type { PowerTrendDisplayMode } from './guildTrendSort'

function signedPower(value: string) {
  try {
    return BigInt(value) > 0n ? `+${formatPower(value)}` : formatPower(value)
  } catch {
    return formatPower(value)
  }
}

export function formatPowerTrendPercent(value: number | null | undefined) {
  if (value == null) return null
  return `${value > 0 ? '+' : ''}${value.toLocaleString('zh-CN', { maximumFractionDigits: 1 })}%`
}

export function formatPowerTrendDelta(
  powerDelta: string | null | undefined,
  powerDeltaPercent: number | null | undefined,
  mode: PowerTrendDisplayMode,
) {
  if (powerDelta == null) return { primary: '—', secondary: null }

  const power = signedPower(powerDelta)
  const percent = formatPowerTrendPercent(powerDeltaPercent)
  if (percent == null) return { primary: power, secondary: null }

  return mode === 'percent'
    ? { primary: percent, secondary: `(${power})` }
    : { primary: power, secondary: `(${percent})` }
}
