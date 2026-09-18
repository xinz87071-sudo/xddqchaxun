export interface RealmStageDefinition {
  label: string
  minLevel: number
  maxLevel: number
}

export interface MajorRealmDefinition {
  key: string
  label: string
  minLevel: number
  maxLevel: number
  stages: readonly RealmStageDefinition[]
}

export const REALM_FILTER_ALL = 'all' as const

export const MAJOR_REALMS = [
  {
    key: 'qi-refining',
    label: '炼气',
    minLevel: 1,
    maxLevel: 15,
    stages: [
      { label: '前期', minLevel: 1, maxLevel: 5 },
      { label: '中期', minLevel: 6, maxLevel: 10 },
      { label: '后期', minLevel: 11, maxLevel: 15 },
    ],
  },
  {
    key: 'foundation',
    label: '筑基',
    minLevel: 16,
    maxLevel: 35,
    stages: [
      { label: '前期', minLevel: 16, maxLevel: 22 },
      { label: '中期', minLevel: 23, maxLevel: 28 },
      { label: '后期', minLevel: 29, maxLevel: 35 },
    ],
  },
  {
    key: 'golden-core',
    label: '金丹',
    minLevel: 36,
    maxLevel: 55,
    stages: [
      { label: '前期', minLevel: 36, maxLevel: 42 },
      { label: '中期', minLevel: 43, maxLevel: 49 },
      { label: '后期', minLevel: 50, maxLevel: 55 },
    ],
  },
  {
    key: 'nascent-soul',
    label: '元婴',
    minLevel: 56,
    maxLevel: 95,
    stages: [
      { label: '前期', minLevel: 56, maxLevel: 69 },
      { label: '中期', minLevel: 70, maxLevel: 83 },
      { label: '后期', minLevel: 84, maxLevel: 95 },
    ],
  },
  {
    key: 'spirit-transformation',
    label: '化神',
    minLevel: 96,
    maxLevel: 155,
    stages: [
      { label: '前期', minLevel: 96, maxLevel: 115 },
      { label: '中期', minLevel: 116, maxLevel: 135 },
      { label: '后期', minLevel: 136, maxLevel: 155 },
    ],
  },
  {
    key: 'void-refining',
    label: '炼虚',
    minLevel: 156,
    maxLevel: 235,
    stages: [
      { label: '前期', minLevel: 156, maxLevel: 182 },
      { label: '中期', minLevel: 183, maxLevel: 209 },
      { label: '后期', minLevel: 210, maxLevel: 235 },
    ],
  },
  {
    key: 'body-integration',
    label: '合体',
    minLevel: 236,
    maxLevel: 335,
    stages: [
      { label: '前期', minLevel: 236, maxLevel: 269 },
      { label: '中期', minLevel: 270, maxLevel: 303 },
      { label: '后期', minLevel: 304, maxLevel: 335 },
    ],
  },
  {
    key: 'mahayana',
    label: '大乘',
    minLevel: 336,
    maxLevel: 455,
    stages: [
      { label: '前期', minLevel: 336, maxLevel: 375 },
      { label: '中期', minLevel: 376, maxLevel: 415 },
      { label: '后期', minLevel: 416, maxLevel: 455 },
    ],
  },
  {
    key: 'true-immortal',
    label: '真仙',
    minLevel: 456,
    maxLevel: 595,
    stages: [
      { label: '前期', minLevel: 456, maxLevel: 502 },
      { label: '中期', minLevel: 503, maxLevel: 548 },
      { label: '后期', minLevel: 549, maxLevel: 595 },
    ],
  },
  {
    key: 'heaven-immortal',
    label: '天仙',
    minLevel: 596,
    maxLevel: 755,
    stages: [
      { label: '前期', minLevel: 596, maxLevel: 649 },
      { label: '中期', minLevel: 650, maxLevel: 703 },
      { label: '后期', minLevel: 704, maxLevel: 755 },
    ],
  },
  {
    key: 'mystic-immortal',
    label: '玄仙',
    minLevel: 756,
    maxLevel: 935,
    stages: [
      { label: '前期', minLevel: 756, maxLevel: 815 },
      { label: '中期', minLevel: 816, maxLevel: 875 },
      { label: '后期', minLevel: 876, maxLevel: 935 },
    ],
  },
  {
    key: 'golden-immortal',
    label: '金仙',
    minLevel: 936,
    maxLevel: 1200,
    stages: [
      { label: '前期', minLevel: 936, maxLevel: 1000 },
      { label: '中期', minLevel: 1001, maxLevel: 1100 },
      { label: '后期', minLevel: 1101, maxLevel: 1200 },
    ],
  },
  {
    key: 'immortal-lord',
    label: '仙君',
    minLevel: 1201,
    maxLevel: 1500,
    stages: [
      { label: '前期', minLevel: 1201, maxLevel: 1300 },
      { label: '中期', minLevel: 1301, maxLevel: 1400 },
      { label: '后期', minLevel: 1401, maxLevel: 1500 },
    ],
  },
  {
    key: 'immortal-king',
    label: '仙王',
    minLevel: 1501,
    maxLevel: 1800,
    stages: [
      { label: '前期', minLevel: 1501, maxLevel: 1600 },
      { label: '中期', minLevel: 1601, maxLevel: 1700 },
      { label: '后期', minLevel: 1701, maxLevel: 1800 },
    ],
  },
  {
    key: 'immortal-emperor',
    label: '仙帝',
    minLevel: 1801,
    maxLevel: 2099,
    stages: [
      { label: '前期', minLevel: 1801, maxLevel: 1900 },
      { label: '中期', minLevel: 1901, maxLevel: 2000 },
      { label: '后期', minLevel: 2001, maxLevel: 2099 },
    ],
  },
  {
    key: 'immortal-venerable',
    label: '仙尊',
    minLevel: 2100,
    maxLevel: 2550,
    stages: [
      { label: '前期', minLevel: 2100, maxLevel: 2250 },
      { label: '中期', minLevel: 2251, maxLevel: 2400 },
      { label: '后期', minLevel: 2401, maxLevel: 2550 },
    ],
  },
  {
    key: 'half-god',
    label: '半神',
    minLevel: 2551,
    maxLevel: 3000,
    stages: [
      { label: '前期', minLevel: 2551, maxLevel: 2700 },
      { label: '中期', minLevel: 2701, maxLevel: 2850 },
      { label: '后期', minLevel: 2851, maxLevel: 3000 },
    ],
  },
  {
    key: 'divine-lord',
    label: '神君',
    minLevel: 3001,
    maxLevel: 3500,
    stages: [
      { label: '入道', minLevel: 3001, maxLevel: 3150 },
      { label: '巅峰', minLevel: 3151, maxLevel: 3300 },
      { label: '大圆满', minLevel: 3301, maxLevel: 3500 },
    ],
  },
  {
    key: 'divine-venerable',
    label: '神尊',
    minLevel: 3501,
    maxLevel: Number.POSITIVE_INFINITY,
    stages: [],
  },
] as const satisfies readonly MajorRealmDefinition[]

