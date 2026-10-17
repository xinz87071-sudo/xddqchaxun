import type { AllianceTagBatchSelection } from '../api/types'

export interface AppliedAllianceTagFilter {
  query: string
  tagName?: string
  minSid: number
  maxSid: number
}

export interface AllianceIdentityKey {
  regionId: number
  unionId: string
}

export type AllianceTagSelectionState =
  | { mode: 'explicit'; keys: ReadonlySet<string> }
  | {
      mode: 'all-filtered'
      filter: AppliedAllianceTagFilter
      matchedTotal: number
      selectionDigest?: string
      excludedKeys: ReadonlySet<string>
    }

export type { AllianceTagBatchSelection } from '../api/types'

export function allianceKey(identity: AllianceIdentityKey) {
  return `${identity.regionId}:${identity.unionId}`
}

export function parseAllianceKey(key: string): AllianceIdentityKey {
  const separator = key.indexOf(':')
  const regionId = Number(key.slice(0, separator))
  const unionId = separator >= 0 ? key.slice(separator + 1).trim() : ''
  if (!Number.isSafeInteger(regionId) || regionId <= 0 || !unionId) {
    throw new Error('妖盟标识无效')
  }
  return { regionId, unionId }
}

export function emptyAllianceTagSelection(): AllianceTagSelectionState {
  return { mode: 'explicit', keys: new Set<string>() }
}

export function selectAllFiltered(
  filter: AppliedAllianceTagFilter,
  matchedTotal: number,
  selectionDigest?: string,
): AllianceTagSelectionState {
  return {
    mode: 'all-filtered',
    filter: {
      query: filter.query.trim(),
      tagName: filter.tagName?.trim() || '',
      minSid: Math.min(filter.minSid, filter.maxSid),
      maxSid: Math.max(filter.minSid, filter.maxSid),
    },
    matchedTotal: Math.max(0, Math.trunc(matchedTotal)),
    ...(selectionDigest ? { selectionDigest } : {}),
    excludedKeys: new Set<string>(),
  }
}

export function toggleAllianceSelection(
  selection: AllianceTagSelectionState,
  key: string,
): AllianceTagSelectionState {
  parseAllianceKey(key)
  if (selection.mode === 'all-filtered') {
    const excludedKeys = new Set(selection.excludedKeys)
    if (excludedKeys.has(key)) excludedKeys.delete(key)
    else excludedKeys.add(key)
    return { ...selection, excludedKeys }
  }

  const keys = new Set(selection.keys)
  if (keys.has(key)) keys.delete(key)
  else keys.add(key)
  return { mode: 'explicit', keys }
}

export function clearAllianceSelection(_selection?: AllianceTagSelectionState): AllianceTagSelectionState {
  return emptyAllianceTagSelection()
}

export function selectionCount(selection: AllianceTagSelectionState) {
  return selection.mode === 'explicit'
    ? selection.keys.size
    : Math.max(0, selection.matchedTotal - selection.excludedKeys.size)
}

export function isAllianceSelected(selection: AllianceTagSelectionState, key: string) {
  return selection.mode === 'explicit'
    ? selection.keys.has(key)
    : !selection.excludedKeys.has(key)
}

function sortedIdentities(keys: ReadonlySet<string>) {
  return [...keys]
    .sort((left, right) => left.localeCompare(right, 'en'))
    .map(parseAllianceKey)
}

export function toBatchSelection(
  selection: AllianceTagSelectionState,
): AllianceTagBatchSelection {
  if (selection.mode === 'explicit') {
    return { mode: 'explicit', keys: sortedIdentities(selection.keys) }
  }
  return {
    mode: 'all-filtered',
    filter: selection.filter,
    expectedTotal: selection.matchedTotal,
    ...(selection.selectionDigest
      ? { expectedSelectionDigest: selection.selectionDigest }
      : {}),
    excludedKeys: sortedIdentities(selection.excludedKeys),
  }
}
