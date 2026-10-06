import type { MountainCatalog, OwnedCrossRegion } from '../localData/ownedCrossRegions'

/** 合区档位。跨服页只展示实际合区档位，不把未合区（1合）混进来。 */
export type CrossMergeStage = 32 | 16 | 8 | 4

export interface CrossMergeStageRange {
  minSid: number
  maxSid: number
  startName: string
  endName: string
  mountainCount: number
}

export interface CrossMergeStageSummary {
  tier: CrossMergeStage
  minSid: number | null
  maxSid: number | null
  mountainCount: number
  ranges: CrossMergeStageRange[]
}

const CROSS_MERGE_STAGES: readonly CrossMergeStage[] = [32, 16, 8, 4]

function mountainName(catalog: MountainCatalog, sid: number): string {
  const name = catalog.names[sid - 1]?.trim()
  if (!name) return '未知山头'
  return name.endsWith('山') ? name : `${name}山`
}

function catalogBounds(catalog: MountainCatalog): { minSid: number; maxSid: number } | null {
  if (!Number.isSafeInteger(catalog.minSid) || !Number.isSafeInteger(catalog.maxSid)) return null
  if (catalog.minSid > catalog.maxSid) return null
  return { minSid: catalog.minSid, maxSid: catalog.maxSid }
}

function isIntegerSid(value: number | null): value is number {
  return Number.isSafeInteger(value)
}

function buildSummary(
  tier: CrossMergeStage,
  rows: readonly Pick<OwnedCrossRegion, 'size' | 'minSid' | 'maxSid'>[],
  catalog: MountainCatalog,
): CrossMergeStageSummary {
  const bounds = catalogBounds(catalog)
  if (!bounds) return { tier, minSid: null, maxSid: null, mountainCount: 0, ranges: [] }

  const ranges: Array<{ minSid: number; maxSid: number }> = []
  for (const row of rows) {
    if (row.size !== tier) continue
    if (!isIntegerSid(row.minSid) || !isIntegerSid(row.maxSid)) continue
    if (row.minSid > row.maxSid) continue

    const minSid = Math.max(row.minSid, bounds.minSid)
    const maxSid = Math.min(row.maxSid, bounds.maxSid)
    if (minSid > maxSid) continue
    ranges.push({ minSid, maxSid })
  }

  ranges.sort((left, right) => left.minSid - right.minSid || left.maxSid - right.maxSid)
  const merged: Array<{ minSid: number; maxSid: number }> = []
  for (const range of ranges) {
    const previous = merged.at(-1)
    if (!previous || range.minSid > previous.maxSid + 1) {
      merged.push({ ...range })
    } else if (range.maxSid > previous.maxSid) {
      previous.maxSid = range.maxSid
    }
  }

  const summaryRanges = merged.map((range) => ({
    ...range,
    startName: mountainName(catalog, range.minSid),
    endName: mountainName(catalog, range.maxSid),
    mountainCount: range.maxSid - range.minSid + 1,
  }))
  const mountainCount = summaryRanges.reduce((sum, range) => sum + range.mountainCount, 0)
  return {
    tier,
    minSid: merged[0]?.minSid ?? null,
    maxSid: merged.at(-1)?.maxSid ?? null,
    mountainCount,
    ranges: summaryRanges,
  }
}

/**
 * Build the four cross-server distribution summaries in display order.
 *
 * Only an owned row's declared `size` and explicit mountain bounds are used.
 * In particular, the server span and display label are deliberately ignored:
 * they are collection/routing metadata rather than merge-stage evidence.
 */
export function buildCrossMergeStageSummaries(
  rows: readonly Pick<OwnedCrossRegion, 'size' | 'minSid' | 'maxSid'>[],
  catalog: MountainCatalog,
): CrossMergeStageSummary[] {
  return CROSS_MERGE_STAGES.map((tier) => buildSummary(tier, rows, catalog))
}
