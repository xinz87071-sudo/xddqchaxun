import type { OwnedCrossRegion } from '../src/localData/ownedCrossRegions.ts'

export type MergePreview = { label: string; sides: [OwnedCrossRegion, OwnedCrossRegion] }

// Use the complete, already permission-filtered response, never the search results.
export function mergePreviews(rows: OwnedCrossRegion[]) {
  const pairs = new Map<number, MergePreview>()
  const byId = new Map(rows.map(r => [r.id,r]))
  const counts = new Map<number,number>()
  for (const row of rows) {
    if (!row.nextRegionId || pairs.has(row.id) || !row.size) continue
    const other = byId.get(row.nextRegionId)
    if (!other || other===row || other.nextRegionId !== row.id || other.size !== row.size) continue
    const number = (counts.get(row.size) ?? 0) + 1
    counts.set(row.size,number)
    const pair: MergePreview = { label: row.size * 2 + '合预览 · ' + String(number).padStart(2,'0'), sides:[row,other] }
    pairs.set(row.id,pair)
    pairs.set(other.id,pair)
  }
  return pairs
}
