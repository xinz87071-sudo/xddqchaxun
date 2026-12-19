import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { JiuyouCapture } from './jiuyou.ts'
import { week4History } from '../src/features/jiuyouPrediction/week4.ts'
import {
  predictJiuyouNextWeek, resolveJiuyouPredictionSource,
  type JiuyouNextWeekPrediction, type JiuyouPublicForecast,
} from '../src/features/jiuyouPrediction/predict.ts'

function fingerprint(source: JiuyouCapture, captures: JiuyouCapture[]) {
  return createHash('sha256').update(JSON.stringify([
    source.id, source.createdAt, source.publishedAt, source.groups,
    ...(source.weekIndex === 3 ? ['week4-cohorts-v1', ...week4History(source, captures)
      .map(c => [c.id, c.createdAt, c.publishedAt, c.groups])] : []),
  ])).digest('hex')
}

function openForecasts(path: string) {
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE IF NOT EXISTS jiuyou_group_forecasts (
    event_month TEXT NOT NULL, source_week INTEGER NOT NULL, zone INTEGER NOT NULL, half TEXT NOT NULL,
    source_id TEXT NOT NULL, revision TEXT NOT NULL, generated_at TEXT NOT NULL, prediction TEXT NOT NULL,
    PRIMARY KEY (event_month, source_week, zone, half)
  )`)
  return db
}

// Only accept capture references. Recompute from the authoritative store, never trust a browser-supplied roster.
export function publishGroupForecasts(path: string, captures: JiuyouCapture[], ids: string[], generatedAt: string) {
  const published: string[] = []
  const rejected: string[] = []
  const db = openForecasts(path)
  try {
    db.exec('BEGIN IMMEDIATE')
    const put = db.prepare(`INSERT OR REPLACE INTO jiuyou_group_forecasts
      (event_month, source_week, zone, half, source_id, revision, generated_at, prediction)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    for (const id of new Set(ids)) {
      const source = captures.find(c => c.id === id)
      if (!source?.publishedAt || source.half === 'final' || source.status !== 'confirmed'
          || resolveJiuyouPredictionSource(captures, { eventMonth: source.eventMonth, zone: source.zone, half: source.half }).capture?.id !== id) {
        rejected.push(id)
        continue
      }
      let prediction: JiuyouNextWeekPrediction
      try { prediction = predictJiuyouNextWeek(source, undefined, captures) } catch {
        rejected.push(id)
        continue
      }
      put.run(source.eventMonth, source.weekIndex, source.zone, source.half, id, fingerprint(source, captures),
        generatedAt, JSON.stringify(prediction))
      published.push(id)
    }
    db.exec('COMMIT')
    return { published, rejected }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  } finally {
    db.close()
  }
}

export function readGroupForecast(
  path: string, captures: JiuyouCapture[],
  scope: { eventMonth: string; weekIndex: number; zone: number; half: string },
  resolvePath: (id: string) => string | null,
): JiuyouPublicForecast | null {
  if (scope.half === 'final' || scope.weekIndex >= 4) return null
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='jiuyou_group_forecasts'").get()) return null
    const row = db.prepare(`SELECT source_id, revision, generated_at, prediction FROM jiuyou_group_forecasts
      WHERE event_month=? AND source_week=? AND zone=? AND half=?`)
      .get(scope.eventMonth, scope.weekIndex, scope.zone, scope.half)
    if (!row) return null
    const source = captures.filter(c => c.eventMonth === scope.eventMonth && c.weekIndex === scope.weekIndex
      && c.zone === scope.zone && c.half === scope.half && c.publishedAt && c.status === 'confirmed')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))[0]
    if (!source?.hasSettledScores || source.id !== row.source_id || fingerprint(source, captures) !== row.revision) return null
    const p = JSON.parse(String(row.prediction)) as JiuyouNextWeekPrediction
    return {
      eventMonth: p.eventMonth, fromWeek: p.fromWeek, targetWeek: p.targetWeek, zone: p.zone, half: p.half,
      divineGroupCount: p.divineGroupCount, eliteGroupCount: p.eliteGroupCount,
      promotionMode: p.promotionMode, divineOffset: p.divineOffset, generatedAt: String(row.generated_at),
      ...(p.week4Method && { week4Method: p.week4Method }),
      groups: p.groups.map(({ label, tier, members }) => ({
        label, tier,
        members: members.map(({ seed, name, power, source, sourceRank, unionId }) => ({
          seed, name, power, source, sourceRank, guildPath: resolvePath(unionId) || undefined,
        })),
      })),
    }
  } finally {
    db.close()
  }
}
