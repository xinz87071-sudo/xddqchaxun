import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ReferenceUnionIndex, RegionMergeState, RegionRow } from '../src/localData/types.ts'
import { currentRegionForGuild } from './regionMergeProjection.ts'
import { selectSupremeScope } from './supremeLinesService.ts'
import { loadSupremeInferredCatalog } from './supremeInferredCatalog.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'supreme-inferred-catalog-'))
  roots.push(root)
  const paths = {
    regions: path.join(root, 'regions.json'),
    mountains: path.join(root, 'mountains.json'),
    reference: path.join(root, 'reference.json'),
    state: path.join(root, 'region-merge-state.json'),
  }
  const mountains: ReferenceUnionIndex = {
    mountains: [
      { sid: 1, name: '蓬莱山', bid: 310001, eid: 310020, serverCount: 20 },
      { sid: 2, name: '方丈山', bid: 310021, eid: 310052, serverCount: 32 },
    ],
  }
  const regions: RegionRow[] = [
    { id: 371, name: '蓬莱1-方丈12', bid: 310001, eid: 310032, min_sid: 1, max_sid: 2, sort_order: 1 },
    { id: 372, name: '方丈13-方丈16', bid: 310033, eid: 310036, min_sid: 2, max_sid: 2, size: 4, band_label: '4合区', sort_order: 2 },
  ]
  const reference: ReferenceUnionIndex = {
    ...mountains,
    regions: [
      { id: 371, size: 32, bandLabel: '32合区', label: '蓬莱山1-方丈山12', min_sid: 1, max_sid: 2 },
      { id: 372, size: 4, bandLabel: '4合区', label: '方丈山13-方丈山16', min_sid: 2, max_sid: 2 },
    ],
  }
  const state: RegionMergeState = {
    version: 2,
    updatedAt: '2026-10-01T00:00:00Z',
    regions: {
      '371': {
        minimumSize: 32, unionId: '3100010788', homeServerId: 310001,
        observedServerCount: 20, observedAt: '2026-10-01T00:00:00Z',
      },
      '372': {
        minimumSize: 4, unionId: '3100331234', homeServerId: 310033,
        observedServerCount: 4, observedAt: '2026-10-01T00:00:00Z',
      },
    },
  }
  await Promise.all([
    fs.writeFile(paths.regions, JSON.stringify(regions), 'utf8'),
    fs.writeFile(paths.mountains, JSON.stringify(mountains), 'utf8'),
    fs.writeFile(paths.reference, JSON.stringify(reference), 'utf8'),
    fs.writeFile(paths.state, JSON.stringify(state), 'utf8'),
  ])
  return { paths, regions, reference, state }
}

describe('Supreme inferred topology catalogue', () => {
  it('keeps exact scope 371 and a persisted 4-merge without changing inference state', async () => {
    const { paths, state } = await fixture()
    const persistedBefore = await fs.readFile(paths.state, 'utf8')

    const catalog = await loadSupremeInferredCatalog(paths)
    const region371 = currentRegionForGuild(catalog, 371, '3100010788')
    const scope371 = selectSupremeScope(region371)

    expect(scope371).toMatchObject({
      id: 371,
      mergeSize: 32,
      bid: 310001,
      eid: 310032,
      sourceRegionIds: [371],
    })
    expect(region371?.sequenceKey).toBe('servers:6:310001')
    expect(region371?.exportServerSequence).toMatchObject({
      sequenceKey: 'server-order:31:1', prefix: '31', start: 1, end: 32,
    })

    const region372 = currentRegionForGuild(catalog, 372, '3100331234')
    expect(selectSupremeScope(region372)).toMatchObject({
      id: 372,
      mergeSize: 4,
      bid: 310033,
      eid: 310036,
      sourceRegionIds: [372],
    })
    expect(region372?.sequenceKey).toBe('servers:6:310001')
    expect(await fs.readFile(paths.state, 'utf8')).toBe(persistedBefore)
    expect(catalog.state).toEqual(state)
  })

  it('reuses identical file versions and rebuilds after a topology input changes', async () => {
    const { paths, reference } = await fixture()
    const first = await loadSupremeInferredCatalog(paths)
    const unchanged = await loadSupremeInferredCatalog(paths)
    expect(unchanged).toBe(first)

    const updated: ReferenceUnionIndex = {
      ...reference,
      regions: [
        ...(reference.regions || []),
        { id: 373, size: 1, bandLabel: '不合区', label: '方丈山17', min_sid: 2, max_sid: 2 },
      ],
    }
    await fs.writeFile(paths.reference, JSON.stringify(updated), 'utf8')
    const rebuilt = await loadSupremeInferredCatalog(paths)

    expect(rebuilt).not.toBe(first)
    expect(rebuilt.regions.some(region => region.sourceRegionIds.includes(373))).toBe(true)
  })

  it('keeps a completed reference range in the prediction catalog with its canonical mountain sequence', async () => {
    const { paths, regions, reference } = await fixture()
    const added: RegionRow = { id: 1084, name: '方丈山17-方丈山32', min_sid: 2, max_sid: 2,
      size: 16, band_label: '16合区', sort_order: 3 }
    await fs.writeFile(paths.regions, JSON.stringify([...regions, added]), 'utf8')
    await fs.writeFile(paths.reference, JSON.stringify({ ...reference, regions: [...(reference.regions || []),
      { id: 1084, size: 16, bandLabel: '16合区', label: added.name, min_sid: 2, max_sid: 2 }] }), 'utf8')
    const before = await fs.readFile(paths.state, 'utf8')
    const catalog = await loadSupremeInferredCatalog(paths)
    const completed = currentRegionForGuild(catalog, 1084, '3100371234', 310037)
    expect(completed).toMatchObject({ exportBoundarySource: 'reference_range', sequenceKey: 'servers:6:310001',
      sequenceBaseServerId: 310001, bid: 310037, eid: 310052 })
    expect(selectSupremeScope(completed)).toMatchObject({ id: 1084, mergeSize: 16, bid: 310037, eid: 310052 })
    expect(catalog.currentBySourceId.get(1084)).toBe(completed)
    expect(await fs.readFile(paths.state, 'utf8')).toBe(before)
  })
})
