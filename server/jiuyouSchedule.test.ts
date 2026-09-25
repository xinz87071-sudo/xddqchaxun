import { describe, expect, it } from 'vitest'
import { normalizeJiuyouSchedule, validateJiuyouSchedule } from './jiuyouSchedule.ts'

describe('Jiuyou schedule configuration', () => {
  it('normalizes editable schedule fields without credentials', () => {
    const value = normalizeJiuyouSchedule({
      enabled: true, discoveryDay: 7, discoveryTime: '08:15', collectionWeekdays: [6, 6],
      collectionTime: '23:40', primaryAccounts: { '3:upper': 'pool-1' },
    })
    expect(value).toMatchObject({ enabled: true, discoveryTime: '08:15', collectionWeekdays: [6], primaryAccounts: { '3:upper': 'pool-1' } })
    expect(value).not.toHaveProperty('password')
  })

  it('requires locked accounts to be verified for a discovered scope', () => {
    const value = normalizeJiuyouSchedule({ collectionTime: '21:30', primaryAccounts: { '3:upper': 'pool-1' } })
    expect(() => validateJiuyouSchedule(value, new Set(['pool-1']), new Set())).toThrow('完成该半区发现')
    expect(() => validateJiuyouSchedule(value, new Set(['pool-1']), new Set(['3:upper']))).not.toThrow()
  })
})
