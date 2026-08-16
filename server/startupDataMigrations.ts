import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  applyMemberDailyProjection,
  type MemberDailyProjectionReport,
} from './memberDailyProjection.ts'

const MEMBER_POWER_PROJECTION = {
  migrationId: 'project-member-power-2026-08-16-v1',
  previousDay: '2026-08-14',
  sourceDay: '2026-08-15',
  targetDay: '2026-08-16',
} as const

interface StartupDataMigrationOptions {
  nodeEnv?: string
  historyDbPath?: string
  now?: Date
  log?: (message: string) => void
}

function beijingTimestamp(now: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(now)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}:${values.second}`
}

function defaultHistoryDbPath() {
  const projectRoot = process.env.WENDINGTAI_PROJECT_ROOT
    || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const runtimeRoot = process.env.XDDQ_RUNTIME_ROOT || path.join(projectRoot, 'runtime')
  return process.env.XDDQ_HISTORY_DB || path.join(runtimeRoot, 'data', 'xddq_history.sqlite3')
}

export function runStartupDataMigrations(
  options: StartupDataMigrationOptions = {},
): MemberDailyProjectionReport[] {
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV
  if (nodeEnv !== 'production') return []

  const report = applyMemberDailyProjection({
    dbPath: options.historyDbPath || defaultHistoryDbPath(),
    ...MEMBER_POWER_PROJECTION,
    appliedAt: beijingTimestamp(options.now || new Date()),
  })
  const log = options.log || console.info
  log(`[wendingtai] startup data migration ${JSON.stringify(report)}`)
  return [report]
}
