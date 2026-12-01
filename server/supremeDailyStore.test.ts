import { mkdtempSync, existsSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GuildSupremeLinesData } from '../shared/supremeLines.ts'
import { createSupremeDailyStore, type SupremeDailyScope } from './supremeDailyStore.ts'

const day = '2026-11-13'
const now = new Date('2026-11-13T01:00:00.000Z')
const later = (milliseconds: number) => new Date(now.getTime() + milliseconds)
const scope = (id = 1): SupremeDailyScope => ({ id, name: `scope-${id}`, mergeSize: 32,
  bid: 10000 + id * 32, eid: 10000 + id * 32 + 31, sourceRegionIds: [id], sequenceKey: 'servers:5:10000' })
const payload = (s = scope()): GuildSupremeLinesData => ({ scope: { id: s.id, name: s.name, mergeSize: s.mergeSize },
  asOfDay: day, latestPowerAt: '2026-11-13T00:00:00Z', anchorAt: '2026-11-01T00:00:00+08:00', anchorKind: 'monthly',
  sampleCount: 2, supremeCount: 1, growthSampleCount: 2,
  today: { targetDate: day, power: '120', range: null, status: 'estimated', message: 'estimated' },
  nextMonth: { targetDate: '2026-12-01', power: '150', range: null, status: 'estimated', message: 'estimated' }, assumptions: 'daily',
  model: { method: 'shared_segments_v1', segment: [1, 104], flags: ['local'], balancedError: 0.1, localSampleCount: 2, anchorBackcastCount: 0 } })

