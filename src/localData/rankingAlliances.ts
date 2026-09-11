export function normalizeRankingAlliances(values: readonly string[]): string[] {
  const keys = [...new Set(values.filter(value => value.length > 0))].sort()
  return !keys.length || keys.includes('all') ? ['all'] : keys
}

export function toggleRankingAlliance(values: readonly string[], key: string): string[] {
  if (key === 'all') return ['all']
  const selected = values.filter(value => value !== 'all')
  return normalizeRankingAlliances(selected.includes(key)
    ? selected.filter(value => value !== key)
    : [...selected, key])
}
