import { describe, expect, it } from 'vitest'
import { jiuyouBlockRowsFor, type JiuyouScheduleRow } from './AdminJiuyouSchedulePanel'

const row: JiuyouScheduleRow = { id: '2l', zone: 2, half: 'lower', accountId: 'role-2l' }

describe('Jiuyou two-warzone block action', () => {
  it('starts the whole two-warzone block with the card account alone', () => {
    expect(jiuyouBlockRowsFor(row)).toEqual([row])
    expect(jiuyouBlockRowsFor({ ...row, zone: 1, half: 'upper' })).toHaveLength(1)
  })

  it('requires a weekly half zone and a configured account', () => {
    expect(() => jiuyouBlockRowsFor({ ...row, half: 'final' })).toThrow('决赛不属于周赛区块')
    expect(() => jiuyouBlockRowsFor({ ...row, accountId: '  ' })).toThrow('尚未选择采集账号')
    expect(() => jiuyouBlockRowsFor({ ...row, zone: 21 })).toThrow('战区编号必须是 1-20 的整数')
  })
})
