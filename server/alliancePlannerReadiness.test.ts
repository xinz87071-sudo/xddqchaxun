import { expect, it, vi } from 'vitest'
import type { PlannerScopeEnvelope } from './alliancePlannerScope.ts'
import type { PlannerDataAudit } from './alliancePlannerDataRunner.ts'
import { createPlannerReadinessService, plannerShanghaiDay } from './alliancePlannerReadiness.ts'

const scope: PlannerScopeEnvelope = { target: { regionId: 101, unionId: 'test-a' },
  asOfDay: '2026-11-03', ratingMonth: '2026-11', catalogVersion: 'synthetic-v1', scopeKey: 'synthetic',
  physicalBounds: { sequenceKey: 'fixture', bid: 310001, eid: 310016 }, sourceRegionIds: [101],
  guilds: [{ unionId: 'test-a', sourceRegionIds: [101], homeServerId: 310001, expectedMembers: 2,
    disposition: 'active', queriedAt: '2026-11-03 10:00:00' }], currentQuota: [2, 3, 5, 5],
  populationEvidence: 'known-catalog-only', issues: [] }
const data: PlannerDataAudit = { schemaVersion: 1, dataDay: '2026-11-03', snapshotVersion: 'a'.repeat(64),
  dataState: 'ready', counts: { expectedGuilds: 1, completeGuilds: 1, activeMembers: 2, ratedMembers: 2,
    ownMembers: 2, backfillPoints: 0, projectedPoints: 0, unprovenPoints: 0 }, issues: [] }
function fixture() { return { resolveScope: vi.fn(async () => structuredClone(scope)), audit: vi.fn(async () => structuredClone(data)),
  currentDay: () => '2026-11-03', readSourceVersion: vi.fn(async () => 'v1') } }
