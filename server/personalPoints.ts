import { createHash, randomUUID } from 'node:crypto'
import type { MemberSearchFilters } from '../src/localData/memberSearchFilters.ts'
import type { DatabaseSync } from 'node:sqlite'

export interface PointsAccount {
  identityId: number
  bound: boolean
  unlimited: boolean
}

const AD_REWARD = 5
const AD_LIMIT = 5
const AD_TIMEOUT_MS = 15 * 60_000
const BEIJING_OFFSET_MS = 8 * 60 * 60_000
const REPEAT_WINDOW_MS = 5 * 60_000

// Public WeChat placement for this project. An explicitly empty override disables it.
export function rewardedAdUnitId(env: NodeJS.ProcessEnv) {
  const defaultUnit = env.NODE_ENV === 'production' ? 'adunit-1efad9dd333aee73' : ''
  return (env.WENDINGTAI_MINI_REWARDED_AD_UNIT_ID ?? defaultUnit).trim()
}

// UI order, sorting, pagination and search result tabs do not change the search.
export function searchActivity(query: string, filters: MemberSearchFilters = {}) {
  const decimal = (s: string) => {
    const [whole, fraction = ''] = s.split('.')
    const tail = fraction.replace(/0+$/, '')
    return whole.replace(/^0+(?=\d)/, '') + (tail ? `.${tail}` : '')
  }
  const conditions = (filters.conditions ?? []).map(({ field, op, value, max }) =>
    JSON.stringify([field, op, decimal(value), op === 'between' && max ? decimal(max) : null]))
  const criteria = [query.trim().toLowerCase(), [...(filters.servers ?? [])].sort((a, b) => a - b),
    [...(filters.unions ?? [])].sort(), [...new Set(conditions)].sort()]
  return `search:${createHash('sha256').update(JSON.stringify(criteria)).digest('hex')}`
}

export class PersonalPoints {
  private readonly db: DatabaseSync
  private readonly now: () => number

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.db = db
    this.now = now
    db.exec(`
      CREATE TABLE IF NOT EXISTS mini_point_spends (
        identity_id INTEGER NOT NULL,
        day TEXT NOT NULL,
        activity TEXT NOT NULL,
        visit TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT 0,
        cost INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (identity_id, day, activity, visit)
      );
      CREATE TABLE IF NOT EXISTS mini_point_ads (
        identity_id INTEGER NOT NULL,
        day TEXT NOT NULL,
        attempt TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        completed INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (identity_id, day, attempt)
      );
      CREATE UNIQUE INDEX IF NOT EXISTS mini_point_one_pending_ad
        ON mini_point_ads(identity_id, day) WHERE completed = 0;
    `)
    const columns = (db.prepare('PRAGMA table_info(mini_point_spends)').all() as Array<{ name: string }>).map(row => row.name)
    if (!columns.includes('created_at')) db.exec('ALTER TABLE mini_point_spends ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0')
    if (!columns.includes('cost')) db.exec('ALTER TABLE mini_point_spends ADD COLUMN cost INTEGER NOT NULL DEFAULT 1')
  }

  private day(now: number) {
    return new Date(now + BEIJING_OFFSET_MS).toISOString().slice(0, 10)
  }

  private transaction<T>(change: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = change()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  status(account: PointsAccount, day = this.day(this.now())) {
    const row = this.db.prepare(`
      SELECT
        (SELECT COALESCE(SUM(cost), 0) FROM mini_point_spends WHERE identity_id = ? AND day = ?) AS spent,
        (SELECT COUNT(*) FROM mini_point_ads WHERE identity_id = ? AND day = ? AND completed = 1) AS ads
    `).get(account.identityId, day, account.identityId, day) as { spent: number; ads: number }
    const base = account.bound ? 5 : 3
    return {
      day, base, spent: row.spent, adClaims: row.ads, adLimit: AD_LIMIT, adReward: AD_REWARD,
      unlimited: account.unlimited,
      remaining: Math.max(0, base + row.ads * AD_REWARD - row.spent),
    }
  }

  spend(account: PointsAccount, activity: string, visit: string) {
    if (account.unlimited) return { kind: 'free' } as const
    return this.transaction(() => {
      const now = this.now()
      const day = this.day(now)
      // Use the server's last paid timestamp, never a client-generated page ID.
      // Check both day buckets across midnight without carrying yesterday's spend forward.
      const recent = this.db.prepare(`
        SELECT 1 FROM mini_point_spends
        WHERE identity_id = ? AND day IN (?, ?) AND activity = ?
          AND created_at > ? AND created_at <= ? LIMIT 1
      `).get(account.identityId, day, this.day(now - REPEAT_WINDOW_MS), activity, now - REPEAT_WINDOW_MS, now)
      if (recent) return { kind: 'free' } as const
      const points = this.status(account, day)
      if (points.remaining === 0) return { kind: 'exhausted', points } as const
      this.db.prepare(`
        INSERT INTO mini_point_spends (identity_id, day, activity, visit, created_at, cost) VALUES (?, ?, ?, ?, ?, 1)
        ON CONFLICT(identity_id, day, activity, visit) DO UPDATE SET created_at = excluded.created_at, cost = cost + 1
      `).run(account.identityId, day, activity, visit, now)
      return { kind: 'charged', remaining: points.remaining - 1 } as const
    })
  }

  startAd(account: PointsAccount) {
    if (account.unlimited) return null
    const now = this.now()
    const day = this.day(now)
    return this.transaction(() => {
      if (this.status(account, day).adClaims >= AD_LIMIT) return null
      this.db.prepare('DELETE FROM mini_point_ads WHERE identity_id = ? AND day <= ? AND completed = 0')
        .run(account.identityId, day)
      const attempt = randomUUID()
      this.db.prepare('INSERT INTO mini_point_ads (identity_id, day, attempt, started_at) VALUES (?, ?, ?, ?)')
        .run(account.identityId, day, attempt, now)
      return attempt
    })
  }

  completeAd(account: PointsAccount, attempt: string) {
    if (account.unlimited) return false
    const now = this.now()
    const day = this.day(now)
    return this.transaction(() => {
      const row = this.db.prepare(`
        SELECT started_at, completed FROM mini_point_ads WHERE identity_id = ? AND day = ? AND attempt = ?
      `).get(account.identityId, day, attempt) as { started_at: number; completed: number } | undefined
      if (!row) return false
      if (row.completed === 1) return true
      if (now - row.started_at >= AD_TIMEOUT_MS || this.status(account, day).adClaims >= AD_LIMIT) return false
      this.db.prepare('UPDATE mini_point_ads SET completed = 1 WHERE identity_id = ? AND day = ? AND attempt = ?')
        .run(account.identityId, day, attempt)
      return true
    })
  }
}
