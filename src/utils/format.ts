/** 大数战力：字符串 → 可读（万/亿/万亿） */
export function formatPower(value: string | number | null | undefined): string {
  if (value == null || value === '') return '—'
  const original = String(value)
  const s = original.replace(/,/g, '')
  if (!/^-?\d+(\.\d+)?$/.test(s)) return original.replace(/兆/g, '万亿')
  try {
    const n = BigInt(s.split('.')[0])
    const abs = n < 0n ? -n : n
    const sign = n < 0n ? '-' : ''
    const units: [bigint, string][] = [
      [10n ** 16n, '京'],
      [10n ** 12n, '万亿'],
      [10n ** 8n, '亿'],
      [10n ** 4n, '万'],
    ]
    for (const [div, unit] of units) {
      if (abs >= div) {
        const whole = abs / div
        const frac = abs % div
        // 保留 2 位小数
        const fracDigits = Number((frac * 100n) / div)
        const fracStr = fracDigits.toString().padStart(2, '0').replace(/0+$/, '')
        return sign + whole.toString() + (fracStr ? `.${fracStr}` : '') + unit
      }
    }
    return sign + abs.toString()
  } catch {
    return original.replace(/兆/g, '万亿')
  }
}

export function formatNumber(n: number | null | undefined): string {
  if (n == null || Number.isNaN(n)) return '—'
  return n.toLocaleString('zh-CN')
}

/**
 * 属性百分比展示。
 * 接口存的是「百分数 × 10」的整数，如 11265 → 1126.5%
 * （与原站成员面板观感一致）
 */
export function formatAttrPercent(n: number | string | null | undefined): string {
  if (n == null || n === '') return '—'
  const raw = typeof n === 'number' ? n : Number(String(n).replace(/,/g, ''))
  if (!Number.isFinite(raw)) return String(n)
  const pct = raw / 10
  // 一位小数；整数则去掉 .0
  const text = Number.isInteger(pct)
    ? pct.toLocaleString('zh-CN')
    : pct.toLocaleString('zh-CN', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  return `${text}%`
}

/** 格挡/破甲为原始数值属性，不换算百分比或数值精度。 */
export function formatRawAttributeValue(value: string | number | null | undefined): string {
  if (value == null || value === '') return '—'
  return String(value)
}

export function formatDate(iso: string | null | undefined, withTime = false): string {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  if (!withTime) return `${y}-${m}-${day}`
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${y}-${m}-${day} ${hh}:${mm}`
}

/**
 * 成员评级 rate → 文案
 * 4 至尊 · 3 巅峰 · 2 精锐 · 1 逍遥 · 0 云游 · 空值不显示
 * （与盟级 grades.S/A/B/C 人数对应）
 */
export function rateLabel(rate: number | string | null | undefined): string {
  if (rate == null || rate === '') return ''
  const n = Number(rate)
  if (Number.isNaN(n)) return String(rate)
  const map: Record<number, string> = {
    0: '云游',
    1: '逍遥',
    2: '精锐',
    3: '巅峰',
    4: '至尊',
  }
  return map[n] ?? String(n)
}

/** 徽章样式 key：s/a/b/c/d = 至尊红 / 巅峰金 / 精锐紫 / 逍遥蓝 / 云游绿 */
export function rateTone(rate: number | string | null | undefined): 's' | 'a' | 'b' | 'c' | 'd' | null {
  if (rate == null || rate === '') return 'd'
  const n = Number(rate)
  if (n === 4) return 's'
  if (n === 3) return 'a'
  if (n === 2) return 'b'
  if (n === 1) return 'c'
  if (n === 0) return 'd'
  return null
}

export function comparePower(a: string, b: string): number {
  try {
    const ba = BigInt(String(a || '0'))
    const bb = BigInt(String(b || '0'))
    if (ba === bb) return 0
    return ba > bb ? 1 : -1
  } catch {
    return String(a).localeCompare(String(b))
  }
}
