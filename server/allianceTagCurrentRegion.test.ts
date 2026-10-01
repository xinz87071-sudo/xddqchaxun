import { describe, expect, it } from 'vitest'
import { projectAllianceTagRows } from './allianceTagAdmin.ts'

describe('union-aware alliance tag mountain bounds', () => {
  it('retains physical identities but never applies a shared-source last-wins range', () => {
    const alliances = ['31201379940', '31201419942', '31201619943'].map((unionId, index) => ({
      allianceId: index + 1, allianceName: `fixture${index}`, regionId: 900,
      regionName: 'historical source', unionId, totalPower: '100', memberCount: 4,
    }))
    const sharedSourceRows = [
      { id: 900, name: 'A', min_sid: 1007, max_sid: 1007 },
      { id: 900, name: 'B', min_sid: 1008, max_sid: 1008 },
    ]
    const rows = projectAllianceTagRows(alliances, sharedSourceRows, new Map(), (alliance) => (
      alliance.unionId === alliances[0].unionId ? sharedSourceRows[0]
        : alliance.unionId === alliances[1].unionId ? sharedSourceRows[1] : null
    ))
    expect(rows.map(({ regionId, unionId, minSid, maxSid }) => ({ regionId, unionId, minSid, maxSid })))
      .toEqual([
        { regionId: 900, unionId: alliances[0].unionId, minSid: 1007, maxSid: 1007 },
        { regionId: 900, unionId: alliances[1].unionId, minSid: 1008, maxSid: 1008 },
        { regionId: 900, unionId: alliances[2].unionId, minSid: null, maxSid: null },
      ])
  })
})
