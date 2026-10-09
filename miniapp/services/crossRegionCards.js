const { formatNumber, formatPower } = require('./format')

function positiveId(value) {
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

function normalizeCrossRegion(row) {
  const region = row && typeof row === 'object' ? row : {}
  return {
    ...region,
    alliances: (Array.isArray(region.alliances) ? region.alliances : []).map((alliance) => ({
      ...alliance,
      // The display region can be a projected merge group; details belong to the source snapshot.
      regionId: positiveId(alliance.sourceRegionId) || positiveId(alliance.regionId) || positiveId(region.id),
      unionId: String(alliance.unionId || ''),
      memberCountText: formatNumber(alliance.memberCount == null ? 0 : alliance.memberCount),
      powerText: formatPower(alliance.totalPower),
      tagStyle: /^#[0-9a-f]{6}$/i.test(String(alliance.allianceTag?.color || ''))
        ? `color: ${alliance.allianceTag.color}; border-color: ${alliance.allianceTag.color};` : '',
    })),
  }
}

module.exports = { normalizeCrossRegion }
