import { describe, expect, it, vi } from 'vitest'
import type { CurrentRegionDefinition } from '../src/localData/types.ts'
import { createSupremeLinesService, parseSupremeGuildQuery, selectLegacySupremeScope, selectSupremeScope, unavailableSupremeLines } from './supremeLinesService.ts'

const region: CurrentRegionDefinition = { id: 21, name: '跨服21', displayName: '测试跨服', sortOrder: 1,
  bid: 3112001, eid: 3112016, size: 16, bandLabel: '16合区', minSid: 1, maxSid: 16,
  sourceRegionIds: [8, 7, 8], sequenceKey: 'test' }
const now = new Date('2026-11-09T17:00:00Z')
const scope = { id: 21, name: '测试跨服', mergeSize: 16, bid: 3112001, eid: 3112016, sourceRegionIds: [7, 8] }

describe('Supreme lines input and safe fallbacks', () => {
  it('uses a valid pair of guild parameters or a separate own-guild request', () => {
    expect(parseSupremeGuildQuery(new URLSearchParams())).toEqual({ kind: 'own' })
    expect(parseSupremeGuildQuery(new URLSearchParams('regionId=21&unionId=31120010001')))
      .toEqual({ kind: 'cross', regionId: 21, unionId: '31120010001' })
    for (const value of ['regionId=21', 'regionId=21&regionId=22&unionId=123', 'regionId=0&unionId=1', 'asOf=2026-11-04',
      'regionId=9007199254740992&unionId=123', 'regionId=2&unionId=1e2']) {
      expect(parseSupremeGuildQuery(new URLSearchParams(value))).toBeNull()
    }
  })

  it('uses explicit physical bounds, never presentation-only completions', () => {
    expect(selectSupremeScope(region)).toEqual(scope)
    expect(selectSupremeScope({ ...region, exportBoundarySource: 'member_span' })).toBeNull()
    expect(selectSupremeScope({ ...region, eid: region.bid })).toBeNull()
    expect(selectSupremeScope({ ...region, sequenceKey: undefined })).toBeNull()
    expect(selectSupremeScope(null)).toBeNull()
  })

  it('allows index-validated self-inferred reference ranges without requiring game boundary observations', () => {
    const inferred: CurrentRegionDefinition = { ...region, exportBoundarySource: 'reference_range',
      exportServerSequence: { sequenceKey: 'server-order:31:1', prefix: '31', origin: 1, start: 12001, end: 12016 } }
    expect(selectSupremeScope(inferred)).toEqual(scope)
    expect(selectSupremeScope({ ...inferred, exportServerSequence: undefined })).toBeNull()
    expect(selectSupremeScope({ ...inferred, sequenceKey: undefined })).toBeNull()
    expect(selectSupremeScope({ ...inferred, eid: 3112017 })).toBeNull()
    expect(selectSupremeScope({ ...inferred, exportServerSequence: { ...inferred.exportServerSequence!, start: 12002 } })).toBeNull()
  })

  it('requires unambiguous legacy guild ownership and does not assign the legacy source id 0 to a scope', () => {
    const another = { ...region, id: 22 }
    expect(selectLegacySupremeScope([region], '31120010001', 3112001)).toEqual(scope)
    expect(selectLegacySupremeScope([region, another], '31120010001', 3112001)).toBeNull()
    expect(selectLegacySupremeScope([{ ...region, unionIds: ['31120010001'] }], '31120010001', 3112017)).toBeNull()
    expect(selectLegacySupremeScope([region], '31120010001', null)).toBeNull()
  })

  it('uses China dates and rolls the target to January', () => {
    expect(unavailableSupremeLines(now, null, 'missing')).toMatchObject({ asOfDay: '2026-11-10',
      today: { targetDate: '2026-11-10', power: null }, nextMonth: { targetDate: '2026-12-01', power: null } })
    expect(unavailableSupremeLines(new Date('2026-12-01T00:00:00+08:00'), null, 'missing').nextMonth.targetDate)
      .toBe('2027-01-01')
  })
})

describe('Supreme lines service', () => {
  function currentResult() {
    const r = unavailableSupremeLines(now, scope, 'fixture')
    return { ...r, latestPowerAt: '2026-11-10 00:50:00', anchorAt: '2026-11-01 00:00:00',
      anchorKind: 'monthly', sampleCount: 36, supremeCount: 12, growthSampleCount: 18,
      today: { ...r.today, status: 'estimated', power: '12345678901234567890', range: { lower: '12000000000000000000', upper: '13000000000000000000' } },
      privateMemberRows: ['not-for-browser'] }
  }

  it('coalesces identical loads, strips any unrelated output and reloads when history changes', async () => {
    let version = 'first'
    const calculate = vi.fn(async () => currentResult())
    const service = createSupremeLinesService({ version: () => version, calculate })
    const values = await Promise.all([service.read(scope, now), service.read(scope, now)])
    expect(calculate).toHaveBeenCalledTimes(1)
    expect(values[0].today.power).toBe('12345678901234567890')
    expect(values[0]).not.toHaveProperty('privateMemberRows')
    version = 'updated'
    await service.read(scope, now)
    expect(calculate).toHaveBeenCalledTimes(2)
  })

  it.each(['wrong_scope', 'future_power', 'stale_numeric', 'stale_as_today', 'invalid_range'])('fails closed on %s', async (kind) => {
    const output = currentResult()
    if (kind === 'wrong_scope') output.scope = { ...scope, id: 123 }
    if (kind === 'future_power') output.latestPowerAt = '2026-11-10 23:59:00'
    if (kind === 'stale_numeric') output.today.status = 'stale'
    if (kind === 'stale_as_today') output.latestPowerAt = '2026-11-09 23:59:00'
    if (kind === 'invalid_range') output.today.range.upper = '1'
    const service = createSupremeLinesService({ version: () => 'v', calculate: async () => output })
    const result = await service.read(scope, now)
    expect(result.today.power).toBeNull()
    expect(result.nextMonth.power).toBeNull()
  })

  it('does not run the estimator without confirmed scope', async () => {
    const calculate = vi.fn(async () => currentResult())
    const service = createSupremeLinesService({ version: () => 'v', calculate })
    expect((await service.read(null, now)).today.status).toBe('insufficient')
    expect(calculate).not.toHaveBeenCalled()
  })
})
