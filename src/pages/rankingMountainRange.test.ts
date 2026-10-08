import { describe, expect, it } from 'vitest'
import {
  EMPTY_RANKING_MOUNTAIN_CATALOG,
  hasRankingMountainRangeParams,
  isCanonicalRankingMountainRangeParams,
  normalizeRankingMountainRange,
  parseRankingMountainRange,
  resolveRankingMountainRange,
  setRankingMountainRangeParams,
} from './rankingMountainRange'

describe('ranking mountain range URL helpers', () => {
  it('parses positive integer endpoints, including a single-point range', () => {
    expect(parseRankingMountainRange(new URLSearchParams('sid_min=900&sid_max=900')))
      .toEqual({ minSid: 900, maxSid: 900 })
    expect(parseRankingMountainRange(new URLSearchParams('sid_min=0900&sid_max=1000')))
      .toEqual({ minSid: 900, maxSid: 1000 })
  })

  it('sorts reversed endpoints and marks the URL for canonical replacement', () => {
    const params = new URLSearchParams('sid_min=1055&sid_max=900&board=leader_power')
    const range = parseRankingMountainRange(params)

    expect(range).toEqual({ minSid: 900, maxSid: 1055 })
    expect(isCanonicalRankingMountainRangeParams(params, range)).toBe(false)
    expect(setRankingMountainRangeParams(params, range).toString())
      .toBe('sid_min=900&sid_max=1055&board=leader_power')
  })

  it('normalizes duplicate sid parameters rather than leaving an ambiguous URL', () => {
    const params = new URLSearchParams('sid_min=900&sid_min=901&sid_max=1000')
    const range = parseRankingMountainRange(params)
    expect(range).toEqual({ minSid: 900, maxSid: 1000 })
    expect(isCanonicalRankingMountainRangeParams(params, range)).toBe(false)
    expect(setRankingMountainRangeParams(params, range).getAll('sid_min')).toEqual(['900'])
  })

  it.each([
    'sid_min=0&sid_max=0',
    'sid_min=-1&sid_max=invalid',
    'sid_min=1.2&sid_max=1e3',
    'sid_min=9007199254740992&sid_max=9007199254740993',
    'sid_min=-1&sid_max=0',
  ])('ignores URL ranges without a valid positive endpoint: %s', (query) => {
    const params = new URLSearchParams(query)
    expect(parseRankingMountainRange(params)).toBeNull()
    expect(isCanonicalRankingMountainRangeParams(params, null)).toBe(false)
  })

  it('preserves a valid single endpoint and resolves its other side from the dynamic catalog', () => {
    const minOnly = new URLSearchParams('sid_min=900')
    const maxOnly = new URLSearchParams('sid_max=1000')
    const mixed = new URLSearchParams('sid_min=invalid&sid_max=1000')
    const catalog = { minSid: 800, maxSid: 1055, names: [] }

    expect(parseRankingMountainRange(minOnly)).toEqual({ minSid: 900 })
    expect(parseRankingMountainRange(maxOnly)).toEqual({ maxSid: 1000 })
    expect(parseRankingMountainRange(mixed)).toEqual({ maxSid: 1000 })
    expect(isCanonicalRankingMountainRangeParams(minOnly, parseRankingMountainRange(minOnly))).toBe(true)
    expect(isCanonicalRankingMountainRangeParams(mixed, parseRankingMountainRange(mixed))).toBe(false)
    expect(resolveRankingMountainRange(parseRankingMountainRange(minOnly), catalog))
      .toEqual({ minSid: 900, maxSid: 1055 })
    expect(resolveRankingMountainRange(parseRankingMountainRange(maxOnly), catalog))
      .toEqual({ minSid: 800, maxSid: 1000 })
    expect(setRankingMountainRangeParams(mixed, parseRankingMountainRange(mixed)).toString())
      .toBe('sid_max=1000')
  })

  it('clamps to the dynamic catalog and safely handles a one-mountain catalog', () => {
    const catalog = { minSid: 900, maxSid: 1055, names: [] }
    expect(normalizeRankingMountainRange({ minSid: 1, maxSid: 2000 }, catalog))
      .toEqual({ minSid: 900, maxSid: 1055 })
    expect(normalizeRankingMountainRange({ minSid: 18, maxSid: 12 }, catalog))
      .toEqual({ minSid: 900, maxSid: 900 })
    expect(normalizeRankingMountainRange({ minSid: 900, maxSid: 900 }, catalog))
      .toEqual({ minSid: 900, maxSid: 900 })
    expect(EMPTY_RANKING_MOUNTAIN_CATALOG).toEqual({ minSid: 1, maxSid: 1, names: [] })
  })

  it('reset removes only sid range parameters and preserves other query state', () => {
    const params = new URLSearchParams('board=leader_bonus&attribute=parry&sid_min=900&sid_max=1000&sort=buff')
    const reset = setRankingMountainRangeParams(params, null)

    expect(hasRankingMountainRangeParams(reset)).toBe(false)
    expect(reset.toString()).toBe('board=leader_bonus&attribute=parry&sort=buff')
    expect(params.get('sid_min')).toBe('900')
  })
})
