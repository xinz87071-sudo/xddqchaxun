import type { PlannerIssue, PlannerIssueCode, PlannerReadiness, PlannerSupremeEstimate } from '../shared/alliancePlanner.ts'
import type { PlannerScopeEnvelope } from './alliancePlannerScope.ts'
import { PlannerProcessError, runPlannerJsonProcess } from './plannerJsonProcess.ts'

export interface PlannerDataAudit {
  schemaVersion: 1
  dataDay: string | null
  snapshotVersion: string
  dataState: 'ready' | 'blocked'
  counts: PlannerReadiness['counts']
  issues: PlannerIssue[]
}
export interface PlannerRawMember { playerId: string; regionId: number; serverId: number; unionId: string; name: string; power: string; rate: number; own: boolean; growthBps?: number }
export interface PlannerRawSnapshot {
  reservedOwn?: number
  reservedTiers?: number[]
  estimate?: PlannerSupremeEstimate
  asOfDay: string; ratingMonth: string; scopeKey: string; catalogVersion: string; target: PlannerScopeEnvelope['target']
  currentQuota: number[]; populationEvidence: PlannerReadiness['populationEvidence']; snapshotVersion: string; members: PlannerRawMember[]
}
export interface PlannerSnapshotRead { audit: PlannerDataAudit; snapshot: PlannerRawSnapshot | null }
const issueCodes: PlannerIssueCode[] = ['stale_snapshot', 'scope_unresolved', 'pool_incomplete', 'roster_mismatch',
  'rating_missing', 'rating_invalidated', 'quota_unknown', 'snapshot_changed','rating_model_unavailable']

export function parseSupremeEstimate(raw: unknown): PlannerSupremeEstimate {
  const value = object(raw)
  const [observed,low,middle,high] = [value.observed,value.low,value.middle,value.high].map(n =>
    typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= 1_000_000 ? n : 0)
  const [lowerPower,power,upperPower] = [value.lowerPower,value.power,value.upperPower].map(n =>
    typeof n === 'string' && /^[1-9]\d{0,79}$/.test(n) ? n : '')
  if (observed < 1 || low !== Math.max(1,Math.round(observed*7/15)) || middle !== Math.max(1,Math.round(observed*29/60))
      || high !== Math.round(observed/2) || !lowerPower || !power || !upperPower
      || BigInt(lowerPower)>BigInt(power) || BigInt(power)>BigInt(upperPower)) throw new PlannerProcessError('planner_invalid_result')
  return {observed,low,middle,high,lowerPower,power,upperPower}
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new PlannerProcessError('planner_invalid_result')
  return value as Record<string, unknown>
}
function parseResult(raw: unknown): PlannerDataAudit {
  const envelope = object(raw), data = object(envelope.value), counts = object(data.counts)
  const number = (key: string) => {
    const value = counts[key]
    if (!Number.isSafeInteger(value) || Number(value) < 0) throw new PlannerProcessError('planner_invalid_result')
    return Number(value)
  }
  if (envelope.type !== 'result' || data.schemaVersion !== 1
      || !['ready', 'blocked'].includes(String(data.dataState))
      || (data.dataDay !== null && (typeof data.dataDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.dataDay)))
      || typeof data.snapshotVersion !== 'string' || !/^[a-f0-9]{64}$/.test(data.snapshotVersion)
      || !Array.isArray(data.issues) || data.issues.length > 20) throw new PlannerProcessError('planner_invalid_result')
  const issues = data.issues.map((item): PlannerIssue => {
    const issue = object(item)
    if (!issueCodes.includes(issue.code as PlannerIssueCode) || typeof issue.message !== 'string'
        || issue.message.length > 200 || (issue.count !== undefined && (!Number.isSafeInteger(issue.count) || Number(issue.count) < 0))) {
      throw new PlannerProcessError('planner_invalid_result')
    }
    return { code: issue.code as PlannerIssueCode, message: issue.message, ...(issue.count !== undefined ? { count: Number(issue.count) } : {}) }
  })
  const result: PlannerDataAudit = { schemaVersion: 1, dataDay: data.dataDay as string | null,
    snapshotVersion: data.snapshotVersion, dataState: data.dataState as 'ready' | 'blocked',
    counts: { expectedGuilds: counts.expectedGuilds === null ? null : number('expectedGuilds'),
      ...(counts.missingMembers !== undefined ? {missingMembers:number('missingMembers'), reservedOwn:number('reservedOwn')} : {}),
      completeGuilds: number('completeGuilds'), activeMembers: number('activeMembers'), ratedMembers: number('ratedMembers'),
      ownMembers: number('ownMembers'), backfillPoints: number('backfillPoints'), projectedPoints: number('projectedPoints'), unprovenPoints: number('unprovenPoints') }, issues }
  if ((result.dataState === 'ready' && (issues.length > 0 || result.counts.expectedGuilds === null || result.dataDay === null))
      || (result.dataState === 'blocked' && issues.length === 0)
      || (result.counts.reservedOwn ?? 0) > (result.counts.missingMembers ?? 0)
      || result.counts.ratedMembers > result.counts.activeMembers || result.counts.ownMembers > result.counts.activeMembers
      || (result.counts.expectedGuilds !== null && result.counts.completeGuilds > result.counts.expectedGuilds)) {
    throw new PlannerProcessError('planner_invalid_result')
  }
  return result
}

