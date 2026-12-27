import { resolveExportRegions } from '../src/localData/exportScope.ts'
import type { CurrentRegionDefinition as Region } from '../src/localData/types.ts'
import type { OwnedCrossRegion } from '../src/localData/ownedCrossRegions.ts'

// Use the same fixed server windows as the next-tier export. Neither visible
// order, shared mountain names nor a gap in the directory establishes a pair.
function candidate(region: Region, all: readonly Region[]): Region | undefined {
  if (region.size <= 1 || (!region.exportNumbering && (region.bid == null || region.eid == null))) return
  try {
    const group = resolveExportRegions('next', region.id, all)
    if (group.length !== 2 || !group.includes(region) || group.some(r => r.size !== region.size)) return
    return group.find(r => r !== region)
  } catch {
    // Gaps or conflicting evidence are expected in partial catalogs.
    return
  }
}

export function futureMergePeer(region: Region, all: readonly Region[]): Region | undefined {
  const peer = candidate(region, all)
  return peer && candidate(peer, all) === region ? peer : undefined
}

export function markFutureMerges(rows: OwnedCrossRegion[], all: readonly Region[]) {
  const visible = new Map(rows.map(r => [r.id, r.size]))
  const links = new Map<number, number>()
  for (const region of all) {
    if (links.has(region.id) || visible.get(region.id) !== region.size) continue
    const peer = futureMergePeer(region, all)
    if (!peer || visible.get(peer.id) !== peer.size) continue
    links.set(region.id, peer.id)
    links.set(peer.id, region.id)
  }
  return rows.map(row => links.has(row.id) ? { ...row, nextRegionId: links.get(row.id) } : row)
}
