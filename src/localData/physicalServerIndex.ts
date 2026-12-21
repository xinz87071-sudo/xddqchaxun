import type { MountainReference } from './types.ts'
import { getSpecialLinkedRanges } from './specialLinkedRanges.ts'
import { mountainSlices } from './mountainSlices.ts'

export interface PhysicalServer {
  id: number
  label: string
  mountainSid: number | null
  kind: 'mountain' | 'special-linked' | 'unnumbered'
  /** Some indexed groups have different mountain and physical server names. */
  indexedMountainName?: string
}

function positiveInteger(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) return null
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : null
}

/** Physical source identity only: this index never declares a cross-region. */
export function buildPhysicalServerIndex(reference: MountainReference): ReadonlyMap<number, PhysicalServer> {
  const servers = new Map<number, PhysicalServer>()
  const conflicts = new Set<number>()
  const mountains = Array.isArray(reference.mountains) ? reference.mountains : []
  const sidCounts = new Map<number, number>()
  for (const row of mountains) {
    const sid = positiveInteger(row?.sid)
    if (sid != null) sidCounts.set(sid, (sidCounts.get(sid) || 0) + 1)
  }
  function add(server: PhysicalServer) {
    if (servers.has(server.id) || conflicts.has(server.id)) {
      conflicts.add(server.id)
      servers.delete(server.id)
    } else servers.set(server.id, server)
  }
  for (const row of mountains.flatMap(row => row ? mountainSlices(row) : [])) {
    const sid = positiveInteger(row?.sid), bid = positiveInteger(row?.bid), eid = positiveInteger(row?.eid)
    const name = typeof row?.name === 'string' ? row.name.trim() : ''
    if (sid == null || sidCounts.get(sid) !== 1 || bid == null || eid == null || !name
      || !/^[1-9]\d{5,6}$/.test(String(bid)) || !/^[1-9]\d{5,6}$/.test(String(eid))
      || String(bid).length !== String(eid).length || String(bid).slice(0, 2) !== String(eid).slice(0, 2)
      || Number(String(bid).slice(2)) < 1 || eid < bid || eid - bid >= 256
      || (row.serverCount !== undefined && positiveInteger(row.serverCount) !== eid - bid + 1)) continue
    const sourceNames = row.sourceNames
    if (row.unnumbered && (bid !== eid || !sourceNames)) continue
    if (sourceNames !== undefined && (!Array.isArray(sourceNames) || sourceNames.length !== eid - bid + 1
      || sourceNames.some((label, offset) => typeof label !== 'string'
        || (!/^[^\d\s]+\d+服$/.test(label) && label !== `区服${bid + offset}` && !(row.unnumbered && label === name)))
      || new Set(sourceNames).size !== sourceNames.length)) continue
    for (let id = bid; id <= eid; id++) {
      const label = sourceNames?.[id - bid] ?? `${name.endsWith('山') ? name : `${name}山`}${id - bid + 1}服`
      add({ id, label, mountainSid: sid, kind: row.unnumbered ? 'unnumbered' : 'mountain',
        ...(sourceNames ? { indexedMountainName: name } : {}) })
    }
  }
  for (const row of getSpecialLinkedRanges(reference)) {
    row.sourceNames.forEach((label, offset) => add({ id: row.bid + offset, label, mountainSid: null, kind: 'special-linked' }))
  }

  return servers
}
