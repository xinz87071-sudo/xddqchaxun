import { describe, expect, it } from 'vitest'
import type { OwnGuildTrendBonusRow, OwnGuildTrendPowerRow } from '../localData/types'
import {
  descendingTrendSort,
  powerDeltaSortKey,
  sortBonusTrendRows,
  sortPowerTrendRows,
  toggleTrendSort,
} from './guildTrendSort'

const powerRows: OwnGuildTrendPowerRow[] = [
  {
    name: '甲',
    minPower: '900719925474099312345',
    maxPower: '900719925474099312346',
    powerDelta: '1',
    powerDeltaPercent: 0,
    minLevel: 10,
    maxLevel: 11,
    levelDelta: 1,
  },
  {
    name: '乙',
    minPower: '900719925474099312344',
    maxPower: '900719925474099312999',
    powerDelta: '655',
    powerDeltaPercent: 0.1,
    minLevel: 9,
    maxLevel: 12,
    levelDelta: 3,
  },
  {
    name: '丙',
    minPower: null,
    maxPower: null,
    powerDelta: null,
    powerDeltaPercent: null,
    minLevel: null,
    maxLevel: null,
    levelDelta: null,
  },
]

const bonusRows: OwnGuildTrendBonusRow[] = [
  {
    name: '甲',
    currentDamageBuff: 20,
    currentDamageReduction: 10,
    damageBuffDelta: 2,
    damageReductionDelta: 1,
    bonusDelta: 3,
    currentStrongSpirit: 7,
    currentWeakSpirit: 1,
    currentStrongHeal: 3,
    currentWeakHeal: 2,
  },
  {
    name: '乙',
    currentDamageBuff: 10,
    currentDamageReduction: 20,
    damageBuffDelta: 4,
    damageReductionDelta: 3,
    bonusDelta: 7,
    currentStrongSpirit: 2,
    currentWeakSpirit: 9,
    currentStrongHeal: 8,
    currentWeakHeal: 5,
  },
  {
    name: '丙',
    currentDamageBuff: null,
    currentDamageReduction: null,
    damageBuffDelta: null,
    damageReductionDelta: null,
    bonusDelta: null,
    currentStrongSpirit: null,
    currentWeakSpirit: null,
    currentStrongHeal: null,
    currentWeakHeal: null,
  },
]

describe('guild trend sorting', () => {
  it('cycles a table header through ascending, descending, and default order', () => {
    const ascending = toggleTrendSort({ key: null, direction: null }, 'currentDamageBuff')
    const descending = toggleTrendSort(ascending, 'currentDamageBuff')
    const cleared = toggleTrendSort(descending, 'currentDamageBuff')

    expect(ascending).toEqual({ key: 'currentDamageBuff', direction: 'asc' })
    expect(descending).toEqual({ key: 'currentDamageBuff', direction: 'desc' })
    expect(cleared).toEqual({ key: null, direction: null })
  })

  it('uses the matching combined improvement field for each view shortcut', () => {
    expect(descendingTrendSort('power')).toEqual({ key: 'powerDelta', direction: 'desc' })
    expect(descendingTrendSort('bonus')).toEqual({ key: 'bonusDelta', direction: 'desc' })
  })

  it('sorts large power values without losing integer precision and leaves missing values last', () => {
    const sorted = sortPowerTrendRows(powerRows, { key: 'maxPower', direction: 'asc' })

    expect(sorted.map((row) => row.name)).toEqual(['甲', '乙', '丙'])
  })

  it('uses the selected display priority for the battle-power improvement sort key', () => {
    expect(powerDeltaSortKey('percent')).toBe('powerDeltaPercent')
    expect(powerDeltaSortKey('power')).toBe('powerDelta')
  })

  it('sorts battle-power improvement by percent while keeping missing percentages last', () => {
    expect(sortPowerTrendRows(powerRows, { key: 'powerDeltaPercent', direction: 'asc' }).map((row) => row.name))
      .toEqual(['甲', '乙', '丙'])
    expect(sortPowerTrendRows(powerRows, { key: 'powerDeltaPercent', direction: 'desc' }).map((row) => row.name))
      .toEqual(['乙', '甲', '丙'])
  })

  it('keeps missing values after real values even in descending numeric sorts', () => {
    const sorted = sortBonusTrendRows(bonusRows, { key: 'currentDamageBuff', direction: 'desc' })

    expect(sorted.map((row) => row.name)).toEqual(['甲', '乙', '丙'])
  })

  it('sorts all current spirit and heal attributes', () => {
    expect(sortBonusTrendRows(bonusRows, { key: 'currentStrongSpirit', direction: 'asc' }).map((row) => row.name))
      .toEqual(['乙', '甲', '丙'])
    expect(sortBonusTrendRows(bonusRows, { key: 'currentWeakSpirit', direction: 'desc' }).map((row) => row.name))
      .toEqual(['乙', '甲', '丙'])
    expect(sortBonusTrendRows(bonusRows, { key: 'currentStrongHeal', direction: 'desc' }).map((row) => row.name))
      .toEqual(['乙', '甲', '丙'])
    expect(sortBonusTrendRows(bonusRows, { key: 'currentWeakHeal', direction: 'asc' }).map((row) => row.name))
      .toEqual(['甲', '乙', '丙'])
  })

  it('distinguishes adjacent high-precision combat values in either sort direction', () => {
    const rows: OwnGuildTrendBonusRow[] = bonusRows.map((row, index) => ({
      ...row,
      attributes: { parry: { current: ['900719925474099312345.125', '900719925474099312345.124', null][index], delta: null } },
    }))
    expect(sortBonusTrendRows(rows, { key: 'parry.current', direction: 'asc' }).map(({ name }) => name))
      .toEqual([rows[1].name, rows[0].name, rows[2].name])
    expect(sortBonusTrendRows(rows, { key: 'parry.current', direction: 'desc' }).map(({ name }) => name))
      .toEqual([rows[0].name, rows[1].name, rows[2].name])
  })

  it('returns API order unchanged when sorting is reset', () => {
    expect(sortBonusTrendRows(bonusRows, { key: null, direction: null })).toEqual(bonusRows)
  })
})
