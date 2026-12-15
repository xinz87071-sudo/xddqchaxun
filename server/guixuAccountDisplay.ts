import { createCurrentRegionOwnershipResolver } from '../src/localData/currentRegionOwnership.ts'
import type { CrossRegionHeading } from '../src/localData/ownedCrossRegions.ts'
import type { CurrentRegionDefinition } from '../src/localData/types.ts'

type Region = Pick<CurrentRegionDefinition, 'id' | 'sourceRegionIds' | 'bid' | 'eid' | 'displayName' | 'minSid' | 'maxSid'>

/** The historical collection source can span several current cross-server cards. */
export function createGuixuAccountRegionResolver(regions: readonly Region[], cards: readonly CrossRegionHeading[]) {
  const resolve = createCurrentRegionOwnershipResolver(regions)
  const byId = new Map(cards.map(card => [card.id, card]))
  return (sourceId: number | null, serverId: number): CrossRegionHeading | null => {
    const region = resolve(sourceId, { serverId })
    if (!region) return null
    const card = byId.get(region.id)
    return {
      id: region.id,
      label: card?.label || region.displayName,
      minSid: card?.minSid ?? region.minSid,
      maxSid: card?.maxSid ?? region.maxSid,
    }
  }
}
