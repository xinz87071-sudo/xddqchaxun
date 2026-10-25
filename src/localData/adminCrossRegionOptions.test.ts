import { describe, expect, it } from 'vitest'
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
})
