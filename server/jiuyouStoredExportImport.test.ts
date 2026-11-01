import { describe, expect, it } from 'vitest'
import { buildJiuyouCaptureJsonExport } from './jiuyouCaptureExport.ts'
import { importJiuyouLocalPackage, type JiuyouCapture } from './jiuyou.ts'

function fixture(): JiuyouCapture {
  return { id: 'stored-capture', eventMonth: '2026-10', weekIndex: 1, resultWeekIndex: 0,
    createdAt: '2026-10-03T04:00:00Z', reviewedAt: '2026-10-03T05:00:00Z',
    publishedAt: '2026-10-03T06:00:00Z', status: 'confirmed', zone: 13, half: 'upper',
    detectedZone: 1, detectedHalf: 'upper', primaryGameType: 2, primaryGroupId: 100001,
    hasSettledScores: false, groups: [100001, 100002].map((groupId, index) => ({
      gameType: 2, groupId, groupLabel: `小组${index + 1}`, tier: 'divine',
      alliances: [{ seedRank: 1, unionId: String(9000000000000001n + BigInt(index)),
        name: `妖盟${index + 1}`, leaderName: '盟主', power: '12345678901234567890',
        score: null, overallRank: null }],
      factions: [{ label: '甲', unionIds: [String(9000000000000001n + BigInt(index))], neutral: false }],
    })) }
}

async function exported() {
  const result = await buildJiuyouCaptureJsonExport(fixture(), { exportsRoot: 'no-such-export-root', now: '2026-11-01T13:00:00Z' })
  expect(result.source).toBe('stored')
  return JSON.parse(result.body.toString())
}

describe('reimport a stored whole-card JSON export', () => {
  it('round-trips every group, manual display location, exact IDs/power and factions, without restoring publication or account state', async () => {
    const result = importJiuyouLocalPackage({ version: 1, captures: [] }, await exported(), { id: 'new-id' })
    expect(result.status).toBe('created')
    expect(result.capture).toMatchObject({ id: 'new-id', zone: 13, half: 'upper', detectedZone: 1,
      status: 'pending_review', reviewedAt: null, publishedAt: null })
    expect(result.capture.groups).toHaveLength(2)
    expect(result.capture.groups[0].alliances[0]).toMatchObject({ unionId: '9000000000000001', power: '12345678901234567890' })
    expect(result.capture.groups.map(group => group.factions)).toEqual(fixture().groups.map(group => group.factions))
    expect(result.capture.accountId).toBeUndefined()
    expect(result.capture.settlementAccountIds).toBeUndefined()
  })

  it('reimports an already restored card without duplication or altering its review state', async () => {
    const payload = await exported()
    const first = importJiuyouLocalPackage({ version: 1, captures: [] }, payload, { id: 'first' })
    Object.assign(first.capture, { status: 'confirmed', reviewedAt: '2026-10-03T07:00:00Z', publishedAt: '2026-10-03T08:00:00Z' })
    const second = importJiuyouLocalPackage(first.store, payload, { id: 'ignored' })
    expect(second.store.captures).toHaveLength(1)
    expect(second.capture).toMatchObject({ id: 'first', status: 'confirmed', reviewedAt: '2026-10-03T07:00:00Z' })
  })

  it.each(['root', 'capture', 'group', 'alliance', 'faction'])('rejects unexpected credential fields in %s', async level => {
    const payload = await exported()
    const objects: Record<string, Record<string, unknown>> = { root: payload, capture: payload.capture,
      group: payload.capture.groups[0], alliance: payload.capture.groups[0].alliances[0], faction: payload.capture.groups[0].factions[0] }
    objects[level].password = 'must-not-accept'
    expect(() => importJiuyouLocalPackage({ version: 1, captures: [] }, payload, { id: 'rejected' })).toThrow('包含不允许的字段')
  })

  it('rejects invalid provenance, impossible group origin and faction membership', async () => {
    const payload = await exported()
    for (const mutate of [
      (p: typeof payload) => { p.originalAvailable = true },
      (p: typeof payload) => { p.source = 'original' },
      (p: typeof payload) => { p.capture.groups[1].groupId = 200001 },
      (p: typeof payload) => { p.capture.groups[0].factions[0].unionIds = ['999'] },
    ]) {
      const invalid = structuredClone(payload); mutate(invalid)
      expect(() => importJiuyouLocalPackage({ version: 1, captures: [] }, invalid, { id: 'rejected' })).toThrow()
    }
  })

  it('does not promote exported final verification timestamps to live verification', async () => {
    const capture = fixture()
    Object.assign(capture, { weekIndex: 4, resultWeekIndex: 4, createdAt: '2026-10-24T16:12:26Z',
      half: 'final', detectedZone: 1, detectedHalf: 'lower', primaryGameType: 3, primaryGroupId: 1600001,
      hasSettledScores: true, finalSettlementVerifiedAt: '2026-10-26T01:00:00Z' })
    capture.groups = [{ ...capture.groups[0], gameType: 3, groupId: 1600001, tier: 'elite',
      alliances: [{ ...capture.groups[0].alliances[0], overallRank: 1, finalRank: 1, weeklyPoints: null }] }]
    const file = await buildJiuyouCaptureJsonExport(capture, { exportsRoot: 'no-such-export-root' })
    const payload = JSON.parse(file.body.toString())
    const result = importJiuyouLocalPackage({ version: 1, captures: [] }, payload, { id: 'no-proof' })
    expect(result.capture.finalSettlementVerifiedAt).toBeUndefined()
    expect(result.capture.groups[0].alliances[0]).toMatchObject({ overallRank: 1, finalRank: null })
  })

  it('retains observed cumulative scores and ranks but does not forge a missing historical weekly baseline', async () => {
    const capture = fixture()
    Object.assign(capture, { weekIndex: 2, resultWeekIndex: 2, createdAt: '2026-10-10T04:00:00Z', hasSettledScores: true })
    Object.assign(capture.groups[0].alliances[0], { score: 100, overallRank: 20, weeklyPoints: 7, finalRank: 6 })
    const file = await buildJiuyouCaptureJsonExport(capture, { exportsRoot: 'no-such-export-root' })
    const payload = JSON.parse(file.body.toString())
    expect(payload.capture.groups[0].alliances[0]).toMatchObject({ weeklyPoints: 7, finalRank: 6 })
    const result = importJiuyouLocalPackage({ version: 1, captures: [] }, payload, { id: 'restored-week2' })
    expect(result.capture.groups[0].alliances[0]).toMatchObject({ score: 100, overallRank: 20, weeklyPoints: null, finalRank: null })
  })

  it('rejects nested private objects hidden inside a collector group label before an original can be exported', () => {
    const capture = fixture()
    const fields = ['eventMonth', 'weekIndex', 'resultWeekIndex', 'createdAt', 'zone', 'half', 'detectedZone', 'detectedHalf',
      'primaryGameType', 'primaryGroupId', 'hasSettledScores'] as const
    const payload = { format: 'wendingtai-jiuyou-import', version: 1, exportedAt: capture.createdAt,
      capture: { ...Object.fromEntries(fields.map(key => [key, capture[key]])), zone: 1,
        groups: capture.groups.map(group => ({ gameType: group.gameType, groupId: group.groupId,
          tier: group.tier, groupLabel: { password: 'not-public' }, alliances: group.alliances })) } }
    expect(() => importJiuyouLocalPackage({ version: 1, captures: [] }, payload, { id: 'bad-label' })).toThrow('分组名称格式无效')
  })
})
