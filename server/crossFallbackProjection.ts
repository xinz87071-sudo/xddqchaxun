import type { OwnedCrossAlliancePlacement } from '../src/localData/ownedCrossRegions.ts'
import type { ReferenceUnionIndex } from '../src/localData/types.ts'
import {
  bestServerWindowCount,
  mergeTierForObservedCount,
  unionHomeServerId,
  type RegionMemberEvidenceRow,
} from './regionMergeInference.ts'

export interface CrossFallbackTarget {
  sourceRegionId: number
  unionId: string
  serverId?: number | null
}

export interface CrossFallbackPlacementInput {
  targets: readonly CrossFallbackTarget[]
  members: readonly RegionMemberEvidenceRow[]
  mountainReference: Pick<ReferenceUnionIndex, 'mountains'>
}

interface MountainServerRange {
  sid: number
  name: string
  bid: number
  eid: number
}

function integer(value: unknown): number | null {
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function mountainRanges(reference: Pick<ReferenceUnionIndex, 'mountains'>): MountainServerRange[] {
  return (reference.mountains || []).flatMap((mountain) => {
    const sid = integer(mountain.sid)
    const bid = integer(mountain.bid)
    const eid = integer(mountain.eid)
    const name = mountain.name?.trim() || ''
    if (sid == null || sid <= 0 || bid == null || eid == null || eid < bid || !name) return []
    return [{ sid, bid, eid, name }]
  }).sort((left, right) => left.bid - right.bid)
}

function serverLabel(serverId: number, mountain: MountainServerRange): string {
  const zone = serverId - mountain.bid + 1
  const name = mountain.name.endsWith('山') ? mountain.name : `${mountain.name}山`
  return `${name}${zone}服`
}

export function buildCrossFallbackPlacements(
  input: CrossFallbackPlacementInput,
): Map<string, OwnedCrossAlliancePlacement> {
  const mountains = mountainRanges(input.mountainReference)
  const membersByKey = new Map<string, number[]>()
  for (const member of input.members) {
    const key = `${member.regionId}:${member.unionId}`
    const values = membersByKey.get(key) || []
    values.push(member.serverId)
    membersByKey.set(key, values)
  }

  const placements = new Map<string, OwnedCrossAlliancePlacement>()
  for (const target of input.targets) {
    const key = `${target.sourceRegionId}:${target.unionId}`
    const homeServerId = unionHomeServerId(target.unionId) ?? integer(target.serverId)
    if (homeServerId == null) continue
    const width = String(homeServerId).length
    const sameWidthMountains = mountains.filter((mountain) => String(mountain.bid).length === width)
    const homeMountain = sameWidthMountains.find((mountain) => (
      homeServerId >= mountain.bid && homeServerId <= mountain.eid
    ))
    const baseServerId = sameWidthMountains.at(0)?.bid
    if (!homeMountain || baseServerId == null || homeServerId < baseServerId) continue

    const memberServerIds = membersByKey.get(key) || []
    if (!memberServerIds.length) continue
    const observedServerIds = [...memberServerIds, homeServerId]
      .filter((serverId) => String(serverId).length === width)
    const observed = bestServerWindowCount(homeServerId, observedServerIds)
    let size = mergeTierForObservedCount(observed.count)
    let bid = baseServerId + Math.floor((homeServerId - baseServerId) / size) * size
    while (size > 1) {
      const eid = bid + size - 1
      const alignedCount = new Set(observedServerIds.filter((serverId) => serverId >= bid && serverId <= eid)).size
      const alignedSize = mergeTierForObservedCount(alignedCount)
      if (alignedSize >= size) break
      size = alignedSize
      bid = baseServerId + Math.floor((homeServerId - baseServerId) / size) * size
    }
    const eid = bid + size - 1
    const firstMountain = sameWidthMountains.find((mountain) => bid >= mountain.bid && bid <= mountain.eid)
    const lastMountain = sameWidthMountains.find((mountain) => eid >= mountain.bid && eid <= mountain.eid)
    if (!firstMountain || !lastMountain) continue

    const firstLabel = serverLabel(bid, firstMountain)
    const lastLabel = serverLabel(eid, lastMountain)
    const label = bid === eid ? firstLabel : `${firstLabel}-${lastLabel}`
    placements.set(key, {
      sourceRegionId: target.sourceRegionId,
      unionId: target.unionId,
      id: bid * 100 + size,
      bid,
      eid,
      label,
      minSid: firstMountain.sid,
      maxSid: lastMountain.sid,
      size,
      bandLabel: size === 1 ? '不合区' : `${size}合区`,
    })
  }
  return placements
}
