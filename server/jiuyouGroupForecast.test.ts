import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { cleanWeek1Capture, week4Inputs } from '../src/features/jiuyouPrediction/fixtures.test-support.ts'
import { publishGroupForecasts, readGroupForecast } from './jiuyouGroupForecast.ts'

it('publishes balanced fourth-week cohorts and invalidates when an earlier snapshot changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuyou-week4-'))
  try {
    const db = join(dir, 'test.sqlite')
    const rows = week4Inputs()
    const source = rows[2]
    const read = () => readGroupForecast(db, rows, source, () => null)
    expect(publishGroupForecasts(db, rows, [source.id], '2026-12-19T12:00:00Z').published).toEqual([source.id])
    expect(read()?.week4Method).toBe('cohorts')
    expect(read()?.groups.filter(g => g.tier === 'divine').map(g => g.members.length)).toEqual([12, 12, 12, 12, 12])
    rows[0].groups[0].alliances[0].power = '7'
    expect(read()).toBeNull()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('persists only published forecasts, strips internal data and hides changed or revoked sources', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jiuyou-forecast-'))
  try {
    const db = join(dir, 'test.sqlite')
    const now = '2026-12-07T10:00:00Z'
    const source = { ...cleanWeek1Capture(), publishedAt: now, accountId: 'private' }
    const unpublished = { ...source, zone: 2, id: 'unpublished', publishedAt: null }
    const rows = [source, unpublished]
    const read = () => readGroupForecast(db, rows, source, () => null)
    expect(publishGroupForecasts(db, rows, [unpublished.id, source.id, source.id, 'missing'], now))
      .toEqual({ published: [source.id], rejected: [unpublished.id, 'missing'] })
    const forecast = read()!
    expect(forecast.targetWeek).toBe(2)
    expect(forecast.groups.flatMap(g => g.members)).toHaveLength(132)
    expect(JSON.stringify(forecast)).not.toMatch(/unionId|accountId|private|captureId|leaderName/)
    expect(readGroupForecast(db, rows, { ...source, half: 'upper' }, () => null)).toBeNull()
    source.publishedAt = ''
    expect(read()).toBeNull()
    source.publishedAt = now
    source.groups[0].alliances[0].power = '4000'
    expect(read()).toBeNull()
    expect(readGroupForecast(db, [], source, () => null)).toBeNull()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
