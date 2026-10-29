export type ManualRatingRange = { minSid: number; maxSid: number }
export type ManualRatingScopeDraft = { minSid: string; maxSid: string }

export function parseManualRatingScopeDraft(
  draft: ManualRatingScopeDraft,
  catalogMaxSid: number,
): ManualRatingRange | null {
  if (!/^[1-9]\d*$/.test(draft.minSid) || !/^[1-9]\d*$/.test(draft.maxSid)) return null

  const range = { minSid: Number(draft.minSid), maxSid: Number(draft.maxSid) }
  if (!Number.isSafeInteger(catalogMaxSid)
    || catalogMaxSid < 1
    || !Number.isSafeInteger(range.minSid)
    || !Number.isSafeInteger(range.maxSid)
    || range.minSid < 1
    || range.maxSid < range.minSid
    || range.maxSid > catalogMaxSid) return null

  return range
}

export function isSameManualRatingRange(
  saved: { minSid: number; maxSid: number } | null | undefined,
  next: ManualRatingRange,
) {
  return saved?.minSid === next.minSid && saved?.maxSid === next.maxSid
}

export type ManualRatingCollectionFlowResult<TStarted> =
  | { status: 'invalid' }
  | { status: 'already-running' }
  | { status: 'started'; range: ManualRatingRange; result: TStarted }

/**
 * Saves a valid, changed draft before starting collection and always passes the
 * same captured range to the collection request. The caller owns UI state and
 * supplies an in-flight set so duplicate clicks are rejected synchronously.
 */
export async function saveCurrentManualRatingRangeAndStart<TSaved, TStarted>(options: {
  accountId: string
  draft: ManualRatingScopeDraft
  savedRange?: { minSid: number; maxSid: number } | null
  catalogMaxSid: number
  inFlight: Set<string>
  saveRange: (range: ManualRatingRange) => Promise<TSaved>
  onRangeSaved?: (saved: TSaved) => void
  startCollection: (range: ManualRatingRange) => Promise<TStarted>
  onStarting?: (range: ManualRatingRange) => void
  onStarted?: (result: TStarted, range: ManualRatingRange) => void
  onFinished?: () => void
}): Promise<ManualRatingCollectionFlowResult<TStarted>> {
  const range = parseManualRatingScopeDraft(options.draft, options.catalogMaxSid)
  if (!range) return { status: 'invalid' }
  if (options.inFlight.has(options.accountId)) return { status: 'already-running' }

  options.inFlight.add(options.accountId)
  try {
    options.onStarting?.(range)
    if (!isSameManualRatingRange(options.savedRange, range)) {
      const saved = await options.saveRange(range)
      options.onRangeSaved?.(saved)
    }

    const result = await options.startCollection(range)
    options.onStarted?.(result, range)
    return { status: 'started', range, result }
  } finally {
    options.inFlight.delete(options.accountId)
    options.onFinished?.()
  }
}
