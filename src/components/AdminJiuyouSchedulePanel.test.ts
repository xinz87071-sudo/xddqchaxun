import { describe, expect, it } from 'vitest'
import type { JiuyouAccountOption } from '../localData/types'
import {
  filterJiuyouScheduleAccounts,
  filterVisibleJiuyouScheduleAccounts,
  formatJiuyouScheduleScope,
  validateJiuyouScheduleRows,
} from './AdminJiuyouSchedulePanel'

const account = (overrides: Partial<JiuyouAccountOption> = {}): JiuyouAccountOption => ({
  accountId: 'pool-1',
  label: '蓬莱山4服',
  crossServerName: '蓬莱山4服',
  regionId: 4,
  maskedAccount: '13****89',
  mountainName: '蓬莱山',
  ready: true,
  lastVerifiedAt: null,
  captureCount: 0,
  lastCaptureAt: null,
  ...overrides,
})

describe('manual Jiuyou schedule selector', () => {
  it('supports every zone, including zone 1 final, without historical scopes', () => {
    expect(formatJiuyouScheduleScope(1, 'final')).toBe('1:final')
    expect(validateJiuyouScheduleRows([
      { id: 'row-1', zone: 1, half: 'final', accountId: 'pool-1' },
    ])).toEqual([])
  })

  it('rejects duplicate scopes and incomplete rows before save', () => {
    expect(() => validateJiuyouScheduleRows([
      { id: 'row-1', zone: 1, half: 'upper', accountId: 'pool-1' },
      { id: 'row-2', zone: 1, half: 'upper', accountId: '' },
    ])).toThrow('范围不能重复')
    expect(() => validateJiuyouScheduleRows([
      { id: 'row-1', zone: 0, half: 'lower', accountId: 'pool-1' },
    ])).toThrow('战区编号')
    expect(() => validateJiuyouScheduleRows([
      { id: 'row-1', zone: 21, half: 'lower', accountId: 'pool-1' },
    ])).toThrow('1-20')
  })

  it('searches by account or mountain and keeps selected accounts visible', () => {
    const rows = [
      account(),
      account({ accountId: 'pool-2', label: '昆仑山7服', crossServerName: '昆仑山7服', mountainName: '昆仑山' }),
    ]
    expect(filterJiuyouScheduleAccounts(rows, '昆仑', new Set(['pool-1'])).map((item) => item.accountId))
      .toEqual(['pool-1', 'pool-2'])
    expect(filterJiuyouScheduleAccounts(rows, 'pool-2', new Set()).map((item) => item.accountId))
      .toEqual(['pool-2'])
  })

  it('does not discard a full-account server match because its displayed value is masked', () => {
    const rows = [account({ accountId: 'private-2', maskedAccount: '13****89' })]
    expect(filterVisibleJiuyouScheduleAccounts(rows, 'private-2', new Set(), new Set(['private-2'])))
      .toEqual(rows)
  })
})
