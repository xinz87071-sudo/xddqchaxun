import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildPlayerServerCatalog, matchPlayerServers } from '../src/localData/playerServers.ts'
import { buildPhysicalServerIndex } from '../src/localData/physicalServerIndex.ts'
import type { ReferenceUnionIndex } from '../src/localData/types.ts'
import { resolveRegistrationEntityTarget, resolveRegistrationTarget } from './registrationDiscovery.ts'

const reference = JSON.parse(readFileSync(new URL('../samples/mountains.json', import.meta.url), 'utf8')) as ReferenceUnionIndex

describe('complete physical-server index consumers', () => {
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

  it('keeps the confirmed linked slice outside ordinary mountain SID numbering', () => {
    const index = buildPhysicalServerIndex(reference)
    expect(index.get(3120923)).toMatchObject({ label: '混元山3服', mountainSid: 1048, kind: 'mountain' })
    expect(index.get(3120855)).toMatchObject({ label: '陈伯1服', mountainSid: null, kind: 'special-linked' })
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