it('never publishes a model just because data is ready, and strips private extras', async () => {
  const deps = fixture()
  deps.audit.mockResolvedValue({ ...data, privatePath: 'private-secret' } as PlannerDataAudit)
  const service = createPlannerReadinessService(deps)
  const result = await service.inspect(scope.target)
  expect(result.dataState).toBe('ready')
  expect(result.status).toBe('blocked')
  expect(result.models).toEqual({ growth: 'unavailable', rating: 'unavailable', rules: 'unverified' })
  expect(result.issues.map(i => i.code)).toEqual(['growth_unavailable', 'rating_model_unavailable', 'rule_profile_unverified'])
  expect(JSON.stringify(result)).not.toContain('private-secret')
  await service.close()
})
it('blocks a source version change instead of mixing generations', async () => {
  const deps = fixture()
  deps.readSourceVersion.mockResolvedValueOnce('v1').mockResolvedValueOnce('v2')
  const result = await createPlannerReadinessService(deps).inspect(scope.target)
  expect(result.dataState).toBe('blocked')
  expect(result.issues.map(i => i.code)).toContain('snapshot_changed')
})
it('cannot discard scope gaps when the reader reports ready', async () => {
  const deps = fixture()
  deps.resolveScope.mockResolvedValue({ ...scope, issues: [{ code: 'pool_incomplete', message: 'internal path' }] })
  const result = await createPlannerReadinessService(deps).inspect(scope.target)
  expect(result.dataState).toBe('blocked')
  expect(result.issues.map(i => i.code)).toContain('pool_incomplete')
  expect(JSON.stringify(result)).not.toContain('internal path')
})
it('waits for live cancellation, rejects queued work on shutdown and stays closed', async () => {
  const deps = fixture()
  let started!: () => void
  let ended = false
  const active = new Promise<void>(resolve => { started = resolve })
  const service = createPlannerReadinessService({ ...deps,
    audit: (_scope, signal) => new Promise((_resolve, reject) => {
      signal!.addEventListener('abort', () => { ended = true; reject(new Error('cancelled')) }, { once: true })
      started()
    }) },1)
  const task = service.inspect(scope.target).catch(error => error)
  await active
  const queued = service.inspect(scope.target).catch(error => error)
  await service.close()
  expect(await queued).toMatchObject({code:'planner_cancelled'})
  expect(ended).toBe(true)
  await task
  await expect(service.inspect(scope.target)).rejects.toMatchObject({ code: 'planner_closed' })
  await service.close()
})
it('allows sixteen independent preflights, then admits the next one as a slot frees', async () => {
  const releases: Array<()=>void> = []
  const service=createPlannerReadinessService({...fixture(),audit:async()=>{
    await new Promise<void>(resolve=>{releases.push(resolve)})
    return data
  }})
  const reads=Array.from({length:17},()=>service.inspect(scope.target))
  await vi.waitFor(()=>expect(releases).toHaveLength(16))
  releases[0]()
  await vi.waitFor(()=>expect(releases).toHaveLength(17))
  releases.forEach(release=>release())
  expect(await Promise.all(reads)).toHaveLength(17)
  await service.close()
})
it('shares identical public roster work only, with independent subscriber cancellation and separate quota/date/job reads', async () => {
  const deps=fixture()
  const releases:Array<()=>void>=[]
  const signals:AbortSignal[]=[]
  const service=createPlannerReadinessService({...deps,audit:async(_scope,signal)=>{
    signals.push(signal!)
    await new Promise<void>(resolve=>releases.push(resolve))
    return data
  }})
  const c=new AbortController()
  const first=service.loadRoster(scope.target,c.signal).catch(e=>e)
  const shared=service.loadRoster({...scope.target})
  const distinct=[
    service.loadRoster(scope.target,undefined,[1,2,3,4]),
    service.loadRoster({...scope.target,mergeMonth:'2026-12'}),
    service.loadRoster({...scope.target,mergeMonth:'2026-12',mergeDate:'2026-12-15'}),
    service.load(scope.target),service.inspect(scope.target),
  ]
  await vi.waitFor(()=>expect(releases).toHaveLength(6))
  c.abort()
  expect(await first).toMatchObject({code:'planner_cancelled'})
  expect(signals.some(s=>s.aborted)).toBe(false)
  releases.forEach(release=>release())
  expect((await shared).readiness.dataState).toBe('ready')
  await Promise.all(distinct)
  await service.close()
})
it('drops cancelled queued reads and does not reuse an abandoned in-flight roster',async()=>{
  const releases:Array<()=>void>=[]
  const signals:AbortSignal[]=[]
  const service=createPlannerReadinessService({...fixture(),audit:async(_s,signal)=>{
    signals.push(signal!)
    await new Promise<void>(resolve=>releases.push(resolve))
    return data
  }},1)
  const a=new AbortController(), b=new AbortController()
  const running=service.loadRoster(scope.target,a.signal).catch(e=>e)
  await vi.waitFor(()=>expect(signals).toHaveLength(1))
  const queued=service.inspect(scope.target,b.signal).catch(e=>e)
  b.abort()
  expect(await queued).toMatchObject({code:'planner_cancelled'})
  a.abort()
  expect(signals[0].aborted).toBe(true)
  const replacement=service.loadRoster(scope.target)
  expect(signals).toHaveLength(1)
  releases[0]()
  expect(await running).toMatchObject({code:'planner_cancelled'})
  await vi.waitFor(()=>expect(signals).toHaveLength(2))
  releases[1]()
  expect((await replacement).readiness.dataState).toBe('ready')
  await service.close()
})
it('sanitizes internal errors and recovers its occupancy', async () => {
  const deps = fixture()
  deps.audit.mockRejectedValueOnce(new Error('private-path-secret'))
  const service = createPlannerReadinessService(deps)
  await expect(service.inspect(scope.target)).rejects.toMatchObject({ message: 'planner_unavailable' })
  expect((await service.inspect(scope.target)).status).toBe('blocked')
})
it('uses the Beijing calendar across UTC midnight boundaries', () => {
  expect(plannerShanghaiDay(new Date('2026-11-02T16:00:00Z'))).toBe('2026-11-03')
  expect(plannerShanghaiDay(new Date('2026-11-02T15:59:59Z'))).toBe('2026-11-02')
})

