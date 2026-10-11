import type { JiuyouAccountOption } from '../localData/types'

export type JiuyouSelectableAccountOption = JiuyouAccountOption & {
  minSid?: number | null
  serverStart?: number | null
}

function positiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

function stableLabel(option: JiuyouSelectableAccountOption) {
  return option.label || option.crossServerName || ''
}

function compareServerStartThenIdentity(left: JiuyouSelectableAccountOption, right: JiuyouSelectableAccountOption) {
  const leftStart = positiveInteger(left.serverStart)
  const rightStart = positiveInteger(right.serverStart)
  if (leftStart != null && rightStart != null && leftStart !== rightStart) return leftStart - rightStart
  if (leftStart != null && rightStart == null) return -1
  if (leftStart == null && rightStart != null) return 1
  return stableLabel(left).localeCompare(stableLabel(right), 'zh-CN')
    || left.accountId.localeCompare(right.accountId)
}

/** Sort accounts by their known mountain/server position, then stable public identifiers. */
export function sortJiuyouAccountOptions(options: JiuyouSelectableAccountOption[]) {
  return [...options].sort((left, right) => {
    const leftSid = positiveInteger(left.minSid)
    const rightSid = positiveInteger(right.minSid)
    if (leftSid != null && rightSid != null) {
      return leftSid - rightSid || compareServerStartThenIdentity(left, right)
    }
    if (leftSid != null && rightSid == null) return -1
    if (leftSid == null && rightSid != null) return 1

    return compareServerStartThenIdentity(left, right)
  })
}

/** Pick one authoritative directory; never mix historical catalog rows into the JSON pool. */
export function selectJiuyouAccountOptionPool(
  catalogOptions: JiuyouSelectableAccountOption[],
  existingJsonOptions: JiuyouSelectableAccountOption[],
  existingJsonOnly: boolean,
) {
  return sortJiuyouAccountOptions(existingJsonOnly ? existingJsonOptions : catalogOptions)
    .filter((option) => option.ready)
}

/** JSON-only recent history must come from public capture metadata in this directory, not private-row IDs. */
export function recentJiuyouAccountIdsFromOptions(
  options: JiuyouSelectableAccountOption[],
  limit = 20,
) {
  if (!Number.isSafeInteger(limit) || limit <= 0) return []
  return options
    .filter((option) => {
      if (!option.ready || !option.accountId.trim() || !Number.isSafeInteger(option.captureCount) || option.captureCount <= 0) return false
      return typeof option.lastCaptureAt === 'string' && Number.isFinite(Date.parse(option.lastCaptureAt))
    })
    .sort((left, right) => {
      const leftAt = Date.parse(left.lastCaptureAt || '')
      const rightAt = Date.parse(right.lastCaptureAt || '')
      return rightAt - leftAt
        || right.captureCount - left.captureCount
        || stableLabel(left).localeCompare(stableLabel(right), 'zh-CN')
        || left.accountId.localeCompare(right.accountId)
    })
    .slice(0, limit)
    .map((option) => option.accountId)
}

export function requestJiuyouCatalogCapture<T>(
  accountId: string,
  existingJsonOnly: boolean,
  requests: {
    startCatalog: (input: { accountId: string }) => Promise<T>
    startExistingJson: (accountId: string) => Promise<T>
  },
) {
  return existingJsonOnly
    ? requests.startExistingJson(accountId)
    : requests.startCatalog({ accountId })
}

export function parseJiuyouBatchConcurrency(value: string): number | null {
  if (!value.trim()) return null
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 16 ? parsed : null
}

export function parseJiuyouBatchIntervalSeconds(value: string): number | null {
  if (!value.trim()) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 300 ? parsed : null
}

export function formatJiuyouBatchIntervalSeconds(value: number) {
  return String(value)
}