describe('Supreme daily store', () => {
  let root: string
  let file: string
  beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'supreme-daily-')); file = path.join(root, 'data', 'supreme_daily.sqlite3') })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('reads a missing database without creating its file or parent', () => {
    const store = createSupremeDailyStore({ file })
    expect(store.read(day, scope(), now)).toBeNull()
    expect(store.readPreviousDay(scope(), now)).toBeNull()
    expect(store.recalculationStatus(day, now)).toEqual({ day, status: 'idle', startedAt: null, finishedAt: null })
    expect(existsSync(path.dirname(file))).toBe(false)
  })

  it('excludes overlapping manual and scheduled calculations in both directions', () => {
    const a = createSupremeDailyStore({ file })
    const b = createSupremeDailyStore({ file })
    const scheduled = a.claim(day, now)
    if (scheduled.status !== 'claimed') throw new Error('scheduled claim failed')
    expect(b.claimRecalculation(day, now)).toEqual({ status: 'busy' })
    expect(b.recalculationStatus(day, now)).toMatchObject({ status: 'running' })
    a.fail(day, scheduled.token)
    const manual = b.claimRecalculation(day, later(1))
    if (manual.status !== 'claimed') throw new Error('manual claim failed')
    expect(a.claim(day, later(2))).toEqual({ status: 'busy' })
    expect(a.claimRecalculation(day, later(2))).toEqual({ status: 'busy' })
    expect(a.recalculationStatus(day, later(2))).toEqual({
      day, status: 'running', startedAt: later(1).toISOString(), finishedAt: null,
    })
    expect(b.publishRecalculation(day, manual.token, later(3), [{ scope: scope(), payload: payload() }])).toBe(true)
    expect(a.read(day, scope(), later(3))).toEqual(payload())
    expect(a.claim(day, later(4))).toEqual({ status: 'complete' })
    expect(a.recalculationStatus(day, later(4))).toEqual({
      day, status: 'complete', startedAt: later(1).toISOString(), finishedAt: later(3).toISOString(),
    })
  })

  it('keeps the published batch visible through manual recalculation and failure, then replaces it as a whole', () => {
    const store = createSupremeDailyStore({ file })
    const original = store.claim(day, now)
    if (original.status !== 'claimed') throw new Error('initial claim failed')
    expect(store.publish(day, original.token, now, [
      { scope: scope(), payload: payload() }, { scope: scope(2), payload: payload(scope(2)) },
    ])).toBe(true)
    const first = store.claimRecalculation(day, later(1))
    if (first.status !== 'claimed') throw new Error('manual claim failed')
    expect(store.read(day, scope(), later(2))).toEqual(payload())
    expect(store.claim(day, later(2))).toEqual({ status: 'busy' })
    store.failRecalculation(day, first.token, later(2))
    expect(store.recalculationStatus(day, later(2))).toEqual({
      day, status: 'failed', startedAt: later(1).toISOString(), finishedAt: later(2).toISOString(),
    })
    expect(store.read(day, scope(), later(2))).toEqual(payload())
    expect(store.read(day, scope(2), later(2))).toEqual(payload(scope(2)))
    const retry = store.claimRecalculation(day, later(3))
    if (retry.status !== 'claimed') throw new Error('retry failed')
    const updated = { ...payload(), today: { ...payload().today, power: '140' } }
    expect(store.publishRecalculation(day, retry.token, later(4), [{ scope: scope(), payload: updated }])).toBe(true)
    expect(store.read(day, scope(), later(4))).toEqual(updated)
    expect(store.read(day, scope(2), later(4))).toBeNull()
  })

  it('rolls back manual replacement when a later row insert fails', () => {
    const store = createSupremeDailyStore({ file })
    const original = store.claim(day, now)
    if (original.status !== 'claimed') throw new Error('initial claim failed')
    expect(store.publish(day, original.token, now, [{ scope: scope(), payload: payload() }])).toBe(true)
    const manual = store.claimRecalculation(day, later(1))
    if (manual.status !== 'claimed') throw new Error('manual claim failed')
    const db = new DatabaseSync(file)
    try {
      db.exec("create trigger fail_manual_second before insert on results when NEW.scope_id=2 begin select raise(ABORT, 'fixture failure'); end")
      const updated = { ...payload(), today: { ...payload().today, power: '144' } }
      expect(store.publishRecalculation(day, manual.token, later(2), [
        { scope: scope(), payload: updated }, { scope: scope(2), payload: payload(scope(2)) },
      ])).toBe(false)
      expect(store.read(day, scope(), later(2))).toEqual(payload())
      expect(store.read(day, scope(2), later(2))).toBeNull()
    } finally { db.close() }
  })

  it('fences expired manual owners and rejects publication across Shanghai midnight', () => {
    const store = createSupremeDailyStore({ file })
    const first = store.claimRecalculation(day, now, 10)
    if (first.status !== 'claimed') throw new Error('manual claim failed')
    const rows = [{ scope: scope(), payload: payload() }]
    expect(store.recalculationStatus(day, later(10))).toEqual({
      day, status: 'failed', startedAt: now.toISOString(), finishedAt: later(10).toISOString(),
    })
    expect(store.publishRecalculation(day, first.token, later(10), rows)).toBe(false)
    const retry = store.claimRecalculation(day, later(10), 10)
    if (retry.status !== 'claimed') throw new Error('retry failed')
    store.failRecalculation(day, first.token, later(11))
    expect(store.recalculationStatus(day, later(11))).toMatchObject({ status: 'running' })
    expect(store.publishRecalculation(day, first.token, later(11), rows)).toBe(false)
    expect(store.publishRecalculation(day, retry.token, later(11), rows)).toBe(true)
    const beforeMidnight = new Date('2026-11-13T15:59:59Z')
    const midnight = new Date('2026-11-13T16:00:00Z')
    const last = store.claimRecalculation(day, beforeMidnight)
    if (last.status !== 'claimed') throw new Error('last claim failed')
    expect(store.publishRecalculation(day, last.token, midnight, rows)).toBe(false)
    expect(store.readPreviousDay(scope(), midnight)).toEqual(payload())
    expect(() => store.claimRecalculation(day, midnight)).toThrow(RangeError)
  })

  it('does not rewrite any previous day during the first manual publication for a new day', () => {
    const store = createSupremeDailyStore({ file })
    const original = store.claim(day, now)
    if (original.status !== 'claimed') throw new Error('original claim failed')
    expect(store.publish(day, original.token, now, [{ scope: scope(), payload: payload() }])).toBe(true)
    const nextDay = '2026-11-14'
    const nextNow = new Date('2026-11-13T16:01:00Z')
    const manual = store.claimRecalculation(nextDay, nextNow)
    if (manual.status !== 'claimed') throw new Error('manual claim failed')
    const next = { ...payload(), asOfDay: nextDay, today: { ...payload().today, targetDate: nextDay, power: '130' } }
    expect(store.publishRecalculation(nextDay, manual.token, nextNow, [{ scope: scope(), payload: next }])).toBe(true)
    expect(store.read(nextDay, scope(), nextNow)).toEqual(next)
    expect(store.readPreviousDay(scope(), nextNow)).toEqual(payload())
  })

  it('reads only yesterday through the explicit fallback without rewriting saved dates or bytes', () => {
    const store = createSupremeDailyStore({ file })
    const claim = store.claim(day, now)
    if (claim.status !== 'claimed') throw new Error('claim failed')
    expect(store.publish(day, claim.token, now, [{ scope: scope(), payload: payload() }])).toBe(true)
    const bytes = readFileSync(file)
    const nextDay = new Date('2026-11-13T16:00:00Z')
    expect(store.readPreviousDay(scope(), nextDay)).toEqual(payload())
    expect(store.read(day, scope(), nextDay)).toBeNull()
    expect(store.readPreviousDay(scope(), now)).toBeNull()
    expect(store.readPreviousDay(scope(), new Date('2026-11-14T16:00:00Z'))).toBeNull()
    expect(store.readPreviousDay({ ...scope(), sequenceKey: 'changed' }, nextDay)).toBeNull()
    expect(store.readPreviousDay({ ...scope(), bid: 10033, eid: 10064 }, nextDay)).toBeNull()
    expect(store.readPreviousDay(scope(), new Date(NaN))).toBeNull()
    expect(readFileSync(file)).toEqual(bytes)
  })

  it('publishes one complete daily batch and preserves its first successful result', () => {
    const store = createSupremeDailyStore({ file })
    const claim = store.claim(day, now)
    expect(claim.status).toBe('claimed')
    if (claim.status !== 'claimed') throw new Error('claim failed')
    expect(store.read(day, scope(), now)).toBeNull()
    expect(store.publish(day, claim.token, now, [{ scope: scope(), payload: payload() }])).toBe(true)
    expect(store.read(day, scope(), now)).toEqual(payload())
    expect(store.claim(day, later(1))).toEqual({ status: 'complete' })
    expect(store.publish(day, claim.token, later(1), [{ scope: scope(), payload: { ...payload(), sampleCount: 99 } }])).toBe(false)
    store.fail(day, claim.token)
    expect(store.read(day, scope(), later(2))).toEqual(payload())
  })

  it('fences expired owners and does not let their failure release a replacement lease', () => {
    const a = createSupremeDailyStore({ file })
    const b = createSupremeDailyStore({ file })
    const first = a.claim(day, now, 10)
    expect(first.status).toBe('claimed')
    if (first.status !== 'claimed') throw new Error('claim failed')
    expect(b.claim(day, later(9), 10)).toEqual({ status: 'busy' })
    expect(a.publish(day, first.token, later(10), [{ scope: scope(), payload: payload() }])).toBe(false)
    const second = b.claim(day, later(10), 10)
    expect(second.status).toBe('claimed')
    if (second.status !== 'claimed') throw new Error('replacement failed')
    expect(second.token).not.toBe(first.token)
    a.fail(day, first.token)
    expect(a.claim(day, later(11), 10)).toEqual({ status: 'busy' })
    expect(a.publish(day, first.token, later(11), [{ scope: scope(), payload: payload() }])).toBe(false)
    expect(b.publish(day, second.token, later(11), [{ scope: scope(), payload: payload() }])).toBe(true)
  })

  it('releases only the failed running token so the same day can retry', () => {
    const store = createSupremeDailyStore({ file })
    const first = store.claim(day, now)
    if (first.status !== 'claimed') throw new Error('claim failed')
    store.fail(day, first.token)
    const retry = store.claim(day, now)
    expect(retry.status).toBe('claimed')
    if (retry.status !== 'claimed') throw new Error('retry failed')
    expect(retry.token).not.toBe(first.token)
  })

  it('never returns a prior day or a result for a different physical scope', () => {
    const store = createSupremeDailyStore({ file })
    const claim = store.claim(day, now)
    if (claim.status !== 'claimed') throw new Error('claim failed')
    expect(store.publish(day, claim.token, now, [{ scope: scope(), payload: payload() }])).toBe(true)
    for (const changed of [{ ...scope(), id: 2 }, { ...scope(), bid: 10033, eid: 10064 },
      { ...scope(), eid: 10062, mergeSize: 31 }, { ...scope(), mergeSize: 16, eid: 10047 },
      { ...scope(), sequenceKey: 'another-sequence' }]) expect(store.read(day, changed, now)).toBeNull()
    expect(store.read('2026-11-12', scope(), now)).toBeNull()
    expect(store.read(day, scope(), new Date('2026-11-13T16:00:00Z'))).toBeNull()
    expect(() => store.claim('2026-11-12', now)).toThrow(RangeError)
    expect(() => store.claim('2026-02-30', now)).toThrow(RangeError)
  })

  it('rejects future generated timestamps and invalid persisted JSON using readonly reads', () => {
    const store = createSupremeDailyStore({ file })
    const claim = store.claim(day, now)
    if (claim.status !== 'claimed') throw new Error('claim failed')
    expect(store.publish(day, claim.token, now, [{ scope: scope(), payload: payload() }])).toBe(true)
    const db = new DatabaseSync(file)
    try {
      db.prepare('update runs set generated_at=? where day=?').run(later(1).toISOString(), day)
      expect(store.read(day, scope(), now)).toBeNull()
      db.prepare('update runs set generated_at=? where day=?').run(now.toISOString(), day)
      db.prepare('update results set payload_json=? where day=?').run('{broken', day)
      expect(store.read(day, scope(), now)).toBeNull()
    } finally { db.close() }
  })

  it('rolls back every row and run status if a later row cannot be inserted', () => {
    const store = createSupremeDailyStore({ file })
    const claim = store.claim(day, now)
    if (claim.status !== 'claimed') throw new Error('claim failed')
    const db = new DatabaseSync(file)
    try {
      db.exec("create trigger fail_second before insert on results when NEW.scope_id=2 begin select raise(ABORT, 'fixture failure'); end")
      expect(store.publish(day, claim.token, now, [{ scope: scope(), payload: payload() }, { scope: scope(2), payload: payload(scope(2)) }])).toBe(false)
      expect(db.prepare('select count(*) as count from results').get()).toEqual({ count: 0 })
      expect(db.prepare('select status from runs where day=?').get(day)).toEqual({ status: 'running' })
      expect(store.read(day, scope(), now)).toBeNull()
    } finally { db.close() }
  })

  it('rejects malformed or duplicate batch rows without publishing a partial daily run', () => {
    const store = createSupremeDailyStore({ file })
    const claim = store.claim(day, now)
    if (claim.status !== 'claimed') throw new Error('claim failed')
    expect(store.publish(day, claim.token, now, [])).toBe(false)
    expect(store.publish(day, claim.token, now, [{ scope: scope(), payload: payload() }, { scope: scope(), payload: payload() }])).toBe(false)
    expect(store.publish(day, claim.token, now, [{ scope: scope(), payload: { ...payload(), asOfDay: '2026-11-12' } }])).toBe(false)
    expect(store.read(day, scope(), now)).toBeNull()
  })

  it('rejects invalid model counts and strips invalid bounded model values', () => {
    const store = createSupremeDailyStore({ file })
    const claim = store.claim(day, now)
    if (claim.status !== 'claimed') throw new Error('claim failed')
    const invalid = { ...payload(), model: { ...payload().model!, localSampleCount: -1 } }
    expect(store.publish(day, claim.token, now, [{ scope: scope(), payload: invalid }])).toBe(false)
    const noisy = { ...payload(), model: { ...payload().model!, segment: [1, 2, 0.5, Infinity],
      flags: ['x'.repeat(400), ...Array.from({ length: 70 }, () => 'ok')], balancedError: Infinity } }
    expect(store.publish(day, claim.token, now, [{ scope: scope(), payload: noisy }])).toBe(true)
    const read = store.read(day, scope(), now)
    expect(read?.model?.segment).toEqual([1, 2])
    expect(read?.model?.flags).toHaveLength(64)
    expect(read?.model?.flags[0]).toHaveLength(320)
    expect(read?.model?.balancedError).toBeNull()
  })

  it('returns no data for invalid clocks without creating a database', () => {
    const store = createSupremeDailyStore({ file })
    expect(store.read(day, scope(), new Date(NaN))).toBeNull()
    expect(store.read(day, scope(), new Date(8.64e15))).toBeNull()
    expect(store.publish(day, 'x', new Date(NaN), [{ scope: scope(), payload: payload() }])).toBe(false)
    expect(existsSync(file)).toBe(false)
  })

  it('strips private fields both when publishing and when reading externally altered payloads', () => {
    const store = createSupremeDailyStore({ file })
    const claim = store.claim(day, now)
    if (claim.status !== 'claimed') throw new Error('claim failed')
    const unsafe = { ...payload(), privateRows: ['private'], model: { ...payload().model!, secret: 'private', flags: ['local', 42] } }
    expect(store.publish(day, claim.token, now, [{ scope: scope(), payload: unsafe as unknown as GuildSupremeLinesData }])).toBe(true)
    expect(store.read(day, scope(), now)).toEqual(payload())
    const db = new DatabaseSync(file)
    try {
      expect(JSON.parse(String(db.prepare('select payload_json from results').get()!.payload_json))).toEqual(payload())
      db.prepare('update results set payload_json=?').run(JSON.stringify(unsafe))
      expect(store.read(day, scope(), now)).toEqual(payload())
    } finally { db.close() }
  })
})
