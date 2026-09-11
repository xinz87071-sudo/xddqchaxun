import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { buildPlayerServerCatalog, matchPlayerServers, playerServerLabel, resolvePlayerServerBatch } from './playerServers'

describe('player server catalog', () => {
  const regions = [
    { bid: 311089, eid: 311120, name: '碣石9-雁门20' },
    { bid: 3109993, eid: 3110024, name: '甲山13-乙山-丙山4' },
    { bid: 3104993, eid: 3105024, name: '孟章13-南陆-龙翼4' },
  ]
  it('maps exact personal servers, including seven digit IDs', () => {
    const catalog = buildPlayerServerCatalog(regions)
    expect(playerServerLabel(311099, catalog)).toBe('碣石山19服')
    expect(playerServerLabel(3110001, catalog)).toBe('乙山1服')
    expect(playerServerLabel(3105001, catalog)).toBe('南陆山1服')
    expect(playerServerLabel(315001, catalog)).toBe('')
    expect(playerServerLabel(999, catalog)).toBe('')
    expect(playerServerLabel(null, catalog)).toBe('')
  })
  it('normalizes spaces and mountain suffix without matching server 119', () => {
    const catalog = buildPlayerServerCatalog(regions)
    expect(matchPlayerServers('碣石山 19服', catalog).map(x => x.id)).toEqual([311099])
    expect(matchPlayerServers('碣石19服', catalog).map(x => x.id)).toEqual([311099])
    expect(matchPlayerServers('碣石', catalog)).toHaveLength(12)
  })
  it('does not invent names for inconsistent or conflicting catalog ranges', () => {
    expect(buildPlayerServerCatalog([{ bid: 311089, eid: 311120, name: '碣石1-雁门20' }])).toEqual([])
    const catalog = buildPlayerServerCatalog([...regions, { bid: 311089, eid: 311120, name: '其他9-雁门20' }])
    expect(playerServerLabel(311099, catalog)).toBe('')
  })
  it('uses complete maintained names instead of abbreviated cross-region titles', () => {
    const stored = [{ bid: 311153, eid: 311184, name: '番条13-东始-金星4' }]
    const display = [{ bid: 311153, eid: 311184, name: '番条山13-金星山4' }, { bid: 311185, eid: 311216, name: '金星5-泰威16' }]
    const catalog = buildPlayerServerCatalog(stored, display)
    expect(playerServerLabel(311183, catalog)).toBe('金星山3服')
    expect(playerServerLabel(311161, catalog)).toBe('东始山1服')
    expect(playerServerLabel(311185, catalog)).toBe('金星山5服')
    expect(catalog).toHaveLength(64)
  })
  it('preserves every maintained sample range and never changes its ID width', () => {
    const samples = JSON.parse(readFileSync(new URL('../../samples/regions.json', import.meta.url), 'utf8'))
    for (const region of samples) {
      const rows = buildPlayerServerCatalog([region])
      if (region.name.includes('X')) continue
      expect(rows.length, region.name).toBe(region.eid - region.bid + 1)
      expect(rows[0].id, region.name).toBe(region.bid)
      expect(rows.at(-1)!.id, region.name).toBe(region.eid)
    }
  })
})

describe('batch personal servers', () => {
  const samples = JSON.parse(readFileSync(new URL('../../samples/regions.json', import.meta.url), 'utf8'))
  const catalog = buildPlayerServerCatalog(samples)
  it('resolves all nine user-supplied servers including adjacent names', () => {
    const result = resolvePlayerServerBatch('金星山6服 鹿蹄山11服 鹿蹄山15服朝歌山18服 琴鼓山15服 倚帝山15服倚帝山19服 风伯山2服 洞庭山1服', catalog)
    expect(result.unresolved).toEqual([])
    expect(result.servers.map(row => row.label)).toEqual(['金星山6服', '鹿蹄山11服', '鹿蹄山15服', '朝歌山18服', '琴鼓山15服', '倚帝山15服', '倚帝山19服', '风伯山2服', '洞庭山1服'])
  })
  it('accepts delimiters, inner spaces, optional mountain suffix and deduplicates', () => {
    const result = resolvePlayerServerBatch('蓬莱山 1 服，蓬莱1服、蓬莱山2服;\n蓬莱山3服\t蓬莱山4服', catalog)
    expect(result.servers.map(row => row.id)).toEqual([310001, 310002, 310003, 310004])
    expect(result.duplicateCount).toBe(1)
    expect(result.unresolved).toEqual([])
  })
  it('reports every unknown fragment, invalid format and ambiguous name without guessing', () => {
    const result = resolvePlayerServerBatch('未知山1服 碣石山119服 蓬莱山1服 漏号山 尾注', [...catalog, { id: 888, label: '蓬莱山1服' }])
    expect(result.servers).toEqual([])
    expect(result.unresolved.map(row => row.input)).toEqual(['未知山1服', '碣石山119服', '蓬莱山1服', '漏号山', '尾注'])
    expect(result.unresolved[2].reason).toBe('匹配到多个区服')
  })
  it('rejects empty or oversized batches instead of truncating', () => {
    expect(() => resolvePlayerServerBatch('  ', catalog)).toThrow()
    expect(() => resolvePlayerServerBatch('蓬莱山1服'.repeat(501), catalog)).toThrow()
    expect(() => resolvePlayerServerBatch(Array(201).fill('蓬莱山1服').join(' '), catalog)).toThrow()
  })
})
