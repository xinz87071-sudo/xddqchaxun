import type { MountainReference, SpecialLinkedRange } from './types.ts'

function positiveInteger(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) return null
  const n = Number(value)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

function server(value: unknown): { raw: number; family: string } | null {
  const n = positiveInteger(value)
  if (n == null || !/^[1-9]\d{5,6}$/.test(String(n)) || Number(String(n).slice(2)) < 1) return null
  return { raw: n, family: String(n).slice(0, 2) }
}

/**
 * Accept only explicit slices that exactly fill a gap between two existing
 * adjacent mountains. Invalid or overlapping supplements never grant coverage.
 * A linked slice has no SID and must not be folded into either anchor mountain.
 */
export function getSpecialLinkedRanges(reference: MountainReference): readonly SpecialLinkedRange[] {
  const linked = reference.specialLinkedRanges
  if (linked === undefined) return []
  if (!Array.isArray(linked) || !Array.isArray(reference.mountains)) return []
  const mountains = reference.mountains.map(row => ({
    sid: positiveInteger(row?.sid), first: server(row?.bid), last: server(row?.eid),
  })).sort((a, b) => (a.sid ?? 0) - (b.sid ?? 0))
  if (mountains.some(row => !row.sid || !row.first || !row.last)
    || new Set(mountains.map(row => row.sid)).size !== mountains.length) return []

  const accepted: SpecialLinkedRange[] = []
  for (const range of linked) {
    if (!range || range.kind !== 'special-linked' || typeof range.name !== 'string' || !range.name.trim()) return []
    const first = server(range.bid), last = server(range.eid)
    const count = positiveInteger(range.serverCount)
    const afterSid = positiveInteger(range.positionAfterSid), beforeSid = positiveInteger(range.positionBeforeSid)
    if (!first || !last || first.family !== last.family || String(first.raw).length !== String(last.raw).length
      || count == null || last.raw - first.raw + 1 !== count
      || !Array.isArray(range.sourceNames) || range.sourceNames.length !== count
      || range.sourceNames.some(name => typeof name !== 'string' || !/^[^\d\s]+\d+服$/.test(name))
      || new Set(range.sourceNames).size !== count || afterSid == null || beforeSid == null) return []
    const index = mountains.findIndex(row => row.sid === afterSid)
    const after = mountains[index], before = mountains[index + 1]
    if (!after || !before || before.sid !== beforeSid
      || after.last!.family !== first.family || before.first!.family !== first.family
      || after.last!.raw + 1 !== first.raw || last.raw + 1 !== before.first!.raw
      || String(after.last!.raw).length !== String(first.raw).length
      || String(before.first!.raw).length !== String(last.raw).length) return []
    if (mountains.some(row => row.first!.family === first.family
      && row.first!.raw <= last.raw && row.last!.raw >= first.raw)) return []
    if (accepted.some(row => row.bid <= last.raw && row.eid >= first.raw)) return []
    accepted.push({ ...range, bid: first.raw, eid: last.raw, serverCount: count,
      positionAfterSid: afterSid, positionBeforeSid: beforeSid, sourceNames: [...range.sourceNames] })
  }
  return accepted.sort((a, b) => a.bid - b.bid)
}
