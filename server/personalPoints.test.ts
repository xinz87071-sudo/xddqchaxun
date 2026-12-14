import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { PersonalPoints, rewardedAdUnitId, searchActivity, type PointsAccount } from './personalPoints.ts'

describe('shared daily personal points', () => {
  const guest: PointsAccount = { identityId: 7, bound: false, unlimited: false }
  const linked = { ...guest, bound: true }

  it('shares usage after binding, deduplicates a visit and resets at Beijing midnight', () => {
    let time = Date.parse('2026-12-10T15:59:59Z')
    const points = new PersonalPoints(new DatabaseSync(':memory:'), () => time)
    expect(points.status(guest).remaining).toBe(3)
    expect(points.spend(guest, 'rankings', 'first-visit')).toEqual({ kind: 'charged', remaining: 2 })
    expect(points.spend(linked, 'rankings', 'website-visit').kind).toBe('free')
    expect(points.status(linked).remaining).toBe(4)
    expect(points.spend(linked, 'jiuyou', 'first-visit').kind).toBe('charged')
    expect(points.status(linked).remaining).toBe(3)
    time += 1000
    expect(points.status(linked)).toMatchObject({ day: '2026-12-11', remaining: 5 })
    expect(points.spend(linked, 'jiuyou', 'next-day-visit').kind).toBe('free')
    expect(points.status(linked).remaining).toBe(5)
  })

  it('allows repeats at zero and never charges an unlimited user', () => {
    const points = new PersonalPoints(new DatabaseSync(':memory:'))
    for (let i = 0; i < 3; i++) expect(points.spend(guest, `guild:1:${i}`, `visit-${i}`).kind).toBe('charged')
    expect(points.spend(guest, 'guild:1:3', 'visit-3')).toMatchObject({ kind: 'exhausted', points: { remaining: 0 } })
    expect(points.spend(guest, 'guild:1:0', 'reopened-on-web').kind).toBe('free')
    expect(points.spend({ ...guest, unlimited: true }, 'guild:1:4', 'visit-4').kind).toBe('free')
    expect(points.status(guest).remaining).toBe(0)
    expect(points.status({ ...guest, identityId: 8 }).remaining).toBe(3)
  })

  it('deduplicates by account and content for exactly five minutes, without extending on reads', () => {
    let time = Date.parse('2026-12-10T10:00:00Z')
    const points = new PersonalPoints(new DatabaseSync(':memory:'), () => time)
    expect(points.spend(linked, 'guild:1:2', 'mini').kind).toBe('charged')
    expect(points.spend(linked, 'guild:1:3', 'mini').kind).toBe('charged')
    expect(points.spend({ ...linked, identityId: 8 }, 'guild:1:2', 'mini').kind).toBe('charged')
    time += 299_999
    expect(points.spend(linked, 'guild:1:2', 'website').kind).toBe('free')
    time++
    expect(points.spend(linked, 'guild:1:2', 'mini')).toEqual({ kind: 'charged', remaining: 2 })
    expect(points.spend(linked, 'guild:1:2', 'new-page').kind).toBe('free')
    expect(points.status(linked).spent).toBe(3)
  })

  it('matches equivalent searches across clients, but not different conditions', () => {
    const a = searchActivity(' TEST ', { servers: [2, 1], unions: ['8', '7'], sort: 'power', conditions: [
      { op: 'gte', field: 'power', value: '01.0' }, { field: 'level', op: 'lt', value: '20' },
    ] })
    const b = searchActivity('test', { servers: [1, 2], unions: ['7', '8'], conditions: [
      { field: 'level', op: 'lt', value: '20' }, { field: 'power', op: 'gte', value: '1' },
    ] })
    expect(a).toBe(b)
    expect(searchActivity('test', { servers: [1] })).not.toBe(a)
    expect(searchActivity('test', {})).toBe(searchActivity('TEST'))
  })

  it('uses the project placement only in production and supports explicit override or opt-out', () => {
    expect(rewardedAdUnitId({ NODE_ENV: 'production' })).toBe('adunit-1efad9dd333aee73')
    expect(rewardedAdUnitId({ NODE_ENV: 'production', WENDINGTAI_MINI_REWARDED_AD_UNIT_ID: '' })).toBe('')
    expect(rewardedAdUnitId({ NODE_ENV: 'test' })).toBe('')
    expect(rewardedAdUnitId({ WENDINGTAI_MINI_REWARDED_AD_UNIT_ID: ' adunit-fixture ' })).toBe('adunit-fixture')
  })

  it('grants five points per distinct ad, caps awards, and validates identity and day', () => {
    let time = Date.parse('2026-12-10T10:00:00Z')
    const points = new PersonalPoints(new DatabaseSync(':memory:'), () => time)
    const first = points.startAd(guest)!
    expect(points.completeAd({ ...guest, identityId: 8 }, first)).toBe(false)
    expect(points.completeAd(guest, first)).toBe(true)
    expect(points.completeAd(guest, first)).toBe(true)
    for (let i = 0; i < 4; i++) expect(points.completeAd(guest, points.startAd(guest)!)).toBe(true)
    expect(points.status(guest)).toMatchObject({ remaining: 28, adClaims: 5 })
    expect(points.startAd(guest)).toBeNull()
    time += 86400000
    expect(points.completeAd(guest, first)).toBe(false)
    expect(points.status(guest).remaining).toBe(3)
  })
})
