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

export interface MountainRangeDraftCommit {
  value: MountainRangeValue
  draft: string
  changed: boolean
}

/**
 * Convert an input draft into the same bounded range used by the sliders.
 *
 * Empty and invalid drafts are deliberately treated as a cancelled edit. In
 * particular, Number('') must not turn a cleared input into the catalog's
 * minimum value before the user has finished editing it.
 */
export function commitMountainRangeDraft(
  current: MountainRangeValue,
  catalog: MountainRangeCatalog,
  source: 'min' | 'max',
  draft: string,
): MountainRangeDraftCommit {
  const currentValue = source === 'min' ? current.minSid : current.maxSid
  if (draft.trim() === '') {
    return {
      value: current,
      draft: String(currentValue),
      changed: false,
    }
  }

  const numericValue = Number(draft)
  if (!Number.isFinite(numericValue)) {
    return {
      value: current,
      draft: String(currentValue),
      changed: false,
    }
  }

  const next = updateMountainRange(current, catalog, source, numericValue)
  return {
    value: next,
    draft: String(source === 'min' ? next.minSid : next.maxSid),
    changed: next.minSid !== current.minSid || next.maxSid !== current.maxSid,
  }
}
