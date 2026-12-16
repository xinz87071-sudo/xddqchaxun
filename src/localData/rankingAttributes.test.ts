import { describe, expect, it } from 'vitest'
import {
  DEFAULT_RANKING_GROWTH_DAYS,
  EXTRA_RANKING_ATTRIBUTE_MODES,
  PAIRED_RANKING_ATTRIBUTE_MODES,
  RANKING_ATTRIBUTE_MODES,
  RANKING_GROWTH_DAY_OPTIONS,
  SCALAR_RANKING_ATTRIBUTE_MODES,
  extraRankingAttributeMode,
  isExtraRankingAttributeMode,
  parsePairedRankingAttributeMode,
  parseRankingAttributeMode,
  parseRankingGrowthDays,
  rankingAttributeLabels,
} from './rankingAttributes'
import { EXTRA_ATTRIBUTES } from './attributeCatalog'

describe('ranking attribute modes', () => {
  it('defines five paired modes, two member-only scalar modes and 48 extra modes', () => {
    expect(PAIRED_RANKING_ATTRIBUTE_MODES.map(({ key }) => key)).toEqual([
      'damage', 'heal', 'spirit', 'parry', 'armor',
    ])
    expect(SCALAR_RANKING_ATTRIBUTE_MODES.map(({ key }) => key)).toEqual(['universe', 'spinal'])
    expect(EXTRA_RANKING_ATTRIBUTE_MODES).toHaveLength(48)
    expect(RANKING_ATTRIBUTE_MODES.map(({ key }) => key)).toEqual([
      'damage', 'heal', 'spirit', 'parry', 'armor', 'universe', 'spinal',
      ...EXTRA_ATTRIBUTES.map((attr) => attr.key),
    ])
  })

  it('maps extra attribute modes to their labels, units and formats', () => {
    expect(rankingAttributeLabels('dodge')).toMatchObject({
      key: 'dodge', kind: 'extra', label: '闪避', unit: '%', format: 'percent', group: 'battle', sourceLabel: '闪避',
    })
    expect(rankingAttributeLabels('attack')).toMatchObject({
      key: 'attack', kind: 'extra', label: '攻击', unit: '', format: 'bigint', group: 'basic',
    })
    expect(rankingAttributeLabels('beast_suppress')).toMatchObject({
      key: 'beast_suppress', kind: 'extra', label: '灵兽压制', unit: '', format: 'integer',
    })
    expect(extraRankingAttributeMode('dodge')?.sourceLabel).toBe('闪避')
    expect(isExtraRankingAttributeMode('dodge')).toBe(true)
    expect(isExtraRankingAttributeMode('damage')).toBe(false)
  })

  it('keeps the combat labels, sums, and raw-value units exact', () => {
    expect(rankingAttributeLabels('parry')).toMatchObject({
      key: 'parry', kind: 'paired', label: '格挡/抗格挡',
      first: '格挡', second: '抗格挡', sum: '格挡抗格挡合计', unit: '',
    })
    expect(rankingAttributeLabels('armor')).toMatchObject({
      key: 'armor', kind: 'paired', label: '破甲/抗破甲',
      first: '破甲', second: '抗破甲', sum: '破甲抗破甲合计', unit: '',
    })
  })

  it('parses every new mode and keeps scalar modes out of paired selectors', () => {
    expect(parseRankingAttributeMode('parry')).toBe('parry')
    expect(parseRankingAttributeMode('armor')).toBe('armor')
    expect(parseRankingAttributeMode('universe')).toBe('universe')
    expect(parseRankingAttributeMode('spinal')).toBe('spinal')
    expect(parseRankingAttributeMode('unknown')).toBe('damage')
    expect(parsePairedRankingAttributeMode('parry')).toBe('parry')
    expect(parsePairedRankingAttributeMode('armor')).toBe('armor')
    expect(parsePairedRankingAttributeMode('universe')).toBe('damage')
    expect(parsePairedRankingAttributeMode('spinal')).toBe('damage')
    expect(parseRankingAttributeMode('dodge')).toBe('dodge')
    expect(parsePairedRankingAttributeMode('dodge')).toBe('damage')
  })

  it('accepts only the selectable growth windows and defaults to 30 days', () => {
    expect([...RANKING_GROWTH_DAY_OPTIONS]).toEqual([1, 7, 14, 30, 60])
    expect(DEFAULT_RANKING_GROWTH_DAYS).toBe(30)
    expect(parseRankingGrowthDays('1')).toBe(1)
    expect(parseRankingGrowthDays('7')).toBe(7)
    expect(parseRankingGrowthDays('60')).toBe(60)
    expect(parseRankingGrowthDays(14)).toBe(14)
    expect(parseRankingGrowthDays(null)).toBe(30)
    expect(parseRankingGrowthDays(undefined)).toBe(30)
    expect(parseRankingGrowthDays('')).toBe(30)
    expect(parseRankingGrowthDays('0')).toBe(30)
    expect(parseRankingGrowthDays('15')).toBe(30)
    expect(parseRankingGrowthDays('abc')).toBe(30)
  })
})
