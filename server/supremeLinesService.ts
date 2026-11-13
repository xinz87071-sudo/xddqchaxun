import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { GuildSupremeLinesData, SupremeLineValue } from '../shared/supremeLines.ts'
import type { CurrentRegionDefinition } from '../src/localData/types.ts'
import { TtlCache } from './ttlCache.ts'

const execFileAsync = promisify(execFile)
const SHANGHAI_OFFSET_MS = 8 * 3600 * 1000

export interface SupremeScope {
  id: number
  name: string
  mergeSize: number
  bid: number
  eid: number
  sourceRegionIds: number[]
}

export function parseSupremeGuildQuery(params: URLSearchParams): { kind: 'own' } | { kind: 'cross'; regionId: number; unionId: string } | null {
  if ([...params.keys()].some(key => key !== 'regionId' && key !== 'unionId')) return null
  const regions = params.getAll('regionId')
  const unions = params.getAll('unionId')
  if (!regions.length && !unions.length) return { kind: 'own' }
  if (regions.length !== 1 || unions.length !== 1 || !/^[1-9]\d{0,15}$/.test(regions[0]) || !/^[1-9]\d{0,31}$/.test(unions[0])) return null
  const regionId = Number(regions[0])
  return Number.isSafeInteger(regionId) ? { kind: 'cross', regionId, unionId: unions[0] } : null
}

export function selectSupremeScope(region: CurrentRegionDefinition | null): SupremeScope | null {
  if (!region || !region.sequenceKey || region.bid == null || region.eid == null
    || !Number.isSafeInteger(region.bid) || !Number.isSafeInteger(region.eid) || region.bid <= 0
    || ![1, 4, 8, 16, 32].includes(region.size) || region.eid - region.bid + 1 !== region.size) return null
  if (region.exportBoundarySource) {
    // Predictions use our maintained/reference inference, not a requirement
    // for game-observed merge boundaries. Keep the complete-index validation.
    const marker = region.exportServerSequence
    if (region.exportBoundarySource !== 'reference_range' || !marker
      || marker.prefix !== String(region.bid).slice(0, 2) || marker.prefix !== String(region.eid).slice(0, 2)
      || marker.start !== Number(String(region.bid).slice(2))
      || marker.end !== Number(String(region.eid).slice(2))) return null
  }
  const ids = [...new Set(region.sourceRegionIds)].sort((a, b) => a - b)
  if (!ids.length || ids.length > 128 || ids.some(id => !Number.isSafeInteger(id) || id <= 0)) return null
  return { id: region.id, name: region.displayName || region.name, mergeSize: region.size,
    bid: region.bid, eid: region.eid, sourceRegionIds: ids }
}

/** The legacy fixed guild is stored under routing id 0, not a physical cross-server. */
export function selectLegacySupremeScope(regions: readonly CurrentRegionDefinition[], unionId: string, home: number | null): SupremeScope | null {
  if (!unionId || home === null || !Number.isSafeInteger(home) || home <= 0) return null
  const explicit = regions.filter(region => region.unionIds?.includes(unionId))
  if (explicit.length > 1) return null
  const possible = (explicit.length ? explicit : regions).filter(region => (
    region.bid != null && region.eid != null && region.bid <= home && home <= region.eid
  ))
  return possible.length === 1 ? selectSupremeScope(possible[0]) : null
}

function shanghaiDay(now: Date) {
  return new Date(now.getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10)
}

function targetDates(now: Date) {
  const day = shanghaiDay(now)
  const [year, month] = day.split('-').map(Number)
  const nextMonth = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10)
  return { day, nextMonth }
}

type PublicScope = GuildSupremeLinesData['scope']
function publicScope(scope: SupremeScope | null): PublicScope {
  return scope ? { id: scope.id, name: scope.name, mergeSize: scope.mergeSize } : null
}

export function unavailableSupremeLines(now: Date, scope: SupremeScope | null, message: string): GuildSupremeLinesData {
  const { day, nextMonth } = targetDates(now)
  const line = (targetDate: string): SupremeLineValue => ({ targetDate, power: null, range: null, status: 'insufficient', message })
  return { scope: publicScope(scope), asOfDay: day, latestPowerAt: null, anchorAt: null, anchorKind: null,
    sampleCount: 0, supremeCount: 0, growthSampleCount: 0, today: line(day), nextMonth: line(nextMonth), assumptions: null }
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function power(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{0,63}$/.test(value)
}

function timestamp(value: unknown, now: Date) {
  if (value == null) return null
  if (typeof value !== 'string') throw new Error('invalid estimate timestamp')
  const normalized = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(value)
    ? `${value.replace(' ', 'T')}+08:00` : value
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(normalized)) throw new Error('invalid estimate timestamp')
  const instant = Date.parse(normalized)
  if (!Number.isFinite(instant) || instant > now.getTime()) throw new Error('invalid estimate timestamp')
  return { value, day: shanghaiDay(new Date(instant)) }
}

