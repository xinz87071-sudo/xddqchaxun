import type { GuildTrendAttribute, OwnGuildTrendBonusRow } from '../localData/types.ts'
import { EXTRA_ATTRIBUTE_GROUPS, EXTRA_ATTRIBUTES, type ExtraAttributeGroupId } from '../localData/attributeCatalog.ts'

type AttributeMetric = 'current' | 'delta'
const PAIRED_ATTRIBUTE_DELTAS = [
  { key: 'healDelta', label: '强弱疗和提升', percent: true, attributes: ['strong_heal', 'weak_heal'] },
  { key: 'spiritDelta', label: '强弱灵和提升', percent: true, attributes: ['strong_spirit', 'weak_spirit'] },
  { key: 'resistanceDelta', label: '抗破甲＋抗格挡提升', percent: false, attributes: ['reduce_breaking_armor', 'reduce_parry'] },
  { key: 'offenseDelta', label: '破甲＋格挡提升', percent: false, attributes: ['breaking_armor', 'parry'] },
] as const satisfies readonly {
  key: string
  label: string
  percent: boolean
  attributes: readonly [GuildTrendAttribute, GuildTrendAttribute]
}[]

export type AttributeTrendColumnKey =
  | `${GuildTrendAttribute}.${AttributeMetric}`
  | 'bonusDelta'
  | typeof PAIRED_ATTRIBUTE_DELTAS[number]['key']

type LegacyValueKey = Exclude<keyof OwnGuildTrendBonusRow, 'name' | 'attributes'>
interface AttributeTrendColumn {
  key: AttributeTrendColumnKey
  label: string
  percent: boolean
  defaultVisible: boolean
  legacy?: LegacyValueKey
  tone?: string
  extraGroup?: ExtraAttributeGroupId
}

export const ATTRIBUTE_TREND_COLUMNS: readonly AttributeTrendColumn[] = [
  { key: 'damage_buff.current', label: '当前增伤', percent: true, defaultVisible: true, legacy: 'currentDamageBuff' },
  { key: 'damage_reduction.current', label: '当前减伤', percent: true, defaultVisible: true, legacy: 'currentDamageReduction' },
  { key: 'damage_buff.delta', label: '增伤提升', percent: true, defaultVisible: true, legacy: 'damageBuffDelta', tone: 'guild-trend-buff' },
  { key: 'damage_reduction.delta', label: '减伤提升', percent: true, defaultVisible: true, legacy: 'damageReductionDelta', tone: 'guild-trend-reduction' },
  { key: 'bonusDelta', label: '增减和提升', percent: true, defaultVisible: true, legacy: 'bonusDelta' },
  { key: 'strong_spirit.current', label: '强灵', percent: true, defaultVisible: true, legacy: 'currentStrongSpirit' },
  { key: 'weak_spirit.current', label: '弱灵', percent: true, defaultVisible: true, legacy: 'currentWeakSpirit' },
  { key: 'strong_heal.current', label: '强疗', percent: true, defaultVisible: true, legacy: 'currentStrongHeal' },
  { key: 'weak_heal.current', label: '弱疗', percent: true, defaultVisible: true, legacy: 'currentWeakHeal' },
  ...([
    ['strong_spirit', '强灵'], ['weak_spirit', '弱灵'], ['strong_heal', '强疗'], ['weak_heal', '弱疗'],
  ] as const).map(([key, label]) => column(key, 'delta', `${label}提升`, true)),
  ...([
    ['parry', '格挡'], ['reduce_parry', '抗格挡'], ['breaking_armor', '破甲'], ['reduce_breaking_armor', '抗破甲'],
  ] as const).flatMap(([key, label]) => [column(key, 'current', `当前${label}`, false), column(key, 'delta', `${label}提升`, false)]),
  ...PAIRED_ATTRIBUTE_DELTAS.map(({ key, label, percent }) => ({ key, label, percent, defaultVisible: false })),
  ...EXTRA_ATTRIBUTES.flatMap((attribute): AttributeTrendColumn[] => [
    {
      key: `${attribute.key}.current`,
      label: `当前${attribute.label}`,
      percent: attribute.format === 'percent',
      defaultVisible: false,
      extraGroup: attribute.group,
    },
    {
      key: `${attribute.key}.delta`,
      label: `${attribute.label}提升`,
      percent: attribute.format === 'percent',
      defaultVisible: false,
      extraGroup: attribute.group,
    },
  ]),
]

export const ATTRIBUTE_TREND_BASE_COLUMNS = ATTRIBUTE_TREND_COLUMNS.filter((column) => !column.extraGroup)

export const ATTRIBUTE_TREND_EXTRA_GROUPS = EXTRA_ATTRIBUTE_GROUPS.map((group) => ({
  ...group,
  columns: ATTRIBUTE_TREND_COLUMNS.filter((column) => column.extraGroup === group.id),
}))

