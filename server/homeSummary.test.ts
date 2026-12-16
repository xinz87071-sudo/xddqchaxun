import { describe, expect, it } from 'vitest'
import { buildHomeCatalogSummary, shouldUsePublicRankingPreview } from './homeSummary.ts'

describe('homepage data responses', () => {
  it('builds the public catalog summary from cross-server totals', () => {
    expect(buildHomeCatalogSummary({ createdAt: '2026-12-16 10:00:00', unionCount: 47, memberCount: 1200 }))
      .toEqual({ allianceCount: 47, memberCount: 1200, lastUpdated: '2026-12-16 10:00:00' })
  })

  it('keeps the database timestamp as a fallback when snapshots have no date', () => {
    expect(buildHomeCatalogSummary({ createdAt: '', unionCount: 0, memberCount: 0 }, '2026-12-15'))
      .toEqual({ allianceCount: 0, memberCount: 0, lastUpdated: '2026-12-15' })
  })

  it('limits requested home previews to public top ten and preserves visit charging rules otherwise', () => {
    expect(shouldUsePublicRankingPreview(true, false, 'visit-123')).toBe(true)
    expect(shouldUsePublicRankingPreview(true, true, 'visit-123')).toBe(true)
    expect(shouldUsePublicRankingPreview(false, true, '')).toBe(true)
    expect(shouldUsePublicRankingPreview(false, true, 'visit-123')).toBe(false)
    expect(shouldUsePublicRankingPreview(false, false, '')).toBe(false)
  })
})