function sampleCount(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('invalid estimate count')
  return value
}

function decodeLine(value: unknown, targetDate: string, canEstimate: boolean): SupremeLineValue {
  const line = object(value)
  if (!line || line.targetDate !== targetDate || typeof line.message !== 'string' || line.message.length > 320) throw new Error('invalid estimate line')
  const { status, power: estimate, message } = line
  if (status === 'stale' || status === 'insufficient' || status === 'pending_regrade') {
    if (estimate !== null || line.range !== null) throw new Error('unavailable estimate includes a number')
    return { targetDate, status, message, power: null, range: null }
  }
  if (status !== 'estimated' || !canEstimate || !power(estimate)) throw new Error('invalid numerical estimate')
  let range: SupremeLineValue['range'] = null
  if (line.range !== null) {
    const r = object(line.range)
    if (!r || !power(r.lower) || !power(r.upper) || BigInt(r.lower) > BigInt(estimate) || BigInt(estimate) > BigInt(r.upper)) throw new Error('invalid estimate range')
    range = { lower: r.lower, upper: r.upper }
  }
  return { targetDate, status, message, power: estimate, range }
}

export function decodeSupremeLines(value: unknown, scope: SupremeScope, now: Date, modelExtrapolation = false): GuildSupremeLinesData {
  const { day, nextMonth } = targetDates(now)
  const body = object(value)
  const resultScope = object(body?.scope)
  if (!body || body.asOfDay !== day || !resultScope || resultScope.id !== scope.id || resultScope.mergeSize !== scope.mergeSize) throw new Error('invalid estimate scope or day')
  const latest = timestamp(body.latestPowerAt, now)
  const anchor = timestamp(body.anchorAt, now)
  const anchorKind = body.anchorKind
  if (anchorKind !== null && anchorKind !== 'monthly' && anchorKind !== 'merge') throw new Error('invalid estimate anchor')
  const samples = sampleCount(body.sampleCount)
  const supreme = sampleCount(body.supremeCount)
  const growth = sampleCount(body.growthSampleCount)
  if (supreme > samples || (!modelExtrapolation && growth > samples)) throw new Error('invalid estimate support')
  const canEstimate = latest !== null && (modelExtrapolation || latest.day === day)
    && anchor !== null && anchorKind !== null
    && (modelExtrapolation || (supreme > 0 && supreme < samples))
  return { scope: publicScope(scope), asOfDay: day, latestPowerAt: latest?.value ?? null,
    anchorAt: anchor?.value ?? null, anchorKind, sampleCount: samples, supremeCount: supreme, growthSampleCount: growth,
    today: decodeLine(body.today, day, canEstimate), nextMonth: decodeLine(body.nextMonth, nextMonth, canEstimate),
    assumptions: typeof body.assumptions === 'string' ? body.assumptions.slice(0, 320) : null }
}

export function createSupremeLinesService(options: { version: () => string; calculate: (scope: SupremeScope, now: Date) => Promise<unknown> }) {
  const cache = new TtlCache<GuildSupremeLinesData>(60_000)
  let active = 0
  return {
    async read(scope: SupremeScope | null, now = new Date()): Promise<GuildSupremeLinesData> {
      if (!scope) return unavailableSupremeLines(now, null, '本跨服的实际合服范围尚未确认，暂不推算。')
      const version = JSON.stringify([shanghaiDay(now), options.version(), scope])
      try {
        return await cache.getOrLoad(String(scope.id), version, async () => {
          if (active >= 2) throw new Error('estimate capacity reached')
          active += 1
          try { return decodeSupremeLines(await options.calculate(scope, now), scope, now) }
          finally { active -= 1 }
        })
      } catch {
        return unavailableSupremeLines(now, scope, '暂未取得可核验的计算结果，请稍后重试。')
      }
    },
  }
}

export function createSupremeLinesRunner(options: { pythonCommand: string; scriptPath: string; dbPath: string }) {
  return async (scope: SupremeScope, now: Date): Promise<unknown> => {
    const { stdout } = await execFileAsync(options.pythonCommand, ['-B', options.scriptPath, '--db-path', options.dbPath,
      '--as-of', now.toISOString().replace(/Z$/, '+00:00'), '--scope-json', JSON.stringify(scope)],
    { timeout: 15_000, maxBuffer: 48 * 1024, windowsHide: true, encoding: 'utf8',
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' } })
    return JSON.parse(stdout)
  }
}
