export interface MountainRangeValue {
  minSid: number
  maxSid: number
}

export interface MountainRangeCatalog extends MountainRangeValue {
  names: string[]
}

export function mountainLabel(index: number, names: string[]) {
  const name = names[index - 1]
  return name ? (name.endsWith('山') ? name : `${name}山`) : `山头 ${index}`
}

export function updateMountainRange(
  current: MountainRangeValue,
  catalog: MountainRangeCatalog,
  source: 'min' | 'max',
  value: number,
): MountainRangeValue {
  if (!Number.isFinite(value)) return current
  const candidate = Math.min(catalog.maxSid, Math.max(catalog.minSid, Math.trunc(value)))
  return source === 'min'
    ? { minSid: Math.min(candidate, current.maxSid), maxSid: current.maxSid }
    : { minSid: current.minSid, maxSid: Math.max(candidate, current.minSid) }
}
