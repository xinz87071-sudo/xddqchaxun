import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CurrentRegionDefinition, MergeTier } from '../src/localData/types.ts'
import {
  createSupremeTierTracker,
  precedingSupremePeers,
  supremeTierKey,
  type SupremeTierRegion,
} from './supremeTierState.ts'

const SEQUENCE = 'servers:7:3114369'
const OTHER_SEQUENCE = 'servers:8:3114369'
let directory = ''

function definition(
  id: number,
  sequenceKey: string,
  bid: number,
  size: MergeTier,
  overrides: Partial<CurrentRegionDefinition> = {},
): CurrentRegionDefinition {
  return {
    id,
    sourceRegionIds: [id],
    name: `region-${id}`,
    displayName: `跨服-${id}`,
    sortOrder: id,
    bid,
    eid: bid + size - 1,
    minSid: 1,
    maxSid: size,
    size,
    bandLabel: size === 1 ? '不合区' : `${size}合区` as CurrentRegionDefinition['bandLabel'],
    sequenceKey,
    ...overrides,
  }
}

function stateFile() {
  return path.join(directory, 'supreme-tier.json')
}

async function waitForFilesystemTimestamp() {
  await new Promise(resolve => setTimeout(resolve, 25))
}

beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'supreme-tier-state-'))
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('durable supreme tier topology state', () => {
  it('writes a first baseline without claiming historic expansion and restores it after restart', async () => {
    const region = definition(1, SEQUENCE, 3_114_369, 16)
    const first = await createSupremeTierTracker({ file: stateFile() }).update([region], new Date('2026-11-10T12:00:00Z'))
    expect(first.regions).toHaveLength(1)
    expect(first.expandedKeys.size).toBe(0)

    const restarted = await createSupremeTierTracker({ file: stateFile() }).update([region], new Date('2026-11-11T12:00:00Z'))
    expect(restarted.expandedKeys.size).toBe(0)
    expect(JSON.parse(await readFile(stateFile(), 'utf8')).baseline).toEqual([
      { sequenceKey: SEQUENCE, bid: 3_114_369, eid: 3_114_384, mergeSize: 16 },
    ])
    expect(await readdir(directory)).toEqual(['supreme-tier.json'])
  })

  it('does not rewrite for daily checks or presentation/source identity changes', async () => {
    const tracker = createSupremeTierTracker({ file: stateFile() })
    const original = definition(1, SEQUENCE, 3_114_369, 16)
    await tracker.update([original], new Date('2026-11-10T12:00:00Z'))
    const widened = definition(2, SEQUENCE, 3_114_369, 32)
    const expanded = await tracker.update([widened], new Date('2026-11-20T12:00:00Z'))
    const key = supremeTierKey(expanded.regions[0])
    expect(expanded.expandedKeys.has(key)).toBe(true)

    const contents = await readFile(stateFile())
    const before = await stat(stateFile(), { bigint: true })
    await waitForFilesystemTimestamp()
    const renamed = definition(900, SEQUENCE, 3_114_369, 32, {
      name: 'renamed', displayName: '展示名变化', sourceRegionIds: [901, 902],
    })
    const same = await tracker.update([renamed], new Date('2026-11-21T12:00:00Z'))
    const after = await stat(stateFile(), { bigint: true })
    expect(same.expandedKeys.has(key)).toBe(true)
    expect(await readFile(stateFile())).toEqual(contents)
    expect(after.mtimeNs).toBe(before.mtimeNs)
    expect(await readdir(directory)).toEqual(['supreme-tier.json'])
  })

  it('does not infer a widening across different server sequences', async () => {
    const tracker = createSupremeTierTracker({ file: stateFile() })
    await tracker.update([definition(1, SEQUENCE, 3_114_369, 16)], new Date('2026-11-10T12:00:00Z'))
    const otherSequence = definition(2, OTHER_SEQUENCE, 3_114_369, 32)
    const snapshot = await tracker.update([otherSequence], new Date('2026-11-11T12:00:00Z'))
    expect(snapshot.expandedKeys.size).toBe(0)

    const peers = precedingSupremePeers({
      regions: [
        { ...scope(3, SEQUENCE, 3_114_337, 32), sequenceKey: SEQUENCE },
        { ...scope(4, OTHER_SEQUENCE, 3_114_369, 32), sequenceKey: OTHER_SEQUENCE },
      ],
      expandedKeys: new Set(),
    }, { ...scope(4, OTHER_SEQUENCE, 3_114_369, 32), sequenceKey: OTHER_SEQUENCE })
    expect(peers.map(peer => peer.id)).toEqual([])
  })

  it('detects 16-to-32 widenings, orders eligible peers nearest-first, and skips same-commit widened peers', async () => {
    const tracker = createSupremeTierTracker({ file: stateFile() })
    const old = [
      definition(1, SEQUENCE, 3_114_337, 32),
      definition(2, SEQUENCE, 3_114_369, 32),
      definition(3, SEQUENCE, 3_114_401, 16),
      definition(4, SEQUENCE, 3_114_417, 16),
      definition(5, SEQUENCE, 3_114_433, 16),
      definition(6, SEQUENCE, 3_114_449, 16),
    ]
    await tracker.update(old, new Date('2026-11-10T12:00:00Z'))

    const current = [
      definition(101, SEQUENCE, 3_114_337, 32),
      definition(102, SEQUENCE, 3_114_369, 32),
      definition(103, SEQUENCE, 3_114_401, 32),
      definition(104, SEQUENCE, 3_114_433, 32),
    ]
    const snapshot = await tracker.update(current, new Date('2026-11-11T12:00:00Z'))
    const expanded = new Set(snapshot.regions
      .filter(region => region.bid >= 3_114_401)
      .map(supremeTierKey))
    expect(snapshot.expandedKeys).toEqual(expanded)

    const target = snapshot.regions.find(region => region.bid === 3_114_433)!
    const peers = precedingSupremePeers(snapshot, target)
    expect(peers.map(peer => peer.bid)).toEqual([3_114_369, 3_114_337])
    expect(peers.every(peer => peer.mergeSize === target.mergeSize && peer.sequenceKey === target.sequenceKey)).toBe(true)
  })

  it('expires the borrowed/reference month at the Shanghai month boundary without a time-only write', async () => {
    const tracker = createSupremeTierTracker({ file: stateFile() })
    await tracker.update([definition(1, SEQUENCE, 3_114_369, 16)], new Date('2026-11-10T12:00:00Z'))
    const widened = definition(2, SEQUENCE, 3_114_369, 32)
    const expanded = await tracker.update([widened], new Date('2026-11-30T15:59:00Z'))
    const key = supremeTierKey(expanded.regions[0])
    expect(expanded.expandedKeys.has(key)).toBe(true)

    const contents = await readFile(stateFile())
    const before = await stat(stateFile(), { bigint: true })
    await waitForFilesystemTimestamp()
    const expired = await tracker.update([widened], new Date('2026-11-30T16:00:00Z'))
    const after = await stat(stateFile(), { bigint: true })
    expect(expired.expandedKeys.has(key)).toBe(false)
    expect(await readFile(stateFile())).toEqual(contents)
    expect(after.mtimeNs).toBe(before.mtimeNs)
  })

  it('does not turn shifted same-width bounds or empty/invalid inputs into width expansions or baseline wipes', async () => {
    const tracker = createSupremeTierTracker({ file: stateFile() })
    await tracker.update([definition(1, SEQUENCE, 3_114_369, 16)], new Date('2026-11-10T12:00:00Z'))
    const before = await readFile(stateFile())
    await tracker.update([], new Date('2026-11-11T12:00:00Z'))
    await tracker.update([definition(2, SEQUENCE, 3_114_369, 32, { eid: 3_114_385 })], new Date('2026-11-11T12:00:00Z'))
    expect(await readFile(stateFile())).toEqual(before)

    const shifted = await tracker.update([definition(3, SEQUENCE, 3_114_370, 16)], new Date('2026-11-12T12:00:00Z'))
    expect(shifted.expandedKeys.size).toBe(0)
  })

  it('fails closed on malformed persisted state instead of replacing it with a new baseline', async () => {
    await writeFile(stateFile(), '{not json')
    const before = await readFile(stateFile())
    const tracker = createSupremeTierTracker({ file: stateFile() })
    await expect(tracker.update([definition(1, SEQUENCE, 3_114_369, 16)], new Date('2026-11-10T12:00:00Z')))
      .rejects.toThrow(/Malformed supreme tier state JSON/)
    expect(await readFile(stateFile())).toEqual(before)
  })
})

function scope(id: number, sequenceKey: string, bid: number, mergeSize: MergeTier): SupremeTierRegion {
  return {
    id,
    name: `peer-${id}`,
    mergeSize,
    bid,
    eid: bid + mergeSize - 1,
    sourceRegionIds: [id],
    sequenceKey,
  }
}