it('enables only an explicit model and binds model changes to the snapshot version', async () => {
  let sha256 = 'b'.repeat(64)
  const service = createPlannerReadinessService({ ...fixture(), models: async () => ({ bundle: { version: 'synthetic' }, sha256 }) })
  const first = await service.inspect(scope.target)
  expect(first.status).toBe('ready')
  expect(first.modelVersion).toBe(sha256)
  sha256 = 'c'.repeat(64)
  expect((await service.inspect(scope.target)).snapshotVersion).not.toBe(first.snapshotVersion)
  await service.close()
})

it('loads a fresh private snapshot, maps IDs, and applies only an explicit quota override', async () => {
  const deps = fixture()
  deps.resolveScope.mockResolvedValue({ ...scope, currentQuota: null })
  let received: PlannerScopeEnvelope | undefined
  const service = createPlannerReadinessService({ ...deps,
    models: async () => ({ bundle: { version: 'synthetic' }, sha256: 'b'.repeat(64) }),
    snapshot: async s => {
      received = s
      return { audit: data, snapshot: { asOfDay: s.asOfDay, ratingMonth: s.ratingMonth, scopeKey: s.scopeKey,
        catalogVersion: s.catalogVersion, target: s.target, currentQuota: s.currentQuota!, populationEvidence: s.populationEvidence,
        snapshotVersion: data.snapshotVersion, members: [{ playerId: 'PRIVATE', regionId: 101, serverId: 310002, unionId: 'test-a', name: '合成', power: '100', rate: 0, own: true }] } }
    },
    publicId: () => 'member_' + 'a'.repeat(32),
  })
  const loaded = await service.load(scope.target, undefined, [1,2,3,4])
  expect(received?.currentQuota).toEqual([1,2,3,4])
  expect(loaded.readiness.status).toBe('ready')
  expect(loaded.snapshot?.members[0].id).toBe('member_' + 'a'.repeat(32))
  expect(loaded.roster?.[0]).toMatchObject({ id: loaded.snapshot?.members[0].id, unionId: 'test-a', serverId: 310002, rate: 0 })
  expect(loaded.snapshot?.members[0]).not.toHaveProperty('unionId')
  expect(JSON.stringify(loaded)).not.toContain('PRIVATE')
  expect(loaded.snapshot?.snapshotVersion).toBe(loaded.readiness.snapshotVersion)
  await service.close()
})

it('derives the effective rating prefixes from the verified scope ratings', async () => {
  const deps = fixture()
  const service = createPlannerReadinessService({ ...deps,
    models: async () => ({ bundle: { version: 'synthetic', rating: { kind: 'explicit-rank-prefixes-v1', prefixes: [1,1,1,1] } }, sha256: 'b'.repeat(64) }),
    snapshot: async s => ({ audit: data, snapshot: { asOfDay: s.asOfDay, ratingMonth: s.ratingMonth, scopeKey: s.scopeKey,
      catalogVersion: s.catalogVersion, target: s.target, currentQuota: s.currentQuota!, populationEvidence: s.populationEvidence,
      snapshotVersion: data.snapshotVersion, members: [
        { playerId: '1', regionId: 101, serverId: 310002, unionId: 'test-a', name: 'a', power: '400', rate: 4, own: true },
        { playerId: '2', regionId: 101, serverId: 310002, unionId: 'test-a', name: 'b', power: '300', rate: 3, own: true },
        { playerId: '3', regionId: 101, serverId: 310002, unionId: 'test-a', name: 'c', power: '200', rate: 2, own: true },
        { playerId: '4', regionId: 101, serverId: 310002, unionId: 'test-a', name: 'd', power: '100', rate: 1, own: true },
        { playerId: '5', regionId: 101, serverId: 310002, unionId: 'test-a', name: 'e', power: '50', rate: 0, own: true },
      ] } }),
    publicId: m => 'member_' + String(m.playerId).padStart(32, 'a'),
  })
  const loaded = await service.load(scope.target)
  expect(loaded.readiness.status).toBe('ready')
  expect(loaded.bundle?.rating).toMatchObject({ prefixes: [1, 2, 3, 4] })
  await service.close()
})

