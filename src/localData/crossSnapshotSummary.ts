import type {
  LocalCrossSnapshot,
  LocalCrossTopUnion,
  RegionRow,
} from './types.ts'

function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '"') {
      if (quoted && text[index + 1] === '"') {
        cell += '"'
        index += 1
      } else {
        quoted = !quoted
      }
    } else if (char === ',' && !quoted) {
      row.push(cell)
      cell = ''
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[index + 1] === '\n') index += 1
      row.push(cell)
      if (row.some((value) => value.length > 0)) rows.push(row)
      row = []
      cell = ''
    } else {
      cell += char
    }
  }

  row.push(cell)
  if (row.some((value) => value.length > 0)) rows.push(row)
  return rows
}

function optionalNumber(value: string): number | undefined {
  if (!value.trim()) return undefined
  const number = Number(value)
  return Number.isFinite(number) ? number : undefined
}

function serverRange(region: RegionRow): number[] {
  const start = region.bid ?? region.min_sid
  const end = region.eid ?? region.max_sid
  if (start == null || end == null || end < start) return []
  return Array.from({ length: end - start + 1 }, (_, index) => start + index)
}

export function buildCrossSnapshotSummary(
  csvText: string,
  region: RegionRow,
  createdAt: string,
): LocalCrossSnapshot | null {
  const rows = parseCsv(csvText.replace(/^\uFEFF/, ''))
  const header = rows[0] || []
  const headerIndex = new Map(header.map((name, index) => [name.trim(), index]))
  const value = (row: string[], name: string) => row[headerIndex.get(name) ?? -1]?.trim() || ''

  const topUnions: LocalCrossTopUnion[] = rows.slice(1).map((row) => ({
    union_rank: optionalNumber(value(row, 'union_rank')),
    union_name: value(row, 'union_name'),
    unionId: value(row, 'unionId'),
    serverId: optionalNumber(value(row, 'serverId')),
    server_text: value(row, 'server_text'),
    union_fight_text: value(row, 'union_fight_text'),
    union_fight_raw: value(row, 'union_fight_raw'),
    amount: optionalNumber(value(row, 'amount')),
    leaderName: value(row, 'leaderName'),
    cross: ['true', '1'].includes(value(row, 'cross').toLowerCase()),
  })).filter((union) => Boolean(union.unionId || union.union_name))

  if (!topUnions.length) return null

  const crossServers = serverRange(region)
  return {
    regionId: region.id,
    region,
    output: {
      createdAt,
      crossServers,
      crossServerCount: crossServers.length,
      unionCount: topUnions.length,
      topN: topUnions.length,
      topUnions,
      memberCount: topUnions.reduce((sum, union) => sum + (union.amount || 0), 0),
    },
  }
}
