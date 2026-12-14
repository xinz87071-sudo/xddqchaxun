import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { PersonalPoints, type PointsAccount } from './personalPoints.ts'

describe('shared daily personal points', () => {
  const guest: PointsAccount = { identityId: 7, bound: false, unlimited: false }
  const linked = { ...guest, bound: true }

  it('shares usage after binding, deduplicates a visit and resets at Beijing midnight', () => {
    let time = Date.parse('2026-12-10T15:59:59Z')
    const points = new PersonalPoints(new DatabaseSync(':memory:'), () => time)
    expect(points.status(guest).remaining).toBe(3)
    expect(points.spend(guest, 'rankings', 'first-visit')).toBe(true)
    expect(points.spend(linked, 'rankings', 'first-visit')).toBe(true)
    expect(points.status(linked).remaining).toBe(4)
    expect(points.spend(linked, 'jiuyou', 'first-visit')).toBe(true)
    expect(points.status(linked).remaining).toBe(3)
    time += 1000
    expect(points.status(linked)).toMatchObject({ day: '2026-12-11', remaining: 5 })
  })

  it('exhausts atomically and allows a member without charging', () => {
    const points = new PersonalPoints(new DatabaseSync(':memory:'))
    for (let i = 0; i < 3; i++) expect(points.spend(guest, 'guild', `visit-${i}`)).toBe(true)
    expect(points.spend(guest, 'guild', 'visit-3')).toBe(false)
    expect(points.spend(guest, 'guild', 'visit-0')).toBe(true)
    expect(points.spend({ ...guest, unlimited: true }, 'guild', 'visit-4')).toBe(true)
    expect(points.status(guest).remaining).toBe(0)
    expect(points.status({ ...guest, identityId: 8 }).remaining).toBe(3)
  })

  it('limits a read grant to its activity and a thirty-minute visit', () => {
    let time = Date.parse('2026-12-10T10:00:00Z')
    const points = new PersonalPoints(new DatabaseSync(':memory:'), () => time)
    expect(points.hasVisit(guest, 'guild:1:2', 'first-visit')).toBe(false)
    points.spend(guest, 'guild:1:2', 'first-visit')
    expect(points.hasVisit(guest, 'guild:1:2', 'first-visit')).toBe(true)
    expect(points.hasVisit(guest, 'guild:1:3', 'first-visit')).toBe(false)
    time += 30 * 60_000
    expect(points.hasVisit(guest, 'guild:1:2', 'first-visit')).toBe(false)
    expect(points.spend(guest, 'guild:1:2', 'first-visit')).toBe(true)
    expect(points.status(guest).spent).toBe(2)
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
