import type { AdminCrossRegionOption } from '../localData/types'

export const MAX_ACCOUNT_ROWS = 50

/** Only the site's directory is consulted. A range match is NOT a role selection. */
export function matchingCrossRegions(regions: AdminCrossRegionOption[], text: string) {
  const query = text.trim().toLowerCase()
  if (!query) return regions
  if (/^#\d+$/.test(query)) return regions.filter(region => region.id === Number(query.slice(1)))
  const server = /^\d{6,7}$/.test(query) ? Number(query) : null
  return regions.filter(region => region.id === Number(query) || (server !== null && region.bid <= server && server <= region.eid)
    || `#${region.id} ${region.name} ${region.mountainRange} ${region.serverRange}`.toLowerCase().includes(query))
}

export function resolveCrossRegion(regions: AdminCrossRegionOption[], text: string) {
  const query = text.trim().toLowerCase()
  if (!query) return null
  if (/^#\d+$/.test(query)) return regions.find(region => region.id === Number(query.slice(1))) ?? null
  const numeric = /^\d+$/.test(query) ? Number(query) : null
  const options = regions.filter(region => region.id === numeric || region.name.trim().toLowerCase() === query
    || region.serverRange === query
    || (/^\d{6,7}$/.test(query) && region.bid <= Number(query) && Number(query) <= region.eid))
  return options.length === 1 ? options[0] : null
}

export type RosterEntry = { line: number; account: string; region: AdminCrossRegionOption; key: string }

/** Parse inventory only. Never accept or echo pasted columns containing passwords. */
export function parseAccountRoster(text: string, regions: AdminCrossRegionOption[]) {
  const rows: RosterEntry[] = []
  const errors: string[] = []
  const firstLine = new Map<string, number>()
  let count = 0
  for (const [index, raw] of text.split(/\r\n?|\n/).entries()) {
    if (!raw.trim()) continue
    if (++count > MAX_ACCOUNT_ROWS) {
      errors.push(`每次最多添加 ${MAX_ACCOUNT_ROWS} 个账号，请分批填写。`)
      break
    }
    const line = index + 1
    const cells = raw.split(/[\t,，]/).map(cell => cell.trim())
    if (cells.length !== 2 || !cells[0] || !cells[1]) {
      errors.push(`第 ${line} 行：只填账号和跨服两列，密码请在下方单独填写。`)
      continue
    }
    const [account, reference] = cells
    const region = resolveCrossRegion(regions, reference)
    if (!region) {
      errors.push(`第 ${line} 行：无法唯一确定跨服，请用 #跨服编号。`)
      continue
    }
    const key = JSON.stringify([account, region.id])
    const previous = firstLine.get(key)
    if (previous) {
      errors.push(`第 ${line} 行：与第 ${previous} 行账号和跨服重复。`)
      continue
    }
    firstLine.set(key, line)
    rows.push({ account, region, line, key })
  }
  return { rows, errors }
}