it('only reuses a verified display roster for the same sources, scope, quota and model; jobs always re-read', async () => {
  const deps = fixture()
  const snapshot = vi.fn(async (s: PlannerScopeEnvelope) => ({
    audit: data, snapshot: { asOfDay: s.asOfDay, ratingMonth: s.ratingMonth, scopeKey: s.scopeKey,
      catalogVersion: s.catalogVersion, target: s.target, currentQuota: s.currentQuota!, populationEvidence: s.populationEvidence,
      snapshotVersion: data.snapshotVersion, members: [
        { playerId: 'PRIVATE', regionId: 101, serverId: 310002, unionId: 'test-a', name: '合成', power: '100', rate: 0, own: true },
      ] },
  }))
  let hash = 'b'.repeat(64)
  const service = createPlannerReadinessService({ ...deps, snapshot, publicId: () => 'member_' + 'a'.repeat(32),
    models: async () => hash ? { bundle: { model: 1 }, sha256: hash } : null })
  const roster = () => service.loadRoster(scope.target)
  const first = await roster()
  expect(first.bundle).toBeUndefined()
  expect(JSON.stringify(first)).not.toContain('PRIVATE')
  expect(await roster()).toEqual(first)
  expect(snapshot).toHaveBeenCalledTimes(1)
  const later = Date.now() + 31_000
  const clock = vi.spyOn(Date, 'now').mockReturnValue(later)
  try {
    await roster()
    expect(snapshot).toHaveBeenCalledTimes(2)
  } finally { clock.mockRestore() }
  snapshot.mockClear()
  expect((await service.load(scope.target)).bundle).toEqual({ model: 1 })
  expect(snapshot).toHaveBeenCalledTimes(1)
  deps.readSourceVersion.mockResolvedValue('changed')
  expect((await roster()).readiness.snapshotVersion).not.toBe(first.readiness.snapshotVersion)
  expect(snapshot).toHaveBeenCalledTimes(2)
  deps.resolveScope.mockResolvedValue({ ...scope, catalogVersion: 'newer' })
  await roster()
  expect(snapshot).toHaveBeenCalledTimes(3)
  await service.loadRoster(scope.target, undefined, [1,2,3,4])
  expect(snapshot).toHaveBeenCalledTimes(4)
  await roster()
  expect(snapshot).toHaveBeenCalledTimes(5)
  hash = ''
  expect((await roster()).readiness.status).toBe('blocked')
  expect(snapshot).toHaveBeenCalledTimes(6)
  await service.close()
})

it('never releases executable input for missing ratings even with an approved model and explicit quota', async () => {
  const service = createPlannerReadinessService({ ...fixture(),
    models: async () => ({ bundle: { version: 'synthetic' }, sha256: 'b'.repeat(64) }),
    snapshot: async s => ({ audit: { ...data, dataState: 'blocked',
      counts: { ...data.counts, ratedMembers: 0 }, issues: [{ code: 'rating_missing', message: 'internal' }] },
      // An inconsistent reader must not leak a partial snapshot to callers.
      snapshot: { asOfDay: s.asOfDay, ratingMonth: s.ratingMonth, scopeKey: s.scopeKey,
        catalogVersion: s.catalogVersion, target: s.target, currentQuota: s.currentQuota!,
        populationEvidence: s.populationEvidence, snapshotVersion: data.snapshotVersion,
        members: [{ playerId: 'PRIVATE', regionId: 101, serverId: 310002, unionId: 'test-a', name: '合成', power: '100', rate: 0, own: true }] } }),
    publicId: () => 'member_' + 'a'.repeat(32),
  })
  const loaded = await service.load(scope.target, undefined, [1,2,3,4])
  expect(loaded.readiness.status).toBe('blocked')
  expect(loaded.readiness.models.growth).toBe('validated')
  expect(loaded.readiness.issues.map(i => i.code)).toContain('rating_missing')
  expect(loaded.roster).toBeUndefined()
  expect(loaded.snapshot).toBeUndefined()
  expect(loaded.bundle).toBeUndefined()
  await service.close()
})
