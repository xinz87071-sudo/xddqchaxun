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

export const RANKING_ATTRIBUTE_MODES = [
  ...PAIRED_RANKING_ATTRIBUTE_MODES,
  ...SCALAR_RANKING_ATTRIBUTE_MODES,
] as const

export type RankingAttributeMode = typeof RANKING_ATTRIBUTE_MODES[number]['key']
export type PairedRankingAttributeMode = typeof PAIRED_RANKING_ATTRIBUTE_MODES[number]['key']
export type ScalarRankingAttributeMode = typeof SCALAR_RANKING_ATTRIBUTE_MODES[number]['key']

export function parseRankingAttributeMode(value: unknown): RankingAttributeMode {
  return RANKING_ATTRIBUTE_MODES.find(mode => mode.key === value)?.key || 'damage'
}

export function rankingAttributeLabels(value: unknown) {
  return RANKING_ATTRIBUTE_MODES.find(mode => mode.key === value) || RANKING_ATTRIBUTE_MODES[0]
}

export function isScalarRankingAttributeMode(
  value: RankingAttributeMode,
): value is ScalarRankingAttributeMode {
  return value === 'universe' || value === 'spinal'
}

export function parsePairedRankingAttributeMode(value: unknown): PairedRankingAttributeMode {
  const mode = parseRankingAttributeMode(value)
  return isScalarRankingAttributeMode(mode) ? 'damage' : mode
}
