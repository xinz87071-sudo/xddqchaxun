import { describe, expect, it } from 'vitest'
import { buildAdminCrossRegionOptions } from './adminCrossRegionOptions'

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
      sortOrder: 2421,
    }])
  })
})
