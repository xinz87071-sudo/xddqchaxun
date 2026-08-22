const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatNumber, formatPower } = require('../../services/format')
const theme = require('../../services/theme')
const share = require('../../services/share')

const ALL_ALLIANCE_TAGS = 'all'
const NO_ALLIANCE_TAG = 'none'

function normalizeRegion(row) {
  return {
    ...row,
    alliances: (row.alliances || []).map((alliance) => ({
      ...alliance,
      regionId: row.id,
      memberCountText: formatNumber(alliance.memberCount || 0),
      powerText: formatPower(alliance.totalPower),
    })),
  }
}

function normalizeMountains(mountains) {
  const first = Math.max(1, Math.trunc(Number(mountains?.minSid) || 1))
  const last = Math.max(first, Math.trunc(Number(mountains?.maxSid) || first))
  return {
    minSid: first,
    maxSid: last,
    names: Array.isArray(mountains?.names) ? mountains.names : [],
  }
}

function mountainLabel(sid, names) {
  const name = names[Math.max(0, Number(sid) - 1)]
  return name ? (String(name).endsWith('山') ? name : `${name}山`) : `山头 ${sid}`
}

function allianceTagKey(tag) {
  return tag?.name ? `${tag.name}\u001f${String(tag.color || '').toLowerCase()}` : ''
}

function tagStyle(tag) {
  if (!tag?.color) return ''
  const color = String(tag.color)
  return `--tag-color:${color};border-color:${color};background-color:${color}1c;`
}

function buildAllianceTagFilterOptions(rows) {
  const options = new Map()
  for (const region of rows) {
    for (const alliance of region.alliances || []) {
      if (!alliance.allianceTag || region.minSid == null || region.maxSid == null) continue
      const key = allianceTagKey(alliance.allianceTag)
      const current = options.get(key)
      options.set(key, {
        key,
        name: alliance.allianceTag.name,
        color: alliance.allianceTag.color,
        minSid: Math.min(current?.minSid ?? region.minSid, region.minSid),
        maxSid: Math.max(current?.maxSid ?? region.maxSid, region.maxSid),
        count: (current?.count ?? 0) + 1,
      })
    }
  }
  return [...options.values()].sort((left, right) => left.minSid - right.minSid || left.name.localeCompare(right.name, 'zh-CN'))
}

function filterCrossRegions(rows, { query, minSid, maxSid, allianceTag }) {
  const keyword = String(query || '').trim().toLowerCase()
  const from = Math.min(minSid, maxSid)
  const to = Math.max(minSid, maxSid)

  return rows.flatMap((region) => {
    const rangeMatches = region.minSid != null && region.maxSid != null && region.maxSid >= from && region.minSid <= to
    if (!rangeMatches) return []
    const regionMatchesKeyword = !keyword
      || String(region.label || '').toLowerCase().includes(keyword)
      || String(region.id || '').includes(keyword)
    const alliances = (region.alliances || []).filter((alliance) => {
      const tagMatches = allianceTag === ALL_ALLIANCE_TAGS
        || (allianceTag === NO_ALLIANCE_TAG
          ? !alliance.allianceTag
          : allianceTagKey(alliance.allianceTag) === allianceTag)
      const keywordMatches = regionMatchesKeyword
        || String(alliance.name || '').toLowerCase().includes(keyword)
        || String(alliance.unionId || '').includes(keyword)
      return tagMatches && keywordMatches
    })
    return alliances.length ? [{ ...region, alliances }] : []
  })
}

function updateMountainRange(current, mountains, source, rawValue) {
  const value = Number(rawValue)
  if (!Number.isFinite(value)) return current
  const next = Math.min(mountains.maxSid, Math.max(mountains.minSid, Math.trunc(value)))
  return source === 'min'
    ? { minSid: Math.min(next, current.maxSid), maxSid: current.maxSid }
    : { minSid: current.minSid, maxSid: Math.max(next, current.minSid) }
}

function buildRangePresentation(range, mountains) {
  const span = Math.max(1, mountains.maxSid - mountains.minSid)
  const minPercent = ((range.minSid - mountains.minSid) / span) * 100
  const maxPercent = ((range.maxSid - mountains.minSid) / span) * 100
  return {
    rangeMin: range.minSid,
    rangeMax: range.maxSid,
    rangeMinName: mountainLabel(range.minSid, mountains.names),
    rangeMaxName: mountainLabel(range.maxSid, mountains.names),
    rangeFillStyle: `left:${minPercent}%;right:${100 - maxPercent}%;`,
    rangeMinThumbStyle: `left:${minPercent}%;`,
    rangeMaxThumbStyle: `left:${maxPercent}%;`,
  }
}

