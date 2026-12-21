import type { ReferenceMountain } from './types.ts'

/** Split a sparse group without shifting labels past a missing server, or inventing coverage. */
export function mountainSlices(row: ReferenceMountain): ReferenceMountain[] {
  if (row.missingServerIds === undefined) return [row]
  const missing = row.missingServerIds
  const first = Number(row.bid), last = Number(row.eid)
  if (!Array.isArray(missing) || !Number.isSafeInteger(first) || !Number.isSafeInteger(last)
    || last < first || last - first >= 256 || row.unnumbered
    || !Array.isArray(row.sourceNames) || row.sourceNames.length !== Number(row.serverCount)
    || row.sourceNames.length !== last - first + 1 - missing.length) return []
  const slices: ReferenceMountain[] = []
  let start = first, offset = 0
  for (const next of [...missing, last + 1]) {
    if (!Number.isSafeInteger(next) || next < start || next > last + 1
      || (next <= last && (next === first || next === last))) return []
    if (next > start) {
      const count = next - start
      slices.push({ sid: row.sid, name: row.name, bid: start, eid: next - 1, serverCount: count,
        sourceNames: row.sourceNames.slice(offset, offset + count) })
      offset += count
    }
    start = next + 1
  }
  return offset === row.sourceNames.length ? slices : []
}
