import { describe, expect, it } from 'vitest'
import {
  listManualJiuyouScopeKeys,
  matchesJiuyouAccountQuery,
  normalizeJiuyouSchedule,
  validateJiuyouSchedule,
} from './jiuyouSchedule.ts'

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

  it('allows a manual plan to configure every scope without prior discovery', () => {
    const value = normalizeJiuyouSchedule({
      scheduleMode: 'manual',
      enabled: true,
      collectionAt: '2026-09-27T21:30',
      primaryAccounts: { '1:final': 'pool-1', '20:upper': 'pool-2' },
    })
    expect(value.scheduleMode).toBe('manual')
    expect(() => validateJiuyouSchedule(value, new Set(['pool-1', 'pool-2']), new Set())).not.toThrow()
    expect(listManualJiuyouScopeKeys()).toHaveLength(20 * 3)
    expect(listManualJiuyouScopeKeys()).toContain('1:final')
    expect(listManualJiuyouScopeKeys()).toContain('20:lower')
    expect(() => validateJiuyouSchedule(
      normalizeJiuyouSchedule({
        scheduleMode: 'manual',
        enabled: true,
        collectionAt: '2026-09-27T21:30',
        primaryAccounts: { '100:upper': 'pool-1' },
      }),
      new Set(['pool-1']),
      new Set(),
    )).toThrow('九幽范围格式无效')
  })

  it('requires a real Beijing datetime and at least one account for enabled manual plans', () => {
    const noTime = normalizeJiuyouSchedule({ scheduleMode: 'manual', enabled: true, primaryAccounts: { '1:upper': 'pool-1' } })
    expect(() => validateJiuyouSchedule(noTime, new Set(['pool-1']), new Set())).toThrow('采集日期时间')

    const noAccount = normalizeJiuyouSchedule({ scheduleMode: 'manual', enabled: true, collectionAt: '2026-09-27T21:30' })
    expect(() => validateJiuyouSchedule(noAccount, new Set(['pool-1']), new Set())).toThrow('至少配置一个战区范围账号')

    const impossibleDate = normalizeJiuyouSchedule({
      scheduleMode: 'manual',
      enabled: true,
      collectionAt: '2026-02-30T21:30',
      primaryAccounts: { '1:upper': 'pool-1' },
    })
    expect(() => validateJiuyouSchedule(impossibleDate, new Set(['pool-1']), new Set())).toThrow('有效的北京时间')
  })

  it('matches account searches against the original account and mountain label', () => {
    const fields = {
      accountId: 'pool-1',
      account: 'player-secret@example.com',
      mountainName: '蓬莱山',
      crossServerName: '蓬莱1-方丈12',
      serverRange: '310001-310032',
    }
    expect(matchesJiuyouAccountQuery(fields, 'PLAYER-SECRET')).toBe(true)
    expect(matchesJiuyouAccountQuery(fields, '方丈12')).toBe(true)
    expect(matchesJiuyouAccountQuery(fields, 'not-found')).toBe(false)
  })
})
