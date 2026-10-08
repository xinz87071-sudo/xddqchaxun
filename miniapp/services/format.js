function numericText(value) {
  if (value == null || value === '') return ''
  return String(value).replace(/,/g, '')
}

function formatPower(value) {
  if (value == null || value === '') return '—'
  const original = String(value)
  const source = numericText(value)
  if (!/^-?\d+(\.\d+)?$/.test(source)) return original.replace(/兆/g, '万亿')
  try {
    const number = BigInt(source.split('.')[0])
    const absolute = number < 0n ? -number : number
    const sign = number < 0n ? '-' : ''
    const units = [[10000000000000000n, '京'], [1000000000000n, '万亿'], [100000000n, '亿'], [10000n, '万']]
    for (const [divisor, unit] of units) {
      if (absolute >= divisor) {
        const whole = absolute / divisor
        const fraction = String((absolute % divisor) * 100n / divisor).padStart(2, '0').replace(/0+$/, '')
        return `${sign}${whole}${fraction ? `.${fraction}` : ''}${unit}`
      }
    }
    return `${sign}${absolute}`
  } catch {
    return original.replace(/兆/g, '万亿')
  }
}

function formatTrillionPower(value) {
  if (value == null || value === '') return '—'
  const original = String(value)
  const source = numericText(value)
  if (!/^-?\d+(\.\d+)?$/.test(source)) return original.replace(/兆/g, '万亿')
  try {
    const number = BigInt(source.split('.')[0])
    const absolute = number < 0n ? -number : number
    const sign = number < 0n ? '-' : ''
    const divisor = 1000000000000n
    const scaled = absolute * 100n / divisor
    const whole = scaled / 100n
    const fraction = String(scaled % 100n).padStart(2, '0')
    return `${sign}${whole}.${fraction}万亿`
  } catch {
    return original.replace(/兆/g, '万亿')
  }
}

function formatNumber(value) {
  if (value == null || value === '') return '—'
  const number = Number(numericText(value))
  return Number.isFinite(number) ? number.toLocaleString('zh-CN') : String(value)
}

function formatFixedNumber(value, fractionDigits) {
  const sign = value < 0 ? '-' : ''
  const absolute = Math.abs(value).toFixed(fractionDigits)
  const parts = absolute.split('.')
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}${parts.join('.')}`
}

function formatAttrPercent(value) {
  if (value == null || value === '') return '—'
  const raw = Number(numericText(value))
  if (!Number.isFinite(raw)) return String(value)
  const percent = raw / 10
  return `${formatFixedNumber(percent, 2)}%`
}

function formatRawAttributeValue(value) {
  if (value == null || value === '') return '—'
  return String(value)
}

module.exports = { formatAttrPercent, formatRawAttributeValue, formatNumber, formatPower, formatTrillionPower }
