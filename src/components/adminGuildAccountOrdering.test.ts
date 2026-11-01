import { describe, expect, it } from 'vitest'
import type { SafeCrossAccount } from '../localData/types'
import { sortCrossAccountsByHomeMountain } from './adminGuildAccountViewModel'

function account(id: string, homeMountainSid: number | null, regionId = 1, serverId?: number): SafeCrossAccount {
  return { id, label: id, homeMountainSid, regionId, serverId, hasToken: false,
    hasLoginMaterial: false, createdAt: '2026-11-01T00:00:00Z' }
}

describe('sortCrossAccountsByHomeMountain', () => {
  it('sorts actual home mountains rather than cross-region IDs or manual scope', () => {
    const rows = [account('high', 184, 6), account('low', 147, 19)]
    rows[0].manualRatingScope = { minSid: 1, maxSid: 32, updatedAt: rows[0].createdAt }
    expect(sortCrossAccountsByHomeMountain(rows).map(row => row.id)).toEqual(['low', 'high'])
  })

  it('puts all unknown and invalid mountains last', () => {
    const rows = [account('null', null), account('zero', 0), account('negative', -1),
      account('fraction', 1.5), account('nan', Number.NaN), account('known', Number.MAX_SAFE_INTEGER)]
    expect(sortCrossAccountsByHomeMountain(rows)[0].id).toBe('known')
    expect(sortCrossAccountsByHomeMountain(rows)).toHaveLength(6)
  })

  it('uses server ID then name and ID for deterministic ties without mutating input', () => {
    const rows = [account('z', 10, 1, 310002), account('b', 10, 8, 310001),
      account('a', 10, 2, 310001), account('unknown-server', 10)]
    const original = [...rows]
    expect(sortCrossAccountsByHomeMountain(Object.freeze(rows)).map(row => row.id))
      .toEqual(['a', 'b', 'z', 'unknown-server'])
    expect(rows).toEqual(original)
    const sameName = [account('b', 1), account('a', 1)].map(row => ({ ...row, label: 'same' }))
    expect(sortCrossAccountsByHomeMountain(sameName).map(row => row.id)).toEqual(['a', 'b'])
  })
})
