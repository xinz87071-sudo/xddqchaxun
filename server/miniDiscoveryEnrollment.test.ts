import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { mergeRegistrationUnionSources, resolveRegistrationTarget } from './registrationDiscovery.ts'
import { buildManualRatingTargets } from './manualRatingBackfill.ts'

const application = fs.readFileSync(new URL('./application.ts', import.meta.url), 'utf8')

describe('shared discovery downstream enrollment', () => {
  it('keeps six- and seven-digit discovered guilds in the catalog and monthly rating target planner', () => {
    const regions = [
      { id: 10, name: '蓬莱山1-方丈山12', bid: 310001, eid: 310032 },
      { id: 20, name: '七曜山1-玄天山12', bid: 4310001, eid: 4310032 },
    ]
    const discovered = [
      { union_id: '3100159999', region_id: 10, server_id: 310015, alliance_name: '新增甲盟' },
      { union_id: '43100329999', region_id: 20, server_id: 4310032, alliance_name: '新增乙盟' },
    ]
    const merged = mergeRegistrationUnionSources([], discovered, [])
    const catalog = merged.map(row => {
      const known = regions.find(region => region.id === row.region_id) || null
      const resolved = resolveRegistrationTarget(regions, String(row.union_id), known)
      expect(resolved).not.toBeNull()
      return { unionId: String(row.union_id), regionId: resolved!.region.id,
        serverId: resolved!.serverId, unionName: String(row.alliance_name) }
    })
    expect(buildManualRatingTargets({ catalog, regions, mountains: [
      { sid: 1, name: '蓬莱山' }, { sid: 2, name: '方丈山' },
      { sid: 3, name: '七曜山' }, { sid: 4, name: '玄天山' },
    ] })).toEqual([
      { targetSid: 1, targetRegionId: 10, targetUnionId: '3100159999', targetServerId: 310015, unionName: '新增甲盟' },
      { targetSid: 4, targetRegionId: 20, targetUnionId: '43100329999', targetServerId: 4310032, unionName: '新增乙盟' },
    ])
  })
  it('does not mark a fresh discovery successful before members and the durable catalog are written', () => {
    const start = application.indexOf('async function runRegistrationDiscovery(')
    const end = application.indexOf('async function startRegistrationDiscoveryJob(', start)
    const run = application.slice(start, end)
    const members = run.indexOf('LOCAL_FULL_MEMBER_SCRIPT')
    const validated = run.indexOf('!memberSummary.unionSuccess || !memberSummary.memberTotal')
    const published = run.indexOf('await saveDiscoveredRegistrationUnion(finalSource)')
    const complete = run.lastIndexOf("status: 'success'")
    expect(members).toBeGreaterThan(0)
    expect(validated).toBeGreaterThan(members)
    expect(published).toBeGreaterThan(validated)
    expect(complete).toBeGreaterThan(published)
    expect(application).toContain('readJson<{ unions?: RegistrationUnionSource[] }>(LOCAL_REGISTRATION_DISCOVERIES_FILE, {})')
    expect(application).toContain('activeRatingUpdateJobId || activeRegistrationDiscoveries.size')
  })
})
