import { describe, expect, it } from 'vitest'
import { buildJiuyouScopeRunPlan } from './jiuyouScheduleRun.js'
import type { JiuyouAccountOption } from './jiuyou.js'

const options = [{ accountId: 'a', label: '甲', crossServerName: '跨服甲', ready: true },
  { accountId: 'b', label: '乙', crossServerName: '跨服乙', ready: false }] as JiuyouAccountOption[]

describe('explicit Jiuyou scope plans', () => {
  it('preserves distinct scopes sharing an account, without credentials or config mutation', () => {
    const assignments = { '1:upper': 'a', '2:final': 'a' }
    const plan = buildJiuyouScopeRunPlan(assignments, options)
    expect(plan.loginMode).toBe('existing_json')
    expect(plan.accounts.map(row => [row.scopeKey, row.accountId])).toEqual([['1:upper', 'a'], ['2:final', 'a']])
    expect(assignments).toEqual({ '1:upper': 'a', '2:final': 'a' })
    expect(plan.accounts[0].status).toBe('queued')
  })
  it('rejects empty, malformed and unknown assignments; keeps unavailable rows explicit', () => {
    for (const value of [{}, [], { '0:upper': 'a' }, { '100:upper': 'a' }, { '1:upper': 'unknown' }, { '1:upper': 3 }]) {
      expect(() => buildJiuyouScopeRunPlan(value, options)).toThrow()
    }
    expect(buildJiuyouScopeRunPlan({ '1:lower': 'b' }, options, true).accounts[0].status).toBe('skipped')
  })
  it('accepts one role account for a complete two-warzone block and rejects invalid block plans', () => {
    const blockPlan = buildJiuyouScopeRunPlan({ '1:upper': 'a' }, options, true, 'block')
    expect(blockPlan.accounts).toHaveLength(1)
    expect(blockPlan.accounts[0]).toMatchObject({ scopeKey: '1:upper', accountId: 'a' })
    expect(() => buildJiuyouScopeRunPlan({
      '1:upper': 'a', '1:lower': 'b', '2:upper': 'c', '2:lower': 'd',
    }, options, false, 'block')).toThrow('只需选择一个角色账号')
    expect(() => buildJiuyouScopeRunPlan({ '1:final': 'a' }, options, false, 'block')).toThrow('仅支持周赛上下半区')
    expect(() => buildJiuyouScopeRunPlan({ '1:upper': '' }, options, false, 'block')).toThrow('必须选择角色账号')
  })
})
