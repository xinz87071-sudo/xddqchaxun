import { describe, expect, it } from 'vitest'
import type { OwnGuildTrendBonusRow } from '../localData/types'
import {
  ATTRIBUTE_TREND_BASE_COLUMNS,
  ATTRIBUTE_TREND_COLUMNS,
  ATTRIBUTE_TREND_EXTRA_GROUPS,
  compareAttributeTrendValues,
  formatAttributeTrendValue,
  isAttributeDelta,
  isAttributeTrendColumnKey,
  readAttributeTrendValue,
} from './attributeTrendColumns'
import { EXTRA_ATTRIBUTE_GROUPS, EXTRA_ATTRIBUTES } from '../localData/attributeCatalog'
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

describe('paired attribute improvement', () => {
  it.each([
    ['healDelta', '强弱疗和提升', 'strong_heal', 'weak_heal', '15.25', '10.25', '25.5', '+2.55%', true],
    ['spiritDelta', '强弱灵和提升', 'strong_spirit', 'weak_spirit', '25', '0', '25', '+2.5%', true],
    ['resistanceDelta', '抗破甲＋抗格挡提升', 'reduce_breaking_armor', 'reduce_parry', '0.025', '900719925474099312345.1', '900719925474099312345.125', '+900719925474099312345.125', false],
    ['offenseDelta', '破甲＋格挡提升', 'breaking_armor', 'parry', '900719925474099312345.1', '0.2', '900719925474099312345.3', '+900719925474099312345.3', false],
  ] as const)('formats %s using its two exact deltas and correct unit', (
    key, label, left, right, leftDelta, rightDelta, total, display, percent,
  ) => {
    const column = ATTRIBUTE_TREND_COLUMNS.find((definition) => definition.key === key)
    expect(column).toMatchObject({ label, percent, defaultVisible: false })
    expect(isAttributeDelta(key)).toBe(true)
    const member = row({ attributes: { [left]: sample(leftDelta), [right]: sample(rightDelta) } })
    expect(readAttributeTrendValue(member, key)).toBe(total)
    expect(formatAttributeTrendValue(readAttributeTrendValue(member, key), percent, true)).toBe(display)
    expect(readAttributeTrendValue(row({ attributes: { [left]: sample(leftDelta), [right]: sample(null) } }), key)).toBeNull()
  })

  it('sorts the paired delta with full precision and places missing samples last', () => {
    const first = row({ name: '甲', attributes: { strong_heal: sample('15.2491'), weak_heal: sample('10') } })
    const second = row({ name: '乙', attributes: { strong_heal: sample('15.2492'), weak_heal: sample('10') } })
    const missing = row({ name: '丙' })
    expect(sortBonusTrendRows([first, missing, second], { key: 'healDelta', direction: 'desc' })).toEqual([second, first, missing])
  })
})

describe('extra attribute trend columns', () => {
  it('adds current and delta columns for all 48 newly stored attributes without changing defaults', () => {
    expect(ATTRIBUTE_TREND_BASE_COLUMNS).toHaveLength(25)
    expect(EXTRA_ATTRIBUTES).toHaveLength(48)
    expect(ATTRIBUTE_TREND_COLUMNS).toHaveLength(121)
    expect(ATTRIBUTE_TREND_EXTRA_GROUPS.map((group) => group.id)).toEqual(EXTRA_ATTRIBUTE_GROUPS.map((group) => group.id))
    const basic = ATTRIBUTE_TREND_EXTRA_GROUPS.find((group) => group.id === 'basic')!
    expect(basic.columns.map((column) => column.key)).toEqual(
      ['attack', 'hp', 'defense', 'speed', 'crit_damage_buff', 'crit_damage_debuff'].flatMap((key) => [`${key}.current`, `${key}.delta`]),
    )
    expect(new Set(ATTRIBUTE_TREND_EXTRA_GROUPS.flatMap((group) => group.columns.map((column) => column.key))).size).toBe(96)
    expect(ATTRIBUTE_TREND_EXTRA_GROUPS.reduce((count, group) => count + group.columns.length, 0)).toBe(96)
    expect(ATTRIBUTE_TREND_COLUMNS.filter((column) => column.defaultVisible)).toHaveLength(9)
    expect(ATTRIBUTE_TREND_EXTRA_GROUPS.flatMap((group) => group.columns).every((column) => !column.defaultVisible)).toBe(true)

    expect(ATTRIBUTE_TREND_COLUMNS.find((column) => column.key === 'dodge.current'))
      .toMatchObject({ label: '当前闪避', percent: true, extraGroup: 'battle' })
    expect(ATTRIBUTE_TREND_COLUMNS.find((column) => column.key === 'dodge.delta'))
      .toMatchObject({ label: '闪避提升', percent: true, extraGroup: 'battle' })
    expect(ATTRIBUTE_TREND_COLUMNS.find((column) => column.key === 'attack.current'))
      .toMatchObject({ label: '当前攻击', percent: false, extraGroup: 'basic' })
    expect(ATTRIBUTE_TREND_COLUMNS.find((column) => column.key === 'beast_suppress.delta'))
      .toMatchObject({ label: '灵兽压制提升', percent: false, extraGroup: 'beast' })
    expect(isAttributeTrendColumnKey('dodge.delta')).toBe(true)
    expect(isAttributeTrendColumnKey('not_a_column.current')).toBe(false)
    expect(isAttributeDelta('dodge.delta')).toBe(true)
    expect(isAttributeDelta('dodge.current')).toBe(false)
  })

  it('reads, formats, clamps and sorts extra attribute values exactly', () => {
    const member = row({ attributes: {
      dodge: sample('200'),
      attack: { current: '58416263291927.25', delta: '500' },
      beast_suppress: { current: '4843', delta: '-20' },
      shield: sample(null),
    } })
    expect(readAttributeTrendValue(member, 'dodge.delta')).toBe('200')
    expect(formatAttributeTrendValue(readAttributeTrendValue(member, 'dodge.delta'), true, true)).toBe('+20%')
    expect(readAttributeTrendValue(member, 'attack.current')).toBe('58416263291927.25')
    expect(formatAttributeTrendValue(readAttributeTrendValue(member, 'attack.delta'), false, true)).toBe('+500')
    expect(readAttributeTrendValue(member, 'beast_suppress.delta')).toBe('0')
    expect(formatAttributeTrendValue(readAttributeTrendValue(member, 'beast_suppress.delta'), false, true)).toBe('0')
    expect(readAttributeTrendValue(member, 'shield.delta')).toBeNull()
    expect(readAttributeTrendValue(member, 'hp.current')).toBeNull()

    const first = row({ name: '甲', attributes: { attack: { current: '9007199254740992', delta: null } } })
    const second = row({ name: '乙', attributes: { attack: { current: '9007199254740993', delta: null } } })
    const missing = row({ name: '丙' })
    expect(sortBonusTrendRows([first, missing, second], { key: 'attack.current', direction: 'desc' }).map((item) => item.name))
      .toEqual(['乙', '甲', '丙'])
  })
})
