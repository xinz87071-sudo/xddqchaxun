export const RANKING_ATTRIBUTE_MODES = [
  { key: 'damage', label: '增减', first: '增伤', second: '减伤', sum: '增减合计' },
  { key: 'heal', label: '强弱疗', first: '强疗', second: '弱疗', sum: '强弱疗合计' },
  { key: 'spirit', label: '强弱灵', first: '强灵', second: '弱灵', sum: '强弱灵合计' },
] as const

export type RankingAttributeMode = typeof RANKING_ATTRIBUTE_MODES[number]['key']
export function parseRankingAttributeMode(value: unknown): RankingAttributeMode {
  return RANKING_ATTRIBUTE_MODES.find(mode => mode.key === value)?.key || 'damage'
}
export function rankingAttributeLabels(value: unknown) {
  return RANKING_ATTRIBUTE_MODES.find(mode => mode.key === value) || RANKING_ATTRIBUTE_MODES[0]
}
