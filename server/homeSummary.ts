export interface HomeCrossTopSummary {
  createdAt: string
  unionCount: number
  memberCount: number
}

export function buildHomeCatalogSummary(
  crossTop: HomeCrossTopSummary,
  fallbackLastUpdated = '',
) {
  return {
    allianceCount: crossTop.unionCount,
    memberCount: crossTop.memberCount,
    lastUpdated: crossTop.createdAt || fallbackLastUpdated,
  }
}

/** Homepage previews expose the same public top ten to every account tier. */
export function shouldUsePublicRankingPreview(
  previewRequested: boolean,
  hasPointsAccess: boolean,
  suppliedVisit: string,
) {
  return previewRequested || (hasPointsAccess && !suppliedVisit)
}
