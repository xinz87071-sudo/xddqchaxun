const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatNumber } = require('../../services/format')
const theme = require('../../services/theme')
const share = require('../../services/share')
const { normalizeCrossRegion } = require('../../services/crossRegionCards')
const {
  buildMountainRangePresentation,
  clampMountainRange,
  commitMountainRangeDraft,
  normalizeMountainCatalog,
  updateMountainRange,
} = require('../../services/mountainRange')
const {
  buildCrossMergeStageButtons,
  buildCrossMergeStageSummaries,
} = require('../../services/mergeStages')

const ALL_ALLIANCE_TAGS = 'all'
const NO_ALLIANCE_TAG = 'none'

function normalizeRegion(row) {
  return normalizeCrossRegion(row)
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

function filterCrossRegions(rows, { query, minSid, maxSid, allianceTag, mergeTier = null }) {
  const keyword = String(query || '').trim().toLowerCase()
  const from = Math.min(minSid, maxSid)
  const to = Math.max(minSid, maxSid)

  return rows.flatMap((region) => {
    if (mergeTier != null && region.size !== mergeTier) return []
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
    rangeMinDraft: '1',
    rangeMaxDraft: '1',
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
    mergeTier: null,
    mergeStages: [],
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
      mergeTier: this.data.mergeTier,
    }
    this.setData({ loading: true, refreshing: false, rows: [], total: 0, error: '', accessDenied: false })
    try {
      await auth.ensureLogin()
      const result = await api.get(buildCrossRequestPath(request))
      if (loadId !== this._loadId) return
      const mountains = result.mountains
        ? normalizeMountainCatalog(result.mountains)
        : request.mountains || normalizeMountainCatalog(null)
      const previousMountains = request.mountains
      const previousRange = { minSid: request.rangeMin, maxSid: request.rangeMax }
      const previousWasFull = previousMountains
        && previousRange.minSid === previousMountains.minSid
        && previousRange.maxSid === previousMountains.maxSid
      let range = !previousMountains || previousWasFull
        ? { minSid: mountains.minSid, maxSid: mountains.maxSid }
        : clampMountainRange(previousRange, mountains)
      const mergeSummaries = buildCrossMergeStageSummaries(result.mergeRegions, mountains)
      let mergeTier = request.mergeTier
      if (mergeTier != null) {
        const selectedSummary = mergeSummaries.find((summary) => summary.tier === mergeTier)
        if (selectedSummary?.minSid != null && selectedSummary.maxSid != null) {
          range = { minSid: selectedSummary.minSid, maxSid: selectedSummary.maxSid }
        } else {
          mergeTier = null
          range = { minSid: mountains.minSid, maxSid: mountains.maxSid }
        }
      }
      const rangeChangedDuringLoad = Boolean(previousMountains)
        && (range.minSid !== previousRange.minSid || range.maxSid !== previousRange.maxSid)
      this._mergeSummaries = mergeSummaries
      this._allRows = (result.rows || []).map(normalizeRegion)
      const total = Math.max(0, Number(result.total) || 0)
      const nextRequest = {
        query: request.query,
        mountains,
        rangeMin: range.minSid,
        rangeMax: range.maxSid,
        mergeTier,
      }
      this.setData({
        loading: false,
        refreshing: this._allRows.length < total,
        mountains,
        mergeTier,
        mergeStages: buildCrossMergeStageButtons(mergeSummaries, mergeTier),
        ...buildMountainRangePresentation(range, mountains),
      }, () => {
        if (rangeChangedDuringLoad) {
          this.load()
          return
        }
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
      mergeTier: null,
      mergeStages: buildCrossMergeStageButtons(this._mergeSummaries || [], null),
      ...buildMountainRangePresentation({ minSid: mountains.minSid, maxSid: mountains.maxSid }, mountains),
    }, () => this.load())
  },

  selectMergeStage(event) {
    if (this.data.loading) return
    const tier = Number(event.currentTarget.dataset.tier)
    const stage = (this.data.mergeStages || []).find((item) => item.tier === tier && !item.disabled)
    if (!stage || stage.minSid == null || stage.maxSid == null) return
    this.setData({
      query: '',
      selectedAlliance: ALL_ALLIANCE_TAGS,
      allianceFilterOpen: false,
      mergeTier: tier,
      mergeStages: buildCrossMergeStageButtons(this._mergeSummaries || [], tier),
      ...buildMountainRangePresentation({ minSid: stage.minSid, maxSid: stage.maxSid }, this.data.mountains),
    }, () => this.load())
  },

  onRangeInput(event) {
    const source = event.currentTarget.dataset.rangeHandle === 'max' ? 'max' : 'min'
    this.setData({ [source === 'min' ? 'rangeMinDraft' : 'rangeMaxDraft']: String(event.detail.value ?? '') })
  },

  onRangeInputBlur(event) {
    this.commitRangeDraft(event.currentTarget.dataset.rangeHandle, event.detail.value)
  },

  onRangeInputConfirm(event) {
    this.commitRangeDraft(event.currentTarget.dataset.rangeHandle, event.detail.value)
  },

  commitRangeDraft(sourceValue, draftValue) {
    const mountains = this.data.mountains
    if (!mountains) return
    const source = sourceValue === 'max' ? 'max' : 'min'
    const current = { minSid: this.data.rangeMin, maxSid: this.data.rangeMax }
    const draft = draftValue == null
      ? (source === 'min' ? this.data.rangeMinDraft : this.data.rangeMaxDraft)
      : String(draftValue)
    const result = commitMountainRangeDraft(current, mountains, source, draft)
    if (!result.changed) {
      this.setData({ [source === 'min' ? 'rangeMinDraft' : 'rangeMaxDraft']: result.draft })
      return
    }
    this.setRangeValue(result.value, true)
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

  setRange(source, value, reload = false) {
    const mountains = this.data.mountains
    if (!mountains) return
    const range = updateMountainRange(
      { minSid: this.data.rangeMin, maxSid: this.data.rangeMax },
      mountains,
      source,
      value,
    )
    this.setRangeValue(range, reload)
  },

  setRangeValue(range, reload = false) {
    const mountains = this.data.mountains
    if (!mountains) return
    if (range.minSid === this.data.rangeMin && range.maxSid === this.data.rangeMax) {
      if (reload) this.load()
      return
    }
    this.setData({
      mergeTier: null,
      mergeStages: buildCrossMergeStageButtons(this._mergeSummaries || [], null),
      ...buildMountainRangePresentation(range, mountains),
    }, () => {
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
      mergeTier: this.data.mergeTier,
    })
    this.setData({
      rows,
      total: formatNumber(rows.length),
      ...buildFilterOptions(allRows, this.data.selectedAlliance),
    })
  },

  openGuild(event) {
    const alliance = event.detail?.row || event.currentTarget.dataset.alliance || {}
    const regionId = Number(alliance.regionId)
    const unionId = String(alliance.unionId || '')
    if (!Number.isInteger(regionId) || regionId < 1 || !unionId) return
    wx.navigateTo({ url: `/pages/guild-detail/index?regionId=${encodeURIComponent(regionId)}&unionId=${encodeURIComponent(unionId)}` })
  },

  goProfile() {
    wx.switchTab({ url: '/pages/profile/index' })
  },
})