function column(key: GuildTrendAttribute, metric: AttributeMetric, label: string, percent: boolean): AttributeTrendColumn {
  return { key: `${key}.${metric}`, label, percent, defaultVisible: false }
}

const columnsByKey = new Map(ATTRIBUTE_TREND_COLUMNS.map((item) => [item.key, item]))
const pairedDeltasByKey = new Map<AttributeTrendColumnKey, readonly [GuildTrendAttribute, GuildTrendAttribute]>(
  PAIRED_ATTRIBUTE_DELTAS.map(({ key, attributes }) => [key, attributes]),
)

export function isAttributeTrendColumnKey(value: unknown): value is AttributeTrendColumnKey {
  return typeof value === 'string' && columnsByKey.has(value as AttributeTrendColumnKey)
}

export function isAttributeDelta(key: AttributeTrendColumnKey) {
  return key === 'bonusDelta' || key.endsWith('.delta') || pairedDeltasByKey.has(key)
}

export function readAttributeTrendValue(row: OwnGuildTrendBonusRow, key: AttributeTrendColumnKey): string | null {
  if (key === 'bonusDelta') {
    const buff = readAttributeTrendValue(row, 'damage_buff.delta')
    const reduction = readAttributeTrendValue(row, 'damage_reduction.delta')
    if (buff != null && reduction != null) return sumNonnegativeDecimals(buff, reduction)
    // Older responses may only have a combined value, but an explicit missing
    // sample in the new fields must not be replaced by that legacy number.
    if (row.attributes?.damage_buff || row.attributes?.damage_reduction || row.bonusDelta == null) return null
    return String(Math.max(0, row.bonusDelta))
  }
  const pairedAttributes = pairedDeltasByKey.get(key)
  if (pairedAttributes) {
    const [left, right] = pairedAttributes
    const leftDelta = readAttributeTrendValue(row, `${left}.delta`)
    const rightDelta = readAttributeTrendValue(row, `${right}.delta`)
    return leftDelta == null || rightDelta == null ? null : sumNonnegativeDecimals(leftDelta, rightDelta)
  }
  const legacy = columnsByKey.get(key)?.legacy
  const fallback = legacy ? row[legacy] : null
  const [attribute, metric] = key.split('.') as [GuildTrendAttribute, AttributeMetric]
  const entry = row.attributes?.[attribute]
  const raw = entry ? entry[metric] : fallback == null ? null : String(fallback)
  return raw?.startsWith('-') && isAttributeDelta(key) ? '0' : raw ?? null
}

function decimalParts(raw: string) {
  const [integer, fraction = ''] = raw.replace(/^[+-]/, '').split('.')
  return { negative: raw.startsWith('-'), integer: integer.replace(/^0+/, '') || '0', fraction }
}

function sumNonnegativeDecimals(left: string, right: string): string {
  const a = decimalParts(left)
  const b = decimalParts(right)
  const scale = Math.max(a.fraction.length, b.fraction.length)
  const sum = BigInt(a.integer + a.fraction.padEnd(scale, '0')) + BigInt(b.integer + b.fraction.padEnd(scale, '0'))
  if (scale === 0) return String(sum)
  const digits = String(sum).padStart(scale + 1, '0')
  const fraction = digits.slice(-scale).replace(/0+$/, '')
  return `${digits.slice(0, -scale)}${fraction ? `.${fraction}` : ''}`
}

export function compareAttributeTrendValues(left: string, right: string): number {
  const a = decimalParts(left)
  const b = decimalParts(right)
  if (a.negative !== b.negative) return a.negative ? -1 : 1
  const size = Math.max(a.fraction.length, b.fraction.length)
  const af = a.fraction.padEnd(size, '0')
  const bf = b.fraction.padEnd(size, '0')
  const magnitude = a.integer.length - b.integer.length
    || (a.integer < b.integer ? -1 : a.integer > b.integer ? 1 : 0)
    || (af < bf ? -1 : af > bf ? 1 : 0)
  return a.negative ? -magnitude : magnitude
}

export function formatAttributeTrendValue(raw: string | null, percent: boolean, delta: boolean): string {
  if (raw == null) return '—'
  if (delta && compareAttributeTrendValues(raw, '0') <= 0) return '0'
  if (!percent) return delta ? `+${raw}` : raw
  const { negative, integer, fraction } = decimalParts(raw)
  // Raw values are ten times the displayed percentage. Round decimal digits
  // only here, leaving the values used by sorting and calculations intact.
  const hundredths = BigInt(integer + (fraction[0] || '0')) + ((fraction[1] || '0') >= '5' ? 1n : 0n)
  if (hundredths === 0n) return delta ? '0' : '0%'
  const rounded = String(hundredths).padStart(3, '0')
  const whole = rounded.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const digits = rounded.slice(-2).replace(/0+$/, '')
  const sign = negative ? '-' : delta ? '+' : ''
  return `${sign}${whole}${digits ? `.${digits}` : ''}%`
}
