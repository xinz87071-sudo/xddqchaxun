import type { ManualGuildRating } from '../localData/types'

export function selectFilteredGuildMembers(
  _selected: ReadonlySet<string>,
  filteredMemberIds: string[],
) {
  return new Set(filteredMemberIds)
}

export function toggleGuildMemberSelection(selected: ReadonlySet<string>, memberId: string) {
  const next = new Set(selected)
  if (next.has(memberId)) next.delete(memberId)
  else next.add(memberId)
  return next
}

export function buildGuildManualRatingBatch(
  selected: ReadonlySet<string>,
  rating: ManualGuildRating,
) {
  return {
    memberIds: [...selected],
    rating,
  }
}
