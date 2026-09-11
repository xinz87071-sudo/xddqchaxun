import { describe, expect, it } from 'vitest'
import { normalizeRankingAlliances, toggleRankingAlliance } from './rankingAlliances'

describe('ranking alliance selection', () => {
  it('defaults empty selection to all, deduplicates and preserves exact tag keys', () => {
    expect(normalizeRankingAlliances([])).toEqual(['all'])
    expect(normalizeRankingAlliances(['B\u001f#abc', 'A,联盟\u001f#def', 'B\u001f#abc'])).toEqual(['A,联盟\u001f#def', 'B\u001f#abc'])
    expect(normalizeRankingAlliances(['all', 'A'])).toEqual(['all'])
  })
  it('makes all exclusive and supports none mixed with named alliances', () => {
    expect(toggleRankingAlliance(['all'], 'A')).toEqual(['A'])
    expect(toggleRankingAlliance(['A'], 'none')).toEqual(['A', 'none'])
    expect(toggleRankingAlliance(['A', 'none'], 'A')).toEqual(['none'])
    expect(toggleRankingAlliance(['A'], 'A')).toEqual(['all'])
    expect(toggleRankingAlliance(['A', 'none'], 'all')).toEqual(['all'])
  })
})
