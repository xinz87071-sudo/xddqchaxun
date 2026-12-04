import type { OwnGuildTrendBonusRow, OwnGuildTrendPowerRow } from '../localData/types'
import { comparePower } from '../utils/format'
import { compareAttributeTrendValues, readAttributeTrendValue, type AttributeTrendColumnKey } from './attributeTrendColumns'

export type TrendView = 'power' | 'bonus'
export type TrendSortDirection = 'asc' | 'desc' | null
export type PowerTrendDisplayMode = 'percent' | 'power'

export type PowerTrendSortKey =
  | 'maxPower'
  | 'minPower'
  | 'powerDelta'
  | 'powerDeltaPercent'
  | 'maxLevel'
  | 'minLevel'
  | 'levelDelta'

export type BonusTrendSortKey =
  | 'currentDamageBuff'
  | 'currentDamageReduction'
  | 'damageBuffDelta'
  | 'damageReductionDelta'
  | AttributeTrendColumnKey
  | 'currentStrongSpirit'
  | 'currentWeakSpirit'
  | 'currentStrongHeal'
  | 'currentWeakHeal'

export interface TrendSort<Key extends string> {
  key: Key | null
  direction: TrendSortDirection
}

export const DEFAULT_TREND_SORT = { key: null, direction: null } as const

export function powerDeltaSortKey(mode: PowerTrendDisplayMode): PowerTrendSortKey {
  return mode === 'percent' ? 'powerDeltaPercent' : 'powerDelta'
}

export function toggleTrendSort<Key extends string>(
  current: TrendSort<Key>,
  key: Key,
): TrendSort<Key> {
  if (current.key !== key || current.direction == null) return { key, direction: 'asc' }
  if (current.direction === 'asc') return { key, direction: 'desc' }
  return { key: null, direction: null }
}

export function descendingTrendSort(
  view: 'power',
  key?: PowerTrendSortKey,
): TrendSort<PowerTrendSortKey>
export function descendingTrendSort(
  view: 'bonus',
  key?: BonusTrendSortKey,
): TrendSort<BonusTrendSortKey>
export function descendingTrendSort(
  view: TrendView,
  key?: PowerTrendSortKey | BonusTrendSortKey,
): TrendSort<PowerTrendSortKey | BonusTrendSortKey> {
  return {
    key: key || (view === 'power' ? 'powerDelta' : 'bonusDelta'),
    direction: 'desc',
  }
}

function isMissing(value: string | number | null | undefined) {
  return value == null || value === ''
}

function compareOptional<T extends string | number>(
  left: T | null | undefined,
  right: T | null | undefined,
  compare: (a: T, b: T) => number,
  direction: Exclude<TrendSortDirection, null>,
) {
  const leftMissing = isMissing(left)
  const rightMissing = isMissing(right)
  if (leftMissing || rightMissing) {
    if (leftMissing === rightMissing) return 0
    return leftMissing ? 1 : -1
  }
  const result = compare(left, right)
  return direction === 'asc' ? result : -result
}

function sortRows<Row, Key extends string>(
  rows: readonly Row[],
  sort: TrendSort<Key>,
  compare: (left: Row, right: Row, key: Key, direction: Exclude<TrendSortDirection, null>) => number,
) {
  if (sort.key == null || sort.direction == null) return [...rows]
  return rows
    .map((row, index) => ({ row, index }))
    .sort((left, right) => compare(left.row, right.row, sort.key!, sort.direction!) || left.index - right.index)
    .map(({ row }) => row)
}

export function sortPowerTrendRows(
  rows: readonly OwnGuildTrendPowerRow[],
  sort: TrendSort<PowerTrendSortKey>,
) {
  return sortRows(rows, sort, (left, right, key, direction) => {
    switch (key) {
      case 'maxPower':
      case 'minPower':
      case 'powerDelta':
        return compareOptional(left[key], right[key], comparePower, direction)
      case 'powerDeltaPercent':
        return compareOptional(left[key], right[key], (a, b) => a - b, direction)
      default:
        return compareOptional(left[key], right[key], (a, b) => a - b, direction)
    }
  })
}

export function sortBonusTrendRows(
  rows: readonly OwnGuildTrendBonusRow[],
  sort: TrendSort<BonusTrendSortKey>,
) {
  return sortRows(rows, sort, (left, right, key, direction) => {
    if (isAttributeColumnKey(key)) {
      return compareOptional(readAttributeTrendValue(left, key), readAttributeTrendValue(right, key), compareAttributeTrendValues, direction)
    }
    return compareOptional(left[key], right[key], (a, b) => a - b, direction)
  })
}

function isAttributeColumnKey(key: BonusTrendSortKey): key is AttributeTrendColumnKey {
  return key === 'bonusDelta' || key.includes('.')
}
