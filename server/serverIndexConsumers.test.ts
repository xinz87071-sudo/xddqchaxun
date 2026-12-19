import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildPlayerServerCatalog, matchPlayerServers } from '../src/localData/playerServers.ts'
import { buildPhysicalServerIndex } from '../src/localData/physicalServerIndex.ts'
import { buildMountainBounds } from '../src/localData/ownedCrossRegions.ts'
import type { ReferenceUnionIndex } from '../src/localData/types.ts'
import { resolveRegistrationEntityTarget, resolveRegistrationTarget } from './registrationDiscovery.ts'

const reference = JSON.parse(readFileSync(new URL('../samples/mountains.json', import.meta.url), 'utf8')) as ReferenceUnionIndex

describe('complete physical-server index consumers', () => {
  it('keeps numeric group names distinct and uses exact endpoint IDs before stale card names', () => {
    const bounds = buildMountainBounds([
      { id: 1, name: '陈伯山1服-陈伯山12服' },
      { id: 2, name: '陈伯1服-通天山10服' },
      { id: 3, name: '区服3121081-区服3121131' },
      { id: 4, name: '旧范围', bid: 3121181, eid: 3121228 },
    ], reference)
    expect([...bounds.values()]).toEqual([
      { minSid: 1019, maxSid: 1019 }, { minSid: 1043, maxSid: 1044 },
      { minSid: 1055, maxSid: 1057 }, { minSid: 1060, maxSid: 1062 },
    ])
  })

  it('retains the original ordinals of partial mountain slices instead of restarting at one', () => {
    const catalog = buildPlayerServerCatalog([], [], reference)
    expect(matchPlayerServers('逐鹿山13服', catalog)).toEqual([{ id: 3120373, label: '逐鹿山13服' }])
    expect(matchPlayerServers('逐鹿山20服', catalog)).toEqual([{ id: 3120380, label: '逐鹿山20服' }])
    expect(matchPlayerServers('通天山10服', catalog)).toEqual([{ id: 3120870, label: '通天山10服' }])
    expect(matchPlayerServers('通天山20服', catalog)).toEqual([{ id: 3120880, label: '通天山20服' }])
  })

  it('allows source-local discovery without inventing a cross-region or using a mountain SID as its ID', () => {
    const index = buildPhysicalServerIndex(reference)
    expect(resolveRegistrationTarget([], '31209232549', null, index)).toMatchObject({
      serverId: 3120923,
      region: { id: 3120923, name: '混元山3服（源服）', bid: 3120923, eid: 3120923, source_kind: 'physical-server' },
    })
    expect(resolveRegistrationTarget([], '31299992549', null, index)).toBeNull()
  })

  it('preserves a confirmed cross-region before using a source-local discovery fallback', () => {
    const region = { id: 1500, name: '真实跨服', bid: 3120921, eid: 3120952 }
    const index = buildPhysicalServerIndex(reference)
    expect(resolveRegistrationTarget([region], '31209232549', null, index)).toEqual({ serverId: 3120923, region })
  })

  it('uses the new group numbers while preserving each exact server name', () => {
    const index = buildPhysicalServerIndex(reference)
    expect(index.size).toBe(21228)
    expect(index.get(3120373)).toMatchObject({ label: '逐鹿山13服', mountainSid: 1019 })
    expect(index.get(3120923)).toMatchObject({ label: '混元山3服', mountainSid: 1047, kind: 'mountain' })
    expect(index.get(3120855)).toMatchObject({ label: '陈伯1服', mountainSid: 1043 })
    expect(index.get(3120870)).toMatchObject({ label: '通天山10服', mountainSid: 1044 })
    expect(index.get(3199998)).toMatchObject({ label: '大千服', mountainSid: 1063, kind: 'unnumbered' })
    expect(index.get(3199999)).toMatchObject({ label: '大千1服', mountainSid: 1064, kind: 'unnumbered' })
    for (let id = 3121071; id <= 3121228; id++) {
      if (id === 3121079 || id === 3121130) expect(index.has(id)).toBe(false)
      else expect(index.get(id)?.label).toBe(`区服${id}`)
    }
    expect(resolveRegistrationTarget([], '31212281234', null, index)).toMatchObject({
      serverId: 3121228, region: { id: 3121228, source_kind: 'physical-server', name: '区服3121228（源服）' },
    })
    expect(resolveRegistrationTarget([], '31211301234', null, index)).toBeNull()
  })

  it('uses the same physical index when a credential player id has no cross-region row', () => {
    const index = buildPhysicalServerIndex(reference)
    expect(resolveRegistrationEntityTarget([], '31209231234567', index)).toMatchObject({
      serverId: 3120923,
      region: { source_kind: 'physical-server', id: 3120923 },
    })
  })

  it('finds an ordinary seven-digit server beyond the maintained cross catalog', () => {
    const catalog = buildPlayerServerCatalog([], [], reference)
    expect(matchPlayerServers('混元山3服', catalog)).toEqual([{ id: 3120923, label: '混元山3服' }])
    expect(matchPlayerServers('拂云山10服', catalog)).toEqual([{ id: 3121070, label: '拂云山10服' }])
  })

  it('uses authoritative ordinary names ahead of an abbreviated routing title', () => {
    const catalog = buildPlayerServerCatalog([
      { bid: 3120921, eid: 3120940, name: '错误1-错误20' },
    ], [], reference)
    expect(matchPlayerServers('混元山3服', catalog)).toEqual([{ id: 3120923, label: '混元山3服' }])
    expect(catalog.find(row => row.id === 3120923)?.label).toBe('混元山3服')
  })
})
