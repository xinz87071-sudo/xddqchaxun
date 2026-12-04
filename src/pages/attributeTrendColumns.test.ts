import { describe, expect, it } from 'vitest'
import type { OwnGuildTrendBonusRow } from '../localData/types'
import { compareAttributeTrendValues, formatAttributeTrendValue, readAttributeTrendValue } from './attributeTrendColumns'
import { sortBonusTrendRows } from './guildTrendSort'

const sample = (delta: string | null) => ({ current: null, delta })
const row = (overrides: Partial<OwnGuildTrendBonusRow>): OwnGuildTrendBonusRow => ({
  name: '测试成员',
  currentDamageBuff: null, currentDamageReduction: null,
  currentStrongSpirit: null, currentWeakSpirit: null, currentStrongHeal: null, currentWeakHeal: null,
  damageBuffDelta: null, damageReductionDelta: null, bonusDelta: null,
  ...overrides,
})

describe('attribute trend percent display', () => {
  it.each([
    ['18847.300000190734863281250', '1,884.73%'],
    ['20563.89999961853027343750', '2,056.39%'],
    ['14386.10000228881835937500', '1,438.61%'],
    ['9999.95', '1,000%'],
    ['-10.05', '-1.01%'],
    ['-0.001', '0%'],
    ['900719925474099312349.95', '90,071,992,547,409,931,235%'],
  ])('formats %s without floating-point display tails', (raw, expected) => {
    expect(formatAttributeTrendValue(raw, true, false)).toBe(expected)
  })

  it('keeps full precision for non-percent attributes and comparisons', () => {
    const precise = '900719925474099312345.125'
    expect(formatAttributeTrendValue(precise, false, true)).toBe(`+${precise}`)
    expect(compareAttributeTrendValues(precise, '900719925474099312345.124')).toBeGreaterThan(0)
    expect(formatAttributeTrendValue('0.001', true, true)).toBe('0')
  })
})

describe('combined damage improvement', () => {
  it('shows the reported member’s combined value even when the old fields are null', () => {
    const member = row({ attributes: {
      damage_buff: sample('1084.00000000000000000000'),
      damage_reduction: sample('890.000000000000000000000'),
    } })
    expect(formatAttributeTrendValue(readAttributeTrendValue(member, 'bonusDelta'), true, true)).toBe('+197.4%')
  })

  it('counts zero and clamped declines, but does not treat missing samples as zero', () => {
    const attributes = { damage_buff: sample('10.25'), damage_reduction: sample('-3') }
    expect(readAttributeTrendValue(row({ attributes, bonusDelta: 7 }), 'bonusDelta')).toBe('10.25')
    expect(readAttributeTrendValue(row({ attributes: { ...attributes, damage_reduction: sample(null) }, damageReductionDelta: 0, bonusDelta: 7 }), 'bonusDelta')).toBeNull()
    expect(readAttributeTrendValue(row({ attributes: { damage_buff: sample('10.25') }, damageReductionDelta: 0 }), 'bonusDelta')).toBe('10.25')
    expect(readAttributeTrendValue(row({ bonusDelta: 7 }), 'bonusDelta')).toBe('7')
  })

  it('sorts by exact combined values even when displayed percentages round to the same value', () => {
    const first = row({ name: '甲', attributes: { damage_buff: sample('1084.001'), damage_reduction: sample('890') } })
    const second = row({ name: '乙', attributes: { damage_buff: sample('1084.002'), damage_reduction: sample('890') } })
    const missing = row({ name: '丙' })
    expect(readAttributeTrendValue(second, 'bonusDelta')).toBe('1974.002')
    expect(sortBonusTrendRows([first, missing, second], { key: 'bonusDelta', direction: 'desc' })).toEqual([second, first, missing])
  })
})
