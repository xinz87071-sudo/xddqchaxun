import { JIUYOU_ZONE_COUNT } from '../shared/jiuyouMapping.ts'

export type JiuyouScheduleMode = 'legacy' | 'manual'

export type JiuyouScheduleConfig = {
  /** Legacy mode discovers scopes first; manual mode uses the configured scope map directly. */
  scheduleMode: JiuyouScheduleMode
  enabled: boolean
  discoveryDay: number
  discoveryTime: string
  collectionWeekdays: number[]
  collectionTime: string
  /** Optional one-shot Beijing local datetime, YYYY-MM-DDTHH:mm. */
  collectionAt: string
  disabledAccounts: string[]
  primaryAccounts: Record<string, string>
  refreshLogin: boolean
}

export const DEFAULT_JIUYOU_SCHEDULE: JiuyouScheduleConfig = {
  scheduleMode: 'legacy',
  enabled: false,
  discoveryDay: 5,
  discoveryTime: '10:00',
  collectionWeekdays: [6],
  collectionTime: '21:30',
  collectionAt: '',
  disabledAccounts: [],
  primaryAccounts: {},
  refreshLogin: false,
}

export function normalizeJiuyouSchedule(input: unknown): JiuyouScheduleConfig {
  const value = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const time = (field: string, fallback: string) => typeof value[field] === 'string' ? value[field] : fallback
  const list = (field: string) => Array.isArray(value[field]) ? value[field].map(String) : []
  const weekdays = Array.isArray(value.collectionWeekdays)
    ? value.collectionWeekdays.map(Number).filter((day) => Number.isInteger(day) && day >= 1 && day <= 7)
    : DEFAULT_JIUYOU_SCHEDULE.collectionWeekdays
  const primary: Record<string, string> = {}
  if (value.primaryAccounts && typeof value.primaryAccounts === 'object') {
    for (const [key, account] of Object.entries(value.primaryAccounts as Record<string, unknown>)) {
      if (String(account).trim()) primary[String(key)] = String(account).trim()
    }
  }
  return {
    scheduleMode: value.scheduleMode === 'manual' ? 'manual' : DEFAULT_JIUYOU_SCHEDULE.scheduleMode,
    enabled: value.enabled === true,
    discoveryDay: Number.isInteger(value.discoveryDay) ? Number(value.discoveryDay) : DEFAULT_JIUYOU_SCHEDULE.discoveryDay,
    discoveryTime: time('discoveryTime', DEFAULT_JIUYOU_SCHEDULE.discoveryTime),
    collectionWeekdays: [...new Set(weekdays)],
    collectionTime: time('collectionTime', DEFAULT_JIUYOU_SCHEDULE.collectionTime),
    collectionAt: time('collectionAt', DEFAULT_JIUYOU_SCHEDULE.collectionAt),
    disabledAccounts: [...new Set(list('disabledAccounts'))],
    primaryAccounts: primary,
    refreshLogin: value.refreshLogin === true,
  }
}

export function isValidJiuyouBeijingDateTime(value: string): boolean {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)$/)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  if (year < 1970 || year > 9999) return false
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  date.setUTCHours(hour, minute, 0, 0)
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day
    && date.getUTCHours() === hour
    && date.getUTCMinutes() === minute
}

export function listManualJiuyouScopeKeys(): string[] {
  const scopes: string[] = []
  for (let zone = 1; zone <= JIUYOU_ZONE_COUNT; zone += 1) {
    scopes.push(`${zone}:upper`, `${zone}:lower`, `${zone}:final`)
  }
  return scopes
}

export function matchesJiuyouAccountQuery(
  fields: {
    accountId?: unknown
    account?: unknown
    mountainName?: unknown
    crossServerName?: unknown
    serverRange?: unknown
  },
  query: string,
): boolean {
  const normalizedQuery = query.trim().toLocaleLowerCase()
  if (!normalizedQuery) return true
  return [fields.accountId, fields.account, fields.mountainName, fields.crossServerName, fields.serverRange]
    .some((value) => String(value ?? '').toLocaleLowerCase().includes(normalizedQuery))
}

export function validateJiuyouSchedule(config: JiuyouScheduleConfig, knownAccountIds: Set<string>, knownScopeKeys: Set<string>) {
  const isManual = config.scheduleMode === 'manual'
  if (!isManual && (!/^([01]\d|2[0-3]):[0-5]\d$/.test(config.discoveryTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(config.collectionTime))) {
    throw new Error('采集时间必须是 HH:mm')
  }
  if (config.collectionAt && !isValidJiuyouBeijingDateTime(config.collectionAt)) {
    throw new Error('采集日期时间必须是有效的北京时间 YYYY-MM-DD HH:mm')
  }
  if (!isManual && (!Number.isInteger(config.discoveryDay) || config.discoveryDay < 1 || config.discoveryDay > 28)) {
    throw new Error('发现日必须在 1-28 之间')
  }
  if (!isManual && (!config.collectionWeekdays.length || config.collectionWeekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7))) {
    throw new Error('采集星期无效')
  }
  if (isManual && config.enabled) {
    if (!config.collectionAt) throw new Error('启用手动计划时必须填写采集日期时间')
    if (!Object.keys(config.primaryAccounts).length) throw new Error('启用手动计划时至少配置一个战区范围账号')
  }
  for (const accountId of [...config.disabledAccounts, ...Object.values(config.primaryAccounts)]) {
    if (!knownAccountIds.has(accountId)) throw new Error('只能选择跨服账号池中的账号')
  }
  for (const [scope, accountId] of Object.entries(config.primaryAccounts)) {
    const scopeMatch = scope.match(/^(\d+):(upper|lower|final)$/)
    const scopeZone = scopeMatch ? Number(scopeMatch[1]) : 0
    if (!scopeMatch || !Number.isInteger(scopeZone) || scopeZone < 1 || scopeZone > JIUYOU_ZONE_COUNT) {
      throw new Error('九幽范围格式无效')
    }
    if (!isManual && !knownScopeKeys.has(scope)) throw new Error('锁定账号前请先完成该半区发现')
    if (config.disabledAccounts.includes(accountId)) throw new Error('锁定账号不能同时被禁用')
  }
  return config
}
