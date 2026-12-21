import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import type { MountainReference, RegionRow } from './types.ts'
import {
  buildAdminCrossRegionOptions,
  findAdminCrossRegionMountainRange,
} from './adminCrossRegionOptions'

describe('admin cross-region options', () => {
  it('keeps a later mountain searchable when its login server is derived from the public directory', () => {
    expect(buildAdminCrossRegionOptions([{
      id: 2421,
      name: '陈伯山1服',
      min_sid: 1019,
      max_sid: 1019,
      bid: 312036,
      eid: 312036,
    }])).toEqual([{
      id: 2421,
      name: '陈伯山1服',
      bid: 312036,
      eid: 312036,
      serverRange: '312036-312036',
      mountainRange: '1019',
      mountainMinSid: 1019,
      mountainMaxSid: 1019,
      sortOrder: 2421,
    }])
  })

  it('resolves the account scope from the selected cross-region grouping only', () => {
    const options = buildAdminCrossRegionOptions([
      {
        id: 7,
        name: '联动山头1-联动山头4',
        min_sid: 1000,
        max_sid: 1003,
        bid: 4310001,
        eid: 4310016,
      },
    ])

    expect(findAdminCrossRegionMountainRange(options, 7)).toEqual({ minSid: 1000, maxSid: 1003 })
    expect(findAdminCrossRegionMountainRange(options, 8)).toBeNull()
  })

  it('derives the default 32-merge mountain scope from the maintained region names', () => {
    const options = buildAdminCrossRegionOptions([
      { id: 371, name: '蓬莱1-方丈12', bid: 310001, eid: 310032 },
      { id: 372, name: '方丈13-瀛洲-泰山4', bid: 310033, eid: 310064 },
    ])

    expect(options[0]).toMatchObject({
      mountainRange: '1-2',
      mountainMinSid: 1,
      mountainMaxSid: 2,
    })
    expect(findAdminCrossRegionMountainRange(options, 371)).toEqual({ minSid: 1, maxSid: 2 })
    expect(findAdminCrossRegionMountainRange(options, 372)).toEqual({ minSid: 2, maxSid: 4 })
  })

  it('provides a 32-merge default range for every maintained cross region', () => {
    const regions = JSON.parse(fs.readFileSync(
      fileURLToPath(new URL('../../samples/regions.json', import.meta.url)),
      'utf8',
    ))
    const options = buildAdminCrossRegionOptions(regions)

    expect(options).toHaveLength(647)
    expect(options.every((option) => option.mountainMinSid != null && option.mountainMaxSid != null)).toBe(true)
    expect(options.find((option) => option.id === 898)).toMatchObject({
      name: '灵涧5-紫陌16',
      mountainRange: '1004-1005',
      mountainMinSid: 1004,
      mountainMaxSid: 1005,
    })
  })

  it('uses maintained physical server identity for sample region 911, not stale bounds or labels', () => {
    const regions = JSON.parse(fs.readFileSync(
      fileURLToPath(new URL('../../samples/regions.json', import.meta.url)),
      'utf8',
    )) as RegionRow[]
    const reference = JSON.parse(fs.readFileSync(
      fileURLToPath(new URL('../../samples/mountains.json', import.meta.url)),
      'utf8',
    )) as MountainReference
    const sampleRegion = regions.find((region) => region.id === 911)

    expect(sampleRegion).toMatchObject({ bid: 3120481, eid: 3120512, name: '云幻1-雨露12' })
    expect(buildAdminCrossRegionOptions([sampleRegion!], reference)[0]).toMatchObject({
      id: 911,
      mountainRange: '1025-1026',
      mountainMinSid: 1025,
      mountainMaxSid: 1026,
    })

    const staleNameAndBounds = {
      ...sampleRegion!,
      name: '陈伯山1-陈伯山12',
      min_sid: 1019,
      max_sid: 1019,
    }
    expect(buildAdminCrossRegionOptions([staleNameAndBounds], reference)[0]).toMatchObject({
      mountainRange: '1025-1026',
      mountainMinSid: 1025,
      mountainMaxSid: 1026,
    })
    // Without an explicit maintained reference, keep legacy fixture/caller behavior.
    expect(buildAdminCrossRegionOptions([staleNameAndBounds])[0]).toMatchObject({
      mountainRange: '1019',
      mountainMinSid: 1019,
      mountainMaxSid: 1019,
    })
  })

  it('uses the two workbook groups across the former linked slice and skips unknown windows', () => {
    const reference = JSON.parse(fs.readFileSync(
      fileURLToPath(new URL('../../samples/mountains.json', import.meta.url)),
      'utf8',
    )) as MountainReference

    const options = buildAdminCrossRegionOptions([
      { id: 1, name: '悟玄山1-通天山20', bid: 3120855, eid: 3120869, min_sid: 1044, max_sid: 1044 },
      { id: 2, name: '若月山1-若月山20', bid: 399001, eid: 399020, min_sid: 1041, max_sid: 1041 },
    ], reference)

    expect(options.map((option) => [option.mountainRange, option.mountainMinSid, option.mountainMaxSid]))
      .toEqual([['1043-1044', 1043, 1044], ['', null, null]])
  })
})
