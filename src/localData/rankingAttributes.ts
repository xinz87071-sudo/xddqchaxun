import {
  EXTRA_ATTRIBUTES,
  type ExtraAttributeFormat,
  type ExtraAttributeGroupId,
} from './attributeCatalog.ts'

export const PAIRED_RANKING_ATTRIBUTE_MODES = [
  { key: 'damage', kind: 'paired', label: '增减', first: '增伤', second: '减伤', sum: '增减合计', unit: '%' },
  { key: 'heal', kind: 'paired', label: '强弱疗', first: '强疗', second: '弱疗', sum: '强弱疗合计', unit: '%' },
  { key: 'spirit', kind: 'paired', label: '强弱灵', first: '强灵', second: '弱灵', sum: '强弱灵合计', unit: '%' },
  { key: 'parry', kind: 'paired', label: '格挡/抗格挡', first: '格挡', second: '抗格挡', sum: '格挡抗格挡合计', unit: '' },
  { key: 'armor', kind: 'paired', label: '破甲/抗破甲', first: '破甲', second: '抗破甲', sum: '破甲抗破甲合计', unit: '' },
] as const

export const SCALAR_RANKING_ATTRIBUTE_MODES = [
  { key: 'universe', kind: 'scalar', label: '小世界', unit: '级' },
  { key: 'spinal', kind: 'scalar', label: '神脊', unit: '阶' },
] as const

export interface ExtraRankingAttributeMode {
  key: (typeof EXTRA_ATTRIBUTES)[number]['key']
  kind: 'extra'
  label: string
  /** '%' keeps percent values x10; raw integer attributes carry no suffix. */
  unit: '%' | ''
  format: ExtraAttributeFormat
  group: ExtraAttributeGroupId
  /** Runtime selectedRaw / stored extra_attributes JSON key. */
  sourceLabel: string
}

export const EXTRA_RANKING_ATTRIBUTE_MODES: readonly ExtraRankingAttributeMode[] = EXTRA_ATTRIBUTES.map((attr) => ({
  key: attr.key,
  kind: 'extra' as const,
  label: attr.label,
  unit: attr.format === 'percent' ? '%' as const : '' as const,
  format: attr.format,
  group: attr.group,
  sourceLabel: attr.sourceLabel,
}))

export const RANKING_GROWTH_DAY_OPTIONS = [1, 7, 14, 30, 60] as const
export const DEFAULT_RANKING_GROWTH_DAYS = 30

export function parseRankingGrowthDays(value: unknown): number {
  const parsed = Number(value)
  return (RANKING_GROWTH_DAY_OPTIONS as readonly number[]).includes(parsed)
    ? parsed
    : DEFAULT_RANKING_GROWTH_DAYS
}

export const RANKING_ATTRIBUTE_MODES = [
  ...PAIRED_RANKING_ATTRIBUTE_MODES,
  ...SCALAR_RANKING_ATTRIBUTE_MODES,
  ...EXTRA_RANKING_ATTRIBUTE_MODES,
] as const

export type RankingAttributeMode = typeof RANKING_ATTRIBUTE_MODES[number]['key']
export type PairedRankingAttributeMode = typeof PAIRED_RANKING_ATTRIBUTE_MODES[number]['key']
export type ScalarRankingAttributeMode = typeof SCALAR_RANKING_ATTRIBUTE_MODES[number]['key']
export type RankingAttributeLabels = typeof RANKING_ATTRIBUTE_MODES[number]

const PAIRED_KEYS = new Set<string>(PAIRED_RANKING_ATTRIBUTE_MODES.map((mode) => mode.key))
const SCALAR_KEYS = new Set<string>(SCALAR_RANKING_ATTRIBUTE_MODES.map((mode) => mode.key))
const EXTRA_KEYS = new Set<string>(EXTRA_RANKING_ATTRIBUTE_MODES.map((mode) => mode.key))

export function parseRankingAttributeMode(value: unknown): RankingAttributeMode {
  return RANKING_ATTRIBUTE_MODES.find(mode => mode.key === value)?.key || 'damage'
}

export function rankingAttributeLabels(value: unknown): RankingAttributeLabels {
  return RANKING_ATTRIBUTE_MODES.find(mode => mode.key === value) || RANKING_ATTRIBUTE_MODES[0]
}

export function isScalarRankingAttributeMode(
  value: RankingAttributeMode,
): value is ScalarRankingAttributeMode {
  return SCALAR_KEYS.has(value)
}

export function isPairedRankingAttributeMode(
  value: RankingAttributeMode,
): value is PairedRankingAttributeMode {
  return PAIRED_KEYS.has(value)
}

export function isExtraRankingAttributeMode(
  value: RankingAttributeMode,
): value is ExtraRankingAttributeMode['key'] {
  return EXTRA_KEYS.has(value)
}

export function extraRankingAttributeMode(value: unknown): ExtraRankingAttributeMode | undefined {
  return EXTRA_RANKING_ATTRIBUTE_MODES.find((mode) => mode.key === value)
}

export function parsePairedRankingAttributeMode(value: unknown): PairedRankingAttributeMode {
  const mode = parseRankingAttributeMode(value)
  return isPairedRankingAttributeMode(mode) ? mode : 'damage'
}
