import { describe, expect, it } from 'vitest'
import {
  PAIRED_RANKING_ATTRIBUTE_MODES,
  RANKING_ATTRIBUTE_MODES,
  SCALAR_RANKING_ATTRIBUTE_MODES,
  parsePairedRankingAttributeMode,
  parseRankingAttributeMode,
  rankingAttributeLabels,
} from './rankingAttributes'

describe('ranking attribute modes', () => {
  it('defines five paired modes and two member-only scalar modes', () => {
    expect(PAIRED_RANKING_ATTRIBUTE_MODES.map(({ key }) => key)).toEqual([
      'damage', 'heal', 'spirit', 'parry', 'armor',
    ])
    expect(SCALAR_RANKING_ATTRIBUTE_MODES.map(({ key }) => key)).toEqual(['universe', 'spinal'])
    expect(RANKING_ATTRIBUTE_MODES.map(({ key }) => key)).toEqual([
      'damage', 'heal', 'spirit', 'parry', 'armor', 'universe', 'spinal',
    ])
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
  })
})
