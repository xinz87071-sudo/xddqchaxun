/** Exact non-negative decimal arithmetic for combat attribute rankings. */
export interface ExactDecimal {
  coefficient: bigint
  scale: number
}

export interface DecimalAverageState {
  coefficient: bigint
  scale: number
  count: number
}

export interface DecimalSortParts {
  integerLength: number
  integer: string
  fraction: string
}

function pow10(scale: number) {
  return 10n ** BigInt(scale)
}

function normalizeParts(value: ExactDecimal): ExactDecimal {
  if (value.coefficient === 0n) return { coefficient: 0n, scale: 0 }
  let coefficient = value.coefficient
  let scale = value.scale
  while (scale > 0 && coefficient % 10n === 0n) {
    coefficient /= 10n
    scale -= 1
  }
  return { coefficient, scale }
}

export function parseExactDecimal(value: unknown): ExactDecimal | null {
  const source = String(value ?? '').trim()
  let raw = source
  if (source.includes(',')) {
    if (!/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(source)) return null
    raw = source.replace(/,/g, '')
  }
  if (!/^\d+(?:\.\d+)?$/.test(raw)) return null
  const [integerRaw, fractionRaw = ''] = raw.split('.')
  const integer = integerRaw.replace(/^0+(?=\d)/, '')
  const fraction = fractionRaw.replace(/0+$/, '')
  const digits = `${integer}${fraction}`
  return normalizeParts({ coefficient: BigInt(digits || '0'), scale: fraction.length })
}

export function formatExactDecimal(value: ExactDecimal) {
  const decimal = normalizeParts(value)
  if (decimal.coefficient === 0n) return '0'
  if (decimal.scale === 0) return decimal.coefficient.toString()
  const digits = decimal.coefficient.toString().padStart(decimal.scale + 1, '0')
  const split = digits.length - decimal.scale
  return `${digits.slice(0, split)}.${digits.slice(split)}`
}

export function canonicalExactDecimal(value: unknown) {
  const decimal = parseExactDecimal(value)
  return decimal ? formatExactDecimal(decimal) : null
}

export function addExactDecimals(left: unknown, right: unknown) {
  const first = parseExactDecimal(left)
  const second = parseExactDecimal(right)
  if (!first || !second) return null
  const scale = Math.max(first.scale, second.scale)
  const coefficient = first.coefficient * pow10(scale - first.scale)
    + second.coefficient * pow10(scale - second.scale)
  return formatExactDecimal({ coefficient, scale })
}

export function exactDecimalSortParts(value: unknown): DecimalSortParts | null {
  const normalized = canonicalExactDecimal(value)
  if (normalized == null) return null
  const [integer, fraction = ''] = normalized.split('.')
  return { integerLength: integer.length, integer, fraction }
}

export function addToDecimalAverage(
  state: DecimalAverageState,
  value: unknown,
): DecimalAverageState {
  const decimal = parseExactDecimal(value)
  if (!decimal) return state
  const scale = Math.max(state.scale, decimal.scale)
  return {
    coefficient: state.coefficient * pow10(scale - state.scale)
      + decimal.coefficient * pow10(scale - decimal.scale),
    scale,
    count: state.count + 1,
  }
}

function gcd(left: bigint, right: bigint): bigint {
  let a = left
  let b = right
  while (b !== 0n) [a, b] = [b, a % b]
  return a
}

function terminatingAverage(coefficient: bigint, scale: number, count: number): ExactDecimal | null {
  let numerator = coefficient
  let denominator = BigInt(count) * pow10(scale)
  const common = gcd(numerator, denominator)
  numerator /= common
  denominator /= common

  let twos = 0
  let fives = 0
  while (denominator % 2n === 0n) {
    denominator /= 2n
    twos += 1
  }
  while (denominator % 5n === 0n) {
    denominator /= 5n
    fives += 1
  }
  if (denominator !== 1n) return null

  const resultScale = Math.max(twos, fives)
  numerator *= 2n ** BigInt(resultScale - twos)
  numerator *= 5n ** BigInt(resultScale - fives)
  return normalizeParts({ coefficient: numerator, scale: resultScale })
}

export function finishDecimalAverage(state: DecimalAverageState): string | null {
  if (state.count === 0) return null
  const exact = terminatingAverage(state.coefficient, state.scale, state.count)
  if (exact) return formatExactDecimal(exact)

  // Repeating decimal averages are rounded to two places, half up.
  const denominator = BigInt(state.count) * pow10(state.scale)
  const scaled = state.coefficient * 100n
  let rounded = scaled / denominator
  if ((scaled % denominator) * 2n >= denominator) rounded += 1n
  return formatExactDecimal({ coefficient: rounded, scale: 2 })
}

export function averageExactDecimal(total: unknown, count: number): string | null {
  const decimal = parseExactDecimal(total)
  if (!decimal || !Number.isInteger(count) || count < 1) return null
  return finishDecimalAverage({ ...decimal, count })
}

