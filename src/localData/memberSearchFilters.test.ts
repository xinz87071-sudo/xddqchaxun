import { describe, expect, it } from 'vitest'
import { parseMemberSearchFilters } from './memberSearchFilters'
describe('member search conditions', () => {
  it('accepts arbitrary supported conditions and multi-selection', () => {
    const result = parseMemberSearchFilters(JSON.stringify({ servers: [311099, 311100, 311099], conditions: [
      { field: 'power', op: 'gt', value: '20.5' }, { field: 'damage_buff', op: 'between', value: '1000', max: '3000' },
    ] }))
    expect(result.servers).toEqual([311099, 311100])
    expect(result.conditions).toHaveLength(2)
  })
  it.each(['null', '[]', '{"servers":[null]}', '{"conditions":[{"field":"power","op":"gt","value":""}]}', '{"conditions":[{"field":"power","op":"between","value":"20","max":"1"}]}', '{"sort":"raw_sql"}'])('rejects malformed filters %s', raw => {
    expect(() => parseMemberSearchFilters(raw)).toThrow()
  })
  it('rejects inverted large decimal ranges without floating point rounding', () => {
    expect(() => parseMemberSearchFilters(JSON.stringify({ conditions: [{ field: 'power', op: 'between', value: '999999999999999999.000000000002', max: '999999999999999999.000000000001' }] }))).toThrow()
  })
})
