function normalizeMountainCatalog(mountains) {
  const rawMin = Number(mountains?.minSid)
  const rawMax = Number(mountains?.maxSid)
  const minSid = Number.isSafeInteger(rawMin) && rawMin > 0 ? rawMin : 1
  const maxSid = Number.isSafeInteger(rawMax) && rawMax >= minSid ? rawMax : minSid
  return {
    minSid,
    maxSid,
    names: Array.isArray(mountains?.names) ? mountains.names : [],
  }
}

function mountainLabel(sid, names) {
  const index = Number(sid)
  const rawName = Number.isSafeInteger(index) ? names[index - 1] : ''
  const name = String(rawName || '').trim()
  if (!name) return `山头 ${sid}`
  return name.endsWith('山') ? name : `${name}山`
}

function updateMountainRange(current, catalog, source, rawValue) {
  const value = Number(rawValue)
  if (!Number.isFinite(value)) return current
  const next = Math.min(catalog.maxSid, Math.max(catalog.minSid, Math.trunc(value)))
  return source === 'min'
    ? { minSid: Math.min(next, current.maxSid), maxSid: current.maxSid }
    : { minSid: current.minSid, maxSid: Math.max(next, current.minSid) }
}

function clampMountainRange(current, catalog) {
  const min = Math.min(catalog.maxSid, Math.max(catalog.minSid, Number(current?.minSid) || catalog.minSid))
  const max = Math.min(catalog.maxSid, Math.max(catalog.minSid, Number(current?.maxSid) || catalog.maxSid))
  const ordered = min <= max ? { minSid: min, maxSid: max } : { minSid: max, maxSid: max }
  return updateMountainRange(ordered, catalog, 'max', ordered.maxSid)
}

function commitMountainRangeDraft(current, catalog, source, draft) {
  const currentValue = source === 'min' ? current.minSid : current.maxSid
  const text = String(draft ?? '')
  if (!text.trim()) return { value: current, draft: String(currentValue), changed: false }
  const value = Number(text)
  if (!Number.isFinite(value)) return { value: current, draft: String(currentValue), changed: false }
  const next = updateMountainRange(current, catalog, source, value)
  return {
    value: next,
    draft: String(source === 'min' ? next.minSid : next.maxSid),
    changed: next.minSid !== current.minSid || next.maxSid !== current.maxSid,
  }
}

function buildMountainRangePresentation(range, catalog) {
  const value = clampMountainRange(range, catalog)
  const span = Math.max(1, catalog.maxSid - catalog.minSid)
  const minPercent = ((value.minSid - catalog.minSid) / span) * 100
  const maxPercent = ((value.maxSid - catalog.minSid) / span) * 100
  return {
    rangeMin: value.minSid,
    rangeMax: value.maxSid,
    rangeMinDraft: String(value.minSid),
    rangeMaxDraft: String(value.maxSid),
    rangeMinName: mountainLabel(value.minSid, catalog.names),
    rangeMaxName: mountainLabel(value.maxSid, catalog.names),
    rangeFillStyle: `left:${minPercent}%;right:${100 - maxPercent}%;`,
    rangeMinThumbStyle: `left:${minPercent}%;`,
    rangeMaxThumbStyle: `left:${maxPercent}%;`,
  }
}

module.exports = {
  buildMountainRangePresentation,
  clampMountainRange,
  commitMountainRangeDraft,
  mountainLabel,
  normalizeMountainCatalog,
  updateMountainRange,
}
