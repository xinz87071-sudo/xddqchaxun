import type { JiuyouPublicGroup } from '../localData/types'

const groupLabelCollator = new Intl.Collator('zh-CN', { numeric: true })

export function sortJiuyouGroups<T extends Pick<JiuyouPublicGroup, 'tier' | 'label'>>(groups: readonly T[]): T[] {
  return [...groups].sort((left, right) => (
    left.tier === right.tier
      ? groupLabelCollator.compare(left.label, right.label)
      : left.tier === 'divine' ? -1 : 1
  ))
}

export function findActiveJiuyouGroupIndex(tops: readonly number[], activationLine: number, atBottom = false): number {
  if (!tops.length) return -1
  if (atBottom) return tops.length - 1
  for (let index = tops.length - 1; index > 0; index -= 1) {
    if (tops[index] <= activationLine) return index
  }
  return 0
}