function buildFilterOptions(rows, selectedAlliance) {
  const options = buildAllianceTagFilterOptions(rows)
  const optionCount = options.length + 2
  return {
    allianceTags: options.map((option, index) => ({
      ...option,
      tagStyle: tagStyle(option),
      summary: `${option.minSid}-${option.maxSid}山头 · ${option.count}盟`,
      optionClass: `cross-filter-option${selectedAlliance === option.key ? ' cross-filter-option--active' : ''}${optionCount % 2 === 1 && index === options.length - 1 ? ' cross-filter-option--wide' : ''}`,
    })),
    allAllianceClass: `cross-filter-option${selectedAlliance === ALL_ALLIANCE_TAGS ? ' cross-filter-option--active' : ''}`,
    noneAllianceClass: `cross-filter-option${selectedAlliance === NO_ALLIANCE_TAG ? ' cross-filter-option--active' : ''}`,
    selectedAllianceLabel: selectedAlliance === ALL_ALLIANCE_TAGS
      ? '全部'
      : selectedAlliance === NO_ALLIANCE_TAG
        ? '无联盟'
        : options.find((option) => option.key === selectedAlliance)?.name || '全部',
  }
}

function buildCrossRequestPath(input, offset = 0) {
  const params = ['limit=100']
  const query = String(input.query || '').trim()
  if (query) params.push(`q=${encodeURIComponent(query)}`)
  if (input.mountains) {
    params.push(`sid_min=${encodeURIComponent(input.rangeMin)}`)
    params.push(`sid_max=${encodeURIComponent(input.rangeMax)}`)
  }
  if (offset > 0) params.push(`offset=${encodeURIComponent(offset)}`)
  return `/api/mini/data/cross/regions?${params.join('&')}`
}

