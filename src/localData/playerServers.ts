import type { MountainReference } from './types.ts'
import { buildPhysicalServerIndex } from './physicalServerIndex.ts'

export interface PlayerServer { id: number; label: string }
export interface PlayerServerBatchResult {
  servers: PlayerServer[]
  unresolved: { input: string; reason: string }[]
  duplicateCount: number
}

export function resolvePlayerServerBatch(text: string, catalog: readonly PlayerServer[]): PlayerServerBatchResult {
  if (!text.trim()) throw new Error('请填写区服列表')
  if (text.length > 2000) throw new Error('区服列表不能超过2000字')
  const tokens = text.match(/[^\s,，、;；\d]+[ \t]*\d+[ \t]*服|[^\s,，、;；]+/g) || []
  if (tokens.length > 200) throw new Error('一次最多识别200项区服')
  const index = new Map<string, Map<number, PlayerServer>>()
  const exactIndex = new Map<string, Map<number, PlayerServer>>()
  for (const server of catalog) {
    const key = normalized(server.label)
    const entries = index.get(key) || new Map<number, PlayerServer>()
    entries.set(server.id, server)
    index.set(key, entries)
    const exactKey = server.label.replace(/\s/g, '')
    const exactEntries = exactIndex.get(exactKey) || new Map<number, PlayerServer>()
    exactEntries.set(server.id, server)
    exactIndex.set(exactKey, exactEntries)
  }
  const servers = new Map<number, PlayerServer>()
  const unresolved: PlayerServerBatchResult['unresolved'] = []
  let duplicateCount = 0
  for (const input of tokens) {
    if (!/^[^\d\s]+\s*\d+\s*服$/.test(input)) {
      unresolved.push({ input, reason: '区服格式不完整' })
      continue
    }
    const matches = [...((exactIndex.get(input.replace(/\s/g, '')) || index.get(normalized(input)))?.values() || [])]
    if (matches.length !== 1) {
      unresolved.push({ input, reason: matches.length ? '匹配到多个区服' : '目录未找到该区服' })
      continue
    }
    const server = matches[0]
    if (servers.has(server.id)) duplicateCount++
    else servers.set(server.id, server)
  }
  return { servers: [...servers.values()], unresolved, duplicateCount }
}

function ordinal(value: number): number | null {
  const raw = String(value)
  return /^31\d{4,5}$/.test(raw) ? Number(raw.slice(2)) : null
}

/** Expand only maintained ranges whose named endpoints agree with their size. */
type ServerRegion = { bid?: number; eid?: number; name: string }

export function buildPlayerServerCatalog(
  regions: readonly ServerRegion[], fallbackRegions: readonly ServerRegion[] = [], reference: MountainReference = {},
): PlayerServer[] {
  const names = new Map<number, string>()
  const conflicts = new Set<number>()
  for (const region of regions) {
    const start = ordinal(Number(region.bid))
    const end = ordinal(Number(region.eid))
    if (start == null || end == null || start < 1 || end < start || end - start > 256
      || Number(region.eid) - Number(region.bid) !== end - start) continue
    const parts = region.name.split('-').map(part => part.trim().match(/^([^\d]+?)(\d+)?(?:服)?$/))
    if (parts.some(part => !part)) continue
    const labels: string[] = []
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!
      const name = part[1].trim()
      const first = i === 0 ? Number(part[2] || 1) : 1
      const last = i === parts.length - 1 ? Number(part[2] || 20) : 20
      for (let zone = first; zone <= last; zone++) {
        labels.push(/^X$/i.test(name) ? '' : `${name.endsWith('山') ? name : `${name}山`}${zone}服`)
      }
    }
    if (labels.length !== end - start + 1) continue
    labels.forEach((label, index) => {
      if (!label) return
      const id = Number(region.bid) + index
      if (names.has(id) && names.get(id) !== label) conflicts.add(id)
      names.set(id, label)
    })
  }
  // Cross-region display titles may omit intermediate mountains; never replace maintained names with them.
  if (fallbackRegions.length) {
    for (const server of buildPlayerServerCatalog(fallbackRegions)) {
      if (!names.has(server.id) && !conflicts.has(server.id)) names.set(server.id, server.label)
    }
  }
  for (const server of buildPhysicalServerIndex(reference).values()) {
    // Original physical-server names outrank abbreviated cross-region titles.
    names.set(server.id, server.label)
    conflicts.delete(server.id)
  }
  return [...names].filter(([id]) => !conflicts.has(id))
    .map(([id, label]) => ({ id, label })).sort((a, b) => ordinal(a.id)! - ordinal(b.id)!)
}

function normalized(value: string) { return value.replace(/\s/g, '').replace(/山(?=\d|$)/g, '').replace(/服$/, '') }

export function matchPlayerServers(query: string, catalog: readonly PlayerServer[]): PlayerServer[] {
  const key = normalized(query)
  if (!key) return []
  // Preserve real distinctions such as 陈伯1服 versus 陈伯山1服 before
  // applying optional-山 aliases. Duplicate exact names remain ambiguous.
  const exactNames = catalog.filter(server => server.label.replace(/\s/g, '') === query.replace(/\s/g, ''))
  if (exactNames.length) return [...new Map(exactNames.map(server => [server.id, server])).values()]
  const exact = /\d$/.test(key)
  const matches = catalog.filter(server => String(server.id) === key
    || (exact ? normalized(server.label) === key : normalized(server.label).includes(key)))
  return [...new Map(matches.map(server => [server.id, server])).values()]
}

export function playerServerLabel(id: number | null | undefined, catalog: readonly PlayerServer[]): string {
  if (!id) return ''
  return catalog.find(server => server.id === id)?.label || ''
}
