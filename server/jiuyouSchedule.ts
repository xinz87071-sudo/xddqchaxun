export type JiuyouScheduleConfig = {
  enabled: boolean
  discoveryDay: number
  discoveryTime: string
  collectionWeekdays: number[]
  collectionTime: string
  disabledAccounts: string[]
  primaryAccounts: Record<string, string>
  refreshLogin: boolean
}

export const DEFAULT_JIUYOU_SCHEDULE: JiuyouScheduleConfig = {
  enabled: false,
  discoveryDay: 5,
  discoveryTime: '10:00',
  collectionWeekdays: [6],
  collectionTime: '21:30',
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
    enabled: value.enabled === true,
    discoveryDay: Number.isInteger(value.discoveryDay) ? Number(value.discoveryDay) : DEFAULT_JIUYOU_SCHEDULE.discoveryDay,
    discoveryTime: time('discoveryTime', DEFAULT_JIUYOU_SCHEDULE.discoveryTime),
    collectionWeekdays: [...new Set(weekdays)],
    collectionTime: time('collectionTime', DEFAULT_JIUYOU_SCHEDULE.collectionTime),
    disabledAccounts: [...new Set(list('disabledAccounts'))],
    primaryAccounts: primary,
    refreshLogin: value.refreshLogin === true,
  }
}

export function validateJiuyouSchedule(config: JiuyouScheduleConfig, knownAccountIds: Set<string>, knownScopeKeys: Set<string>) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(config.discoveryTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(config.collectionTime)) {
    throw new Error('采集时间必须是 HH:mm')
  }
  if (!Number.isInteger(config.discoveryDay) || config.discoveryDay < 1 || config.discoveryDay > 28) {
    throw new Error('发现日必须在 1-28 之间')
  }
  if (!config.collectionWeekdays.length || config.collectionWeekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) {
    throw new Error('采集星期无效')
  }
  for (const accountId of [...config.disabledAccounts, ...Object.values(config.primaryAccounts)]) {
    if (!knownAccountIds.has(accountId)) throw new Error('只能选择跨服账号池中的账号')
  }
  for (const [scope, accountId] of Object.entries(config.primaryAccounts)) {
    if (!/^\d+:(upper|lower)$/.test(scope)) throw new Error('九幽范围格式无效')
    if (!knownScopeKeys.has(scope)) throw new Error('锁定账号前请先完成该半区发现')
    if (config.disabledAccounts.includes(accountId)) throw new Error('锁定账号不能同时被禁用')
  }
  return config
}