Page({
  data: {
    loading: true,
    refreshing: false,
    query: '',
    rows: [],
    total: 0,
    mountains: null,
    rangeMin: 1,
    rangeMax: 1,
    rangeMinName: '',
    rangeMaxName: '',
    rangeFillStyle: '',
    rangeMinThumbStyle: '',
    rangeMaxThumbStyle: '',
    allianceTags: [],
    selectedAlliance: ALL_ALLIANCE_TAGS,
    selectedAllianceLabel: '全部',
    allAllianceClass: 'cross-filter-option cross-filter-option--active',
    noneAllianceClass: 'cross-filter-option',
    allianceFilterOpen: false,
    error: '',
    accessDenied: false,
    theme: 'light',
  },

  onShareAppMessage() {
    return share.createShareMessage()
  },

  onLoad() {
    this._allRows = []
    this._loadId = 0
    theme.syncPage(this)
    this.load()
  },

  onReady() {
    this.measureRangeTrack()
  },

  async load() {
    const loadId = (this._loadId || 0) + 1
    this._loadId = loadId
    this._allRows = []
    const request = {
      query: this.data.query,
      mountains: this.data.mountains,
      rangeMin: this.data.rangeMin,
      rangeMax: this.data.rangeMax,
    }
    this.setData({ loading: true, refreshing: false, rows: [], total: 0, error: '', accessDenied: false })
    try {
      await auth.ensureLogin()
      const result = await api.get(buildCrossRequestPath(request))
      if (loadId !== this._loadId) return
      const mountains = normalizeMountains(result.mountains)
      const previousMountains = this.data.mountains
      const previousRange = { minSid: this.data.rangeMin, maxSid: this.data.rangeMax }
      const previousWasFull = previousMountains
        && previousRange.minSid === previousMountains.minSid
        && previousRange.maxSid === previousMountains.maxSid
      const range = !previousMountains || previousWasFull
        ? { minSid: mountains.minSid, maxSid: mountains.maxSid }
        : updateMountainRange(
          {
            minSid: Math.min(mountains.maxSid, Math.max(mountains.minSid, previousRange.minSid)),
            maxSid: Math.min(mountains.maxSid, Math.max(mountains.minSid, previousRange.maxSid)),
          },
          mountains,
          'max',
          previousRange.maxSid,
        )
      this._allRows = (result.rows || []).map(normalizeRegion)
      const total = Math.max(0, Number(result.total) || 0)
      const nextRequest = {
        query: request.query,
        mountains,
        rangeMin: range.minSid,
        rangeMax: range.maxSid,
      }
      this.setData({
        loading: false,
        refreshing: this._allRows.length < total,
        mountains,
        ...buildRangePresentation(range, mountains),
      }, () => {
        this.applyFilters()
        this.measureRangeTrack()
        if (this._allRows.length < total) void this.prefetchRemaining(loadId, nextRequest, this._allRows.length, total)
      })
    } catch (error) {
      if (loadId !== this._loadId) return
      const status = error?.response?.status
      this.setData({
        loading: false,
        refreshing: false,
        rows: [],
        total: 0,
        accessDenied: status === 403,
        error: '暂无可展示内容',
      })
    }
  },

  async prefetchRemaining(loadId, request, offset, total) {
    let nextOffset = offset
    while (loadId === this._loadId && nextOffset < total) {
      try {
        const result = await api.get(buildCrossRequestPath(request, nextOffset))
        if (loadId !== this._loadId) return
        const pageRows = (result.rows || []).map(normalizeRegion)
        if (!pageRows.length) break
        this._allRows.push(...pageRows)
        nextOffset += pageRows.length
        this.setData({ refreshing: nextOffset < total }, () => this.applyFilters())
      } catch {
        break
      }
    }
    if (loadId === this._loadId) this.setData({ refreshing: false })
  },

  onQueryInput(event) {
    this.setData({ query: String(event.detail.value || '') })
  },

  submitSearch() {
    this.load()
  },

  clearSearch() {
    this.setData({ query: '' }, () => this.load())
  },

  toggleAllianceFilter() {
    this.setData({ allianceFilterOpen: !this.data.allianceFilterOpen })
  },

  selectAlliance(event) {
    const selectedAlliance = event.currentTarget.dataset.alliance || ALL_ALLIANCE_TAGS
    this.setData({ selectedAlliance, allianceFilterOpen: false }, () => this.applyFilters())
  },

  resetFilters() {
    const mountains = this.data.mountains
    if (!mountains) return
    this.setData({
      query: '',
      selectedAlliance: ALL_ALLIANCE_TAGS,
      allianceFilterOpen: false,
      ...buildRangePresentation({ minSid: mountains.minSid, maxSid: mountains.maxSid }, mountains),
    }, () => this.load())
  },

  onRangeSliderTouch(event) {
    const touch = event.touches?.[0]
    const rect = this._rangeTrackRect
    if (!touch || !rect?.width) return
    const x = Number(touch.pageX ?? touch.clientX)
    if (!Number.isFinite(x)) return
    const percent = Math.min(1, Math.max(0, (x - rect.left) / rect.width))
    const mountains = this.data.mountains
    if (!mountains) return
    const span = Math.max(1, mountains.maxSid - mountains.minSid)
    const minPercent = (this.data.rangeMin - mountains.minSid) / span
    const maxPercent = (this.data.rangeMax - mountains.minSid) / span
    this._rangeHandle = Math.abs(percent - minPercent) <= Math.abs(percent - maxPercent) ? 'min' : 'max'
  },

  onRangeSliderChanging(event) {
    this.setRange(this._rangeHandle || 'min', event.detail.value)
  },

  onRangeSliderChanged(event) {
    this.setRange(this._rangeHandle || 'min', event.detail.value, true)
  },

  onRangeInputBlur(event) {
    this.setRange(event.currentTarget.dataset.rangeHandle || 'min', event.detail.value, true)
  },

  setRange(source, value, reload = false) {
    const mountains = this.data.mountains
    if (!mountains) return
    const range = updateMountainRange(
      { minSid: this.data.rangeMin, maxSid: this.data.rangeMax },
      mountains,
      source,
      value,
    )
    if (range.minSid === this.data.rangeMin && range.maxSid === this.data.rangeMax) {
      if (reload) this.load()
      return
    }
    this.setData(buildRangePresentation(range, mountains), () => {
      if (reload) this.load()
      else this.applyFilters()
    })
  },

  measureRangeTrack() {
    if (!this.data.mountains) return
    wx.createSelectorQuery().select('.cross-range-track').boundingClientRect((rect) => {
      this._rangeTrackRect = rect || null
    }).exec()
  },

  applyFilters() {
    const allRows = this._allRows || []
    const rows = filterCrossRegions(allRows, {
      query: this.data.query,
      minSid: this.data.rangeMin,
      maxSid: this.data.rangeMax,
      allianceTag: this.data.selectedAlliance,
    })
    this.setData({
      rows,
      total: formatNumber(rows.length),
      ...buildFilterOptions(allRows, this.data.selectedAlliance),
    })
  },

  openGuild(event) {
    const alliance = event.currentTarget.dataset.alliance || {}
    const regionId = Number(alliance.regionId)
    const unionId = String(alliance.unionId || '')
    if (!Number.isInteger(regionId) || regionId < 1 || !unionId) return
    wx.navigateTo({ url: `/pages/guild-detail/index?regionId=${encodeURIComponent(regionId)}&unionId=${encodeURIComponent(unionId)}` })
  },

  goProfile() {
    wx.switchTab({ url: '/pages/profile/index' })
  },
})