export function createPlannerDataRunner(config: { python: string; scriptPath: string; dbPath: string; evidenceRoot: string; cwd: string }) {
  async function read(scope: PlannerScopeEnvelope, operation: 'scope-audit' | 'scope-snapshot' | 'scope-simulation' | 'scope-candidates', signal?: AbortSignal) {
    let raw: unknown
    try {
      raw = await runPlannerJsonProcess(config.python,
        ['-B', config.scriptPath, operation, '--db', config.dbPath, '--evidence-root', config.evidenceRoot],
        { schemaVersion: 1, operation, scope },
        { cwd: config.cwd, signal, timeoutMs: 30_000, maxInputBytes: 65536, maxOutputBytes: 2097152, maxLineBytes: 2097152 })
    } catch (error) {
      if (error instanceof PlannerProcessError && ['planner_cancelled', 'planner_timeout', 'planner_input_limit', 'planner_output_limit'].includes(error.code)) throw error
      throw new PlannerProcessError('planner_unavailable')
    }
    return raw
  }
  return {
    async simulation(scope: PlannerScopeEnvelope, signal?: AbortSignal, includeAnalysis = true) {
      const envelope = object(await read(scope, includeAnalysis ? 'scope-simulation' : 'scope-candidates', signal))
      if (envelope.type !== 'result') throw new PlannerProcessError('planner_invalid_result')
      return object(envelope.value)
    },
    async audit(scope: PlannerScopeEnvelope, signal?: AbortSignal): Promise<PlannerDataAudit> {
      return parseResult(await read(scope, 'scope-audit', signal))
    },
    async snapshot(scope: PlannerScopeEnvelope, signal?: AbortSignal): Promise<PlannerSnapshotRead> {
      const envelope = object(await read(scope, 'scope-snapshot', signal)), value = object(envelope.value)
      const audit = parseResult({ type: envelope.type, value: value.audit })
      if (audit.dataState !== 'ready') {
        if (value.snapshot !== null) throw new PlannerProcessError('planner_invalid_result')
        return { audit, snapshot: null }
      }
      const s = object(value.snapshot), target = object(s.target)
      if (s.asOfDay !== scope.asOfDay || s.ratingMonth !== scope.ratingMonth || s.scopeKey !== scope.scopeKey
          || s.catalogVersion !== scope.catalogVersion || s.snapshotVersion !== audit.snapshotVersion
          || target.regionId !== scope.target.regionId || target.unionId !== scope.target.unionId
          || s.populationEvidence !== scope.populationEvidence || JSON.stringify(s.currentQuota) !== JSON.stringify(scope.currentQuota)
          || !Array.isArray(s.members) || s.members.length !== audit.counts.activeMembers || s.members.length > 10000) {
        throw new PlannerProcessError('planner_invalid_result')
      }
      const ids = new Set<string>()
      const activeGuilds = new Set(scope.guilds.filter(g => g.disposition === 'active').map(g => g.unionId))
      const members = s.members.map((raw): PlannerRawMember => {
        const m = object(raw)
        if (typeof m.playerId !== 'string' || !m.playerId || m.playerId.length > 128 || [...m.playerId].some(c => c.charCodeAt(0)<32)
            || !Number.isSafeInteger(m.regionId) || Number(m.regionId) <= 0 || typeof m.unionId !== 'string' || !m.unionId || m.unionId.length > 128
            || !activeGuilds.has(m.unionId) || !Number.isSafeInteger(m.serverId) || Number(m.serverId) <= 0
            || typeof m.name !== 'string' || m.name.length > 100 || [...m.name].some(c => c.charCodeAt(0)<32)
            || typeof m.power !== 'string' || !/^(0|[1-9][0-9]{0,79})$/.test(m.power)
            || !Number.isSafeInteger(m.rate) || Number(m.rate) < 0 || Number(m.rate) > 4 || typeof m.own !== 'boolean'
            || m.own !== (m.unionId === scope.target.unionId) || ids.has(m.playerId)) throw new PlannerProcessError('planner_invalid_result')
        ids.add(m.playerId)
        if (m.growthBps !== undefined && (!Number.isSafeInteger(m.growthBps) || Number(m.growthBps) < 0 || Number(m.growthBps) > 10000)) throw new PlannerProcessError('planner_invalid_result')
        return { playerId: m.playerId, regionId: Number(m.regionId), serverId: Number(m.serverId), unionId: m.unionId, name: m.name, power: m.power, rate: Number(m.rate), own: m.own,
          ...(m.growthBps !== undefined ? { growthBps: Number(m.growthBps) } : {}) }
      })
      if (!audit.counts.ownMembers || members.filter(m => m.own).length !== audit.counts.ownMembers
          || members.length !== audit.counts.ratedMembers || audit.counts.ownMembers + (audit.counts.reservedOwn ?? 0) > 200) throw new PlannerProcessError('planner_invalid_result')
      const tiers = s.reservedTiers
      if (tiers !== undefined && (!Array.isArray(tiers) || tiers.length !== 5
          || !tiers.every(n => Number.isSafeInteger(n) && n >= 0)
          || tiers.reduce((a,b)=>a+b,0) > (audit.counts.reservedOwn ?? 0))) throw new PlannerProcessError('planner_invalid_result')
      return { audit, snapshot: { ...(tiers ? {reservedTiers:[...tiers]} : {}), asOfDay: scope.asOfDay, ratingMonth: scope.ratingMonth, scopeKey: scope.scopeKey,
        ...(audit.counts.reservedOwn ? {reservedOwn:audit.counts.reservedOwn} : {}),
        catalogVersion: scope.catalogVersion, target: { ...scope.target }, currentQuota: [...scope.currentQuota!],
        populationEvidence: scope.populationEvidence, snapshotVersion: audit.snapshotVersion, members,
        ...(scope.referenceGuilds ? {estimate:parseSupremeEstimate(s.estimate)} : {}) } }
    },
  }
}