/** Compare total/count means without rounding either side. */
export function compareExactDecimalMeans(
  leftTotal: unknown,
  leftCount: number,
  rightTotal: unknown,
  rightCount: number,
): number {
  const left = parseExactDecimal(leftTotal)
  const right = parseExactDecimal(rightTotal)
  if (!left || !right || !Number.isInteger(leftCount) || !Number.isInteger(rightCount)
    || leftCount < 1 || rightCount < 1) {
    throw new Error('Exact decimal means require valid totals and positive integer counts')
  }
  const scale = Math.max(left.scale, right.scale)
  const leftScaled = left.coefficient * pow10(scale - left.scale) * BigInt(rightCount)
  const rightScaled = right.coefficient * pow10(scale - right.scale) * BigInt(leftCount)
  if (leftScaled < rightScaled) return -1
  if (leftScaled > rightScaled) return 1
  return 0
}

export interface SignedDecimal {
  coefficient: bigint
  scale: number
}

function normalizeSignedDecimal(value: SignedDecimal): SignedDecimal {
  if (value.coefficient === 0n) return { coefficient: 0n, scale: 0 }
  let coefficient = value.coefficient
  let scale = value.scale
  while (scale > 0 && coefficient % 10n === 0n) {
    coefficient /= 10n
    scale -= 1
  }
  return { coefficient, scale }
}

export function parseSignedDecimal(value: unknown): SignedDecimal | null {
  const source = String(value ?? '').trim()
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(source)) return null
  const negative = source.startsWith('-')
  const body = source.replace(/^[+-]/, '')
  const [integerRaw, fractionRaw = ''] = body.split('.')
  const integer = integerRaw.replace(/^0+(?=\d)/, '')
  const fraction = fractionRaw.replace(/0+$/, '')
  const digits = `${integer}${fraction}` || '0'
  let coefficient = BigInt(digits)
  if (negative && coefficient !== 0n) coefficient = -coefficient
  return normalizeSignedDecimal({ coefficient, scale: fraction.length })
}

export function formatSignedDecimal(value: SignedDecimal): string {
  const normalized = normalizeSignedDecimal(value)
  if (normalized.coefficient === 0n) return '0'
  const negative = normalized.coefficient < 0n
  const absolute = negative ? -normalized.coefficient : normalized.coefficient
  if (normalized.scale === 0) return `${negative ? '-' : ''}${absolute}`
  const digits = absolute.toString().padStart(normalized.scale + 1, '0')
  const split = digits.length - normalized.scale
  return `${negative ? '-' : ''}${digits.slice(0, split)}.${digits.slice(split)}`
}

export function addSignedDecimals(left: SignedDecimal, right: SignedDecimal): SignedDecimal {
  const scale = Math.max(left.scale, right.scale)
  const coefficient = left.coefficient * pow10(scale - left.scale)
    + right.coefficient * pow10(scale - right.scale)
  return normalizeSignedDecimal({ coefficient, scale })
}

export function subtractSignedDecimals(left: SignedDecimal, right: SignedDecimal): SignedDecimal {
  return addSignedDecimals(left, { coefficient: -right.coefficient, scale: right.scale })
}

/** latest - baseline; null when either side is not a decimal. */
export function exactDecimalDifference(latest: unknown, baseline: unknown): SignedDecimal | null {
  const left = parseSignedDecimal(latest)
  const right = parseSignedDecimal(baseline)
  if (!left || !right) return null
  return subtractSignedDecimals(left, right)
}

/** Average of signed deltas: terminates exactly or rounds magnitude to two decimals (half up). */
export function formatSignedDecimalAverage(total: SignedDecimal, count: number): string | null {
  if (!Number.isInteger(count) || count < 1) return null
  const normalized = normalizeSignedDecimal(total)
  const negative = normalized.coefficient < 0n
  const absolute = negative ? -normalized.coefficient : normalized.coefficient
  if (absolute === 0n) return '0'
  const exact = terminatingAverage(absolute, normalized.scale, count)
  if (exact) {
    const text = formatExactDecimal(exact)
    return negative && exact.coefficient !== 0n ? `-${text}` : text
  }
  const denominator = BigInt(count) * pow10(normalized.scale)
  const scaled = absolute * 100n
  let rounded = scaled / denominator
  if ((scaled % denominator) * 2n >= denominator) rounded += 1n
  if (rounded === 0n) return '0'
  const text = formatExactDecimal({ coefficient: rounded, scale: 2 })
  return negative ? `-${text}` : text
}

export function compareSignedDecimalMeans(
  leftTotal: SignedDecimal,
  leftCount: number,
  rightTotal: SignedDecimal,
  rightCount: number,
): number {
  if (!Number.isInteger(leftCount) || leftCount < 1
    || !Number.isInteger(rightCount) || rightCount < 1) {
    throw new Error('Exact decimal means require positive integer counts')
  }
  const scale = Math.max(leftTotal.scale, rightTotal.scale)
  const leftScaled = leftTotal.coefficient * pow10(scale - leftTotal.scale) * BigInt(rightCount)
  const rightScaled = rightTotal.coefficient * pow10(scale - rightTotal.scale) * BigInt(leftCount)
  if (leftScaled < rightScaled) return -1
  if (leftScaled > rightScaled) return 1
  return 0
}
