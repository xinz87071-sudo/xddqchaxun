const DECIMAL_TEXT = /^\d+(?:\.\d+)?$/
const SCALE = 1000000n

function decimalParts(value) {
  if (value == null) return null
  const text = String(value).trim().replace(/,/g, '')
  if (!DECIMAL_TEXT.test(text)) return null
  const [integer, fraction = ''] = text.split('.')
  return { integer: integer.replace(/^0+(?=\d)/, ''), fraction: fraction.replace(/0+$/, '') }
}

function decimalInteger(parts, scale) {
  return BigInt(parts.integer + parts.fraction.padEnd(scale, '0'))
}

function historyDeltaText(base, target, percent) {
  const a = decimalParts(base)
  const b = decimalParts(target)
  if (!a || !b) return '—'
  const scale = Math.max(a.fraction.length, b.fraction.length)
  const difference = decimalInteger(b, scale) - decimalInteger(a, scale)
  const sign = difference < 0n ? '-' : difference > 0n ? '+' : ''
  const places = scale + (percent ? 1 : 0)
  const digits = (difference < 0n ? -difference : difference).toString().padStart(places + 1, '0')
  const fraction = places ? digits.slice(-places).replace(/0+$/, '') : ''
  const whole = places ? digits.slice(0, -places) : digits
  return sign + whole + (fraction ? '.' + fraction : '') + (percent ? ' 个百分点' : '')
}

function compareDecimalValues(left, right) {
  const a = decimalParts(left)
  const b = decimalParts(right)
  if (!a || !b) return !a ? !b ? 0 : -1 : 1
  const scale = Math.max(a.fraction.length, b.fraction.length)
  const x = decimalInteger(a, scale)
  const y = decimalInteger(b, scale)
  return x === y ? 0 : x > y ? 1 : -1
}

function decimalRatio(value, maximum) {
  const current = decimalParts(value)
  const max = decimalParts(maximum)
  if (!current || !max) return null
  const scale = Math.max(current.fraction.length, max.fraction.length)
  const numerator = decimalInteger(current, scale)
  const denominator = decimalInteger(max, scale)
  if (denominator <= 0n || numerator <= 0n) return 0
  if (numerator >= denominator) return 1
  return Number(numerator * SCALE / denominator) / Number(SCALE)
}

function polarPoint(width, height, radius, index, count) {
  const angle = -Math.PI / 2 + index * Math.PI * 2 / count
  return {
    x: width / 2 + Math.cos(angle) * radius,
    y: height / 2 + Math.sin(angle) * radius,
  }
}

function buildRadarModel(rows, players, width = 320, height = 280) {
  const attributes = Array.isArray(rows) ? rows : []
  const lineup = Array.isArray(players) ? players : []
  const mode = attributes.length < 3 || attributes.length > 12 ? 'bars' : 'radar'
  const series = lineup.map((player) => ({
    ...player,
    points: attributes.map((row, index) => {
      const sample = (row.values || []).find((value) => value.key === player.key)
      const raw = sample?.raw ?? null
      const max = (row.values || []).reduce((highest, value) => (
        value.raw != null && (highest == null || compareDecimalValues(value.raw, highest) > 0) ? value.raw : highest
      ), null)
      const ratio = decimalRatio(raw, max)
      if (ratio == null) return null
      const radius = Math.min(width * 0.31, height * 0.31) * ratio
      return { ...polarPoint(width, height, radius, index, attributes.length), ratio, raw, text: sample.text }
    }),
  }))
  const count = attributes.length
  return {
    mode,
    width,
    height,
    rings: mode === 'radar' ? [1, 0.75, 0.5, 0.25].map((scale) => (
      Array.from({ length: count }, (_, index) => polarPoint(width, height, Math.min(width * 0.31, height * 0.31) * scale, index, count))
    )) : [],
    axes: mode === 'radar' ? attributes.map((row, index) => ({
      key: row.key,
      label: row.label,
      start: polarPoint(width, height, 0, index, count),
      end: polarPoint(width, height, Math.min(width * 0.31, height * 0.31), index, count),
      text: polarPoint(width, height, Math.min(width * 0.31, height * 0.31) * 1.26, index, count),
    })) : [],
    series,
  }
}

module.exports = { buildRadarModel, compareDecimalValues, decimalRatio, historyDeltaText }