export type MajorRealmKey = typeof MAJOR_REALMS[number]['key']
export type RealmFilterKey = typeof REALM_FILTER_ALL | MajorRealmKey

const MAJOR_REALM_KEYS = new Set<string>(MAJOR_REALMS.map((realm) => realm.key))

export function parseRealmFilterKey(value: string | null | undefined): RealmFilterKey {
  return value && MAJOR_REALM_KEYS.has(value)
    ? value as MajorRealmKey
    : REALM_FILTER_ALL
}

export function getMajorRealmDefinition(key: MajorRealmKey) {
  return MAJOR_REALMS.find((realm) => realm.key === key)!
}

export function getRealmForLevel(level: number | string | null | undefined) {
  const parsed = Math.trunc(Number(level))
  if (!Number.isFinite(parsed)) return null
  const majorRealm = MAJOR_REALMS.find((realm) => parsed >= realm.minLevel && parsed <= realm.maxLevel)
  if (!majorRealm) return null
  const stage = majorRealm.stages.find((item) => parsed >= item.minLevel && parsed <= item.maxLevel)
  if (!stage) {
    return {
      key: majorRealm.key,
      majorLabel: majorRealm.label,
      stageLabel: null,
      displayName: majorRealm.label,
      minLevel: majorRealm.minLevel,
      maxLevel: majorRealm.maxLevel,
      stageMinLevel: null,
      stageMaxLevel: null,
    }
  }
  return {
    key: majorRealm.key,
    majorLabel: majorRealm.label,
    stageLabel: stage.label,
    displayName: `${majorRealm.label}·${stage.label}`,
    minLevel: majorRealm.minLevel,
    maxLevel: majorRealm.maxLevel,
    stageMinLevel: stage.minLevel,
    stageMaxLevel: stage.maxLevel,
  }
}
