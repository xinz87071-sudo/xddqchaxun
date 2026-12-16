const { formatNumber, formatPower } = require('./format')

const ALL_ALLIANCE_TAGS = 'all'
const NO_ALLIANCE_TAG = 'none'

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

function allianceTagKey(tag) {
  return tag?.name ? `${tag.name}\u001f${String(tag.color || '').toLowerCase()}` : ''
}

function matchesAllianceTag(tag, selected) {
  const key = allianceTagKey(tag)
  return selected === ALL_ALLIANCE_TAGS || (selected === NO_ALLIANCE_TAG ? !key : key === selected)
}

function buildAllianceTagFilterOptions(rows, selected = ALL_ALLIANCE_TAGS) {
  const options = new Map()
  for (const region of rows) {
    for (const guild of region.alliances || []) {
      const tag = guild.allianceTag
      const key = allianceTagKey(tag)
      if (!key || region.minSid == null || region.maxSid == null) continue
      const current = options.get(key)
      options.set(key, {
        key,
        name: tag.name,
        color: tag.color,
        minSid: Math.min(current?.minSid ?? region.minSid, region.minSid),
        maxSid: Math.max(current?.maxSid ?? region.maxSid, region.maxSid),
        count: (current?.count ?? 0) + 1,
      })
    }
  }
  const tags = [...options.values()].sort((left, right) => left.minSid - right.minSid || left.name.localeCompare(right.name, 'zh-CN'))
  const optionClass = key => `cross-filter-option${selected === key ? ' cross-filter-option--active' : ''}`
  return {
    allianceTags: tags.map((tag, index) => ({
      ...tag,
      tagStyle: /^#[0-9a-f]{6}$/i.test(String(tag.color || ''))
        ? `border-color:${tag.color};background-color:${tag.color}1c;` : '',
      summary: `${tag.minSid}-${tag.maxSid}山头 · ${tag.count}盟`,
      optionClass: `${optionClass(tag.key)}${tags.length % 2 === 1 && index === tags.length - 1 ? ' cross-filter-option--wide' : ''}`,
    })),
    allAllianceClass: optionClass(ALL_ALLIANCE_TAGS),
    noneAllianceClass: optionClass(NO_ALLIANCE_TAG),
    selectedAllianceLabel: selected === NO_ALLIANCE_TAG ? '无联盟' : options.get(selected)?.name || '全部联盟',
  }
}

module.exports = { normalizeCrossRegion, buildAllianceTagFilterOptions, matchesAllianceTag, ALL_ALLIANCE_TAGS, NO_ALLIANCE_TAG }
