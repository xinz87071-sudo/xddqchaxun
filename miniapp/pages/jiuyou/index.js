const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatNumber, formatPower } = require('../../services/format')
const theme = require('../../services/theme')
const share = require('../../services/share')

const MONTHLY_TIERS = [
  { value: 'divine', label: '神威' },
  { value: 'elite', label: '精锐' },
]
const GROUP_SCROLL_INSET = 12
const GROUP_SCROLL_TOLERANCE = 2

function halfLabel(value) {
  return value === 'upper' ? '上半区' : value === 'lower' ? '下半区' : value === 'final' ? '九幽决赛' : '—'
}

function tierLabel(value) {
  return value === 'divine' ? '神威' : value === 'elite' ? '精锐' : value || '分组'
}

function compareGroups(left, right) {
  const leftTier = left?.tier === 'divine' ? 0 : 1
  const rightTier = right?.tier === 'divine' ? 0 : 1
  if (leftTier !== rightTier) return leftTier - rightTier
  return String(left?.label || '').localeCompare(String(right?.label || ''), 'zh-CN', { numeric: true })
}

function normalizeAlliance(alliance) {
  return {
    ...alliance,
    powerText: formatPower(alliance.power),
    monthlyPointsText: formatNumber(alliance.monthlyPoints),
    weeklyPointsText: alliance.weeklyPoints == null ? '—' : `+${formatNumber(alliance.weeklyPoints)}`,
  }
}

function normalizeGroup(group) {
  const alliances = Array.isArray(group?.alliances) ? group.alliances.map(normalizeAlliance) : []
  return {
    ...group,
    alliances,
    allianceCount: alliances.length,
    allianceCountText: formatNumber(alliances.length),
    hasAlliances: alliances.length > 0,
    tierLabel: tierLabel(group?.tier),
  }
}

function normalizeCapture(capture) {
  if (!capture) return null
  const groups = Array.isArray(capture.groups) ? capture.groups.map(normalizeGroup).sort(compareGroups) : []
  return {
    ...capture,
    groups,
    halfLabel: halfLabel(capture.half),
    hasGroups: groups.length > 0,
  }
}

function forecastWeek(period, preferred) {
  const weeks = (period?.weeks || []).map(Number).filter(week => week > 0 && week < 4)
  return weeks.includes(Number(preferred)) ? Number(preferred) : Math.max(0, ...weeks)
}

function forecastGroups(data, scope) {
  if (!data || !scope || scope.half === 'final' || scope.weekIndex >= 4
    || data.eventMonth !== scope.eventMonth || Number(data.zone) !== Number(scope.zone)
    || data.half !== scope.half || Number(data.fromWeek) !== Number(scope.weekIndex)
    || Number(data.targetWeek) !== Number(scope.weekIndex) + 1 || !Array.isArray(data.groups)) return []
  return data.groups.map(group => normalizeGroup({
    label: group.label, tier: group.tier,
    alliances: (group.members || []).map(({ seed, name, power, guildPath }) => ({
      seedRank: seed, name, power, guildPath,
    })),
  })).sort(compareGroups)
}

function zoneBoard(board, request) {
  if (!board || (request.eventMonth && board.eventMonth !== request.eventMonth)
    || Number(board.zone) !== Number(request.zone) || !board.rows?.length) return null
  const range = board.mountainRange
  const mountain = (name, sid) => name ? `${name}（#${sid}）` : `#${sid}`
  return {
    eventMonth: board.eventMonth, zone: board.zone, weekIndex: board.weekIndex,
    range: range ? `${mountain(range.startName, range.minSid)} ～ ${mountain(range.endName, range.maxSid)}` : '山头范围暂缺',
    rows: board.rows.map(row => ({ ...row, powerText: formatPower(row.power), halfLabel: halfLabel(row.half) })),
  }
}

function flattenMonthly(monthly) {
  return (monthly?.rows || []).map((row) => ({
    ...row,
    alliances: Array.isArray(row.alliances) ? row.alliances.map(normalizeAlliance) : [],
    allianceCount: Array.isArray(row.alliances) ? row.alliances.length : 0,
    allianceCountText: formatNumber(Array.isArray(row.alliances) ? row.alliances.length : 0),
    key: `${row.zone}-${row.half}-${row.tier}`,
    halfLabel: halfLabel(row.half),
    tierLabel: tierLabel(row.tier),
    boardLabel: row.tier === 'divine' ? '月度积分' : '本周积分',
  }))
}

function optionIndex(options, value) {
  const index = options.findIndex((option) => String(option.value) === String(value))
  return index >= 0 ? index : 0
}

function selectedOption(options, value, fallbackValue) {
  return options.find((option) => String(option.value) === String(value))
    || options.find((option) => String(option.value) === String(fallbackValue))
    || options[0]
    || null
}

function captureScope(capture) {
  return capture ? [capture.eventMonth, capture.weekIndex, capture.zone, capture.half].join(':') : ''
}

function resolvedResultView(group, finalPhase, overrides) {
  if (!group.settled && !group.resultAvailable) return 'seed'
  return overrides?.get(group.label) ?? (finalPhase ? 'settled' : 'seed')
}

function presentGroup(group, resultView, finalPhase) {
  const alliances = [...group.alliances]
    .map((alliance) => ({
      ...alliance,
      isJiuyouChampion: Boolean(finalPhase && Number(alliance.finalRank) === 1),
      settlementStatusText: resultView === 'settled'
        ? alliance.finalRank != null || alliance.weeklyPoints != null
          ? '已读取结果'
          : '结果待补采'
        : alliance.qualified
          ? group.tier === 'divine' ? '晋级巅峰对决' : '晋级神威'
          : alliance.qualificationZone
            ? group.tier === 'divine' ? '当前前 6' : '当前前 12'
            : '排名累计中',
      settlementPointsLabel: group.tier === 'divine' ? '月度积分' : '本周积分',
      settlementRankLabel: group.tier === 'divine' ? '月榜' : '周榜',
    }))
  if (resultView === 'settled') {
    alliances.sort((left, right) => (Number(left.finalRank) || 99) - (Number(right.finalRank) || 99))
  }
  return {
    ...group,
    alliances,
    resultView,
    initialResultTabClass: resultView === 'seed' ? 'jiuyou-result-tab jiuyou-result-tab--active' : 'jiuyou-result-tab',
    settledResultTabClass: resultView === 'settled' ? 'jiuyou-result-tab jiuyou-result-tab--active' : 'jiuyou-result-tab',
    settlementPointsLabel: group.tier === 'divine' ? '月度积分' : '本周积分',
    settlementRankLabel: group.tier === 'divine' ? '月榜' : '周榜',
  }
}

function buildNavigationOptions({ navigation, capture, monthly, predictions, powerZones, view, eventMonth, weekIndex, finalPhase, zone, half, groupLabel, monthlyTier, resultOverrides }) {
  const periods = Array.isArray(navigation?.periods) ? navigation.periods : []
  const rows = Array.isArray(navigation?.rows) ? navigation.rows : []
  const periodOptions = periods.map((period) => ({ value: period.eventMonth, label: period.eventMonth }))
  if (view === 'power' && eventMonth && !periodOptions.some(item => item.value === eventMonth)) {
    periodOptions.unshift({ value: eventMonth, label: eventMonth })
  }
  const month = selectedOption(periodOptions, eventMonth, navigation?.eventMonth)?.value || ''
  const period = periods.find((item) => item.eventMonth === month)
  const weeks = Array.isArray(period?.weeks) ? period.weeks : []
  const finalWeeks = Array.isArray(period?.finalWeeks) ? period.finalWeeks : []
  const finalWeekIndex = Number(finalWeeks[finalWeeks.length - 1] || 0)
  const predicting = view === 'forecast'
  const inferredFinalPhase = view === 'groups' && Boolean(finalPhase || (capture?.half === 'final' && finalWeekIndex === Number(weekIndex || navigation?.weekIndex)))
  const weekOptions = predicting
    ? weeks.filter(value => Number(value) < 4).map(value => ({ value: String(value), label: `第 ${Number(value) + 1} 周预测` }))
    : [
    ...weeks.map((value) => ({ value: String(value), label: `第 ${value} 周` })),
    ...(finalWeekIndex ? [{ value: 'final', label: '九幽决赛' }] : []),
  ]
  const week = inferredFinalPhase
    ? finalWeekIndex
    : Number(selectedOption(weekOptions, weekIndex, navigation?.weekIndex)?.value || 0)
  const sourceRows = view === 'monthly' && monthly.length ? monthly : rows
  const zones = view === 'power' ? powerZones : sourceRows.map(row => row.zone)
  const zoneOptions = [...new Set(zones.map(Number).filter((value) => value > 0))]
    .sort((left, right) => left - right)
    .map((value) => ({ value: String(value), label: `第 ${value} 战区` }))
  const selectedZone = Number(selectedOption(zoneOptions, zone, capture?.zone)?.value || (view === 'power' ? zone || 1 : 0))
  const halfOptions = ['upper', 'lower']
    .filter((value) => rows.some((row) => Number(row.zone) === selectedZone && row.half === value))
    .map((value) => ({ value, label: halfLabel(value) }))
  const selectedHalf = inferredFinalPhase ? 'final' : selectedOption(halfOptions, half, capture?.half)?.value || ''
  const groups = predicting ? predictions || [] : view === 'groups' ? capture?.groups || [] : []
  const groupOptions = groups.map((group) => ({ value: group.label, label: group.label }))
  const selectedGroup = selectedOption(groupOptions, groupLabel, groups[0]?.label)?.value || ''
  const selectedGroupData = groups.find((group) => group.label === selectedGroup) || null
  const selectedResultView = selectedGroupData ? resolvedResultView(selectedGroupData, inferredFinalPhase, resultOverrides) : 'seed'
  const selectedTier = selectedOption(MONTHLY_TIERS, monthlyTier, 'divine')?.value || 'divine'

  return {
    eventMonth: month,
    weekIndex: week,
    finalPhase: inferredFinalPhase,
    zone: selectedZone,
    half: selectedHalf,
    groupLabel: selectedGroup,
    monthlyTier: selectedTier,
    resultView: selectedResultView,
    periodOptions,
    weekOptions,
    zoneOptions,
    halfOptions,
    groupOptions,
    monthlyTierOptions: MONTHLY_TIERS,
    selectedMonthIndex: optionIndex(periodOptions, month),
    selectedWeekIndex: optionIndex(weekOptions, inferredFinalPhase ? 'final' : week),
    selectedZoneIndex: optionIndex(zoneOptions, selectedZone),
    selectedHalfIndex: optionIndex(halfOptions, selectedHalf),
    selectedGroupIndex: optionIndex(groupOptions, selectedGroup),
    selectedMonthlyTierIndex: optionIndex(MONTHLY_TIERS, selectedTier),
    selectedMonthLabel: selectedOption(periodOptions, month)?.label || '暂无月份',
    selectedWeekLabel: selectedOption(weekOptions, inferredFinalPhase ? 'final' : week)?.label || '暂无周次',
    selectedZoneLabel: selectedOption(zoneOptions, selectedZone)?.label || '暂无战区',
    selectedHalfLabel: inferredFinalPhase ? '九幽决赛' : selectedOption(halfOptions, selectedHalf)?.label || '暂无半区',
    selectedGroupLabel: selectedOption(groupOptions, selectedGroup)?.label || '暂无分组',
    selectedMonthlyTierLabel: selectedOption(MONTHLY_TIERS, selectedTier)?.label || '暂无榜单',
    visibleGroups: groups.map((group) => presentGroup(group, resolvedResultView(group, inferredFinalPhase, resultOverrides), inferredFinalPhase)),
    monthlyRows: monthly.filter((row) => row.zone === selectedZone && row.tier === selectedTier),
  }
}

function buildJiuyouRequestPath({ eventMonth, weekIndex, zone, half, view }) {
  const params = []
  if (eventMonth) params.push(`eventMonth=${encodeURIComponent(eventMonth)}`)
  if (view === 'power') {
    params.push('view=power', `zone=${encodeURIComponent(zone)}`)
  }
  if (view === 'forecast') params.push('view=forecast')
  if (view === 'groups' || view === 'forecast') {
    if (Number(weekIndex) > 0) params.push(`weekIndex=${encodeURIComponent(weekIndex)}`)
    if (Number(zone) > 0) params.push(`zone=${encodeURIComponent(zone)}`)
    if (half === 'upper' || half === 'lower' || half === 'final') params.push(`half=${encodeURIComponent(half)}`)
  }
  return `/api/mini/data/jiuyou${params.length ? `?${params.join('&')}` : ''}`
}

function sharedJiuyouState(options = {}) {
  if (options.jy !== '1' && options.jy !== 1) return null
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(options.eventMonth || '')) return null
  const eventMonth = options.eventMonth
  const zone = /^[1-9]\d{0,2}$/.test(String(options.zone)) ? Number(options.zone) : 0
  if (zone > 20) return null
  if (options.view === 'monthly') return { eventMonth, zone, view: 'monthly', monthlyTier: options.monthlyTier === 'elite' ? 'elite' : 'divine', finalPhase: false, weekIndex: 0, half: '', groupLabel: '', resultView: 'seed' }
  if (options.view === 'power' && zone) return { eventMonth, zone, view: 'power', finalPhase: false, weekIndex: 0, half: '', groupLabel: '', resultView: 'seed' }
  if (options.view === 'forecast' && (!/^[1-3]$/.test(String(options.weekIndex)) || options.half === 'final')) return null
  if (!['groups', 'forecast'].includes(options.view) || !/^[1-4]$/.test(String(options.weekIndex)) || !zone || !['upper','lower','final'].includes(options.half)) return null
  let groupLabel = typeof options.group === 'string' ? options.group.slice(0, 300) : ''
  try { groupLabel = decodeURIComponent(groupLabel) } catch { /* It may already have been decoded by WeChat. */ }
  groupLabel = groupLabel.replace(/[\x00-\x1f\x7f]/g, '').slice(0, 80)
  return { eventMonth, zone, view: options.view, weekIndex: Number(options.weekIndex), half: options.half, finalPhase: options.half === 'final', groupLabel, resultView: options.result === 'settled' ? 'settled' : 'seed' }
}

function jiuyouShareMessage(data) {
  const base = share.createShareMessage()
  if (data.loading || data.refreshing || data.accessDenied || data.error || !data.eventMonth) return base
  const params = { jy: '1', eventMonth: data.eventMonth, view: data.view, zone: data.zone }
  if (data.view === 'monthly') params.monthlyTier = data.monthlyTier
  else if (data.view === 'power' && data.zoneBoard) params.zone = data.zoneBoard.zone
  else if (data.capture && data.groupLabel) Object.assign(params, { weekIndex: data.weekIndex, half: data.half, group: data.groupLabel, result: data.resultView })
  else return base
  if (!sharedJiuyouState(params)) return base
  const query = Object.keys(params).map(key => `${key}=${encodeURIComponent(params[key])}`).join('&')
  return { ...base, title: '九幽战场 · ' + ({ monthly: '月度榜单', groups: '分组详情', forecast: '下周预测', power: '战区战力榜' })[data.view], path: `/pages/jiuyou/index?${query}` }
}

function pickerOption(options, event) {
  return options[Number(event.detail.value)] || null
}

function firstAvailableHalf(rows, zone) {
  const match = (Array.isArray(rows) ? rows : []).find((row) => (
    Number(row?.zone) === Number(zone) && (row?.half === 'upper' || row?.half === 'lower' || row?.half === 'final')
  ))
  return match?.half || ''
}

function guildRouteFromPath(value) {
  const match = String(value || '').match(/^\/guild\/cross\/(\d+)\/([^/?#]+)$/)
  return match ? { regionId: Number(match[1]), unionId: match[2] } : null
}

Page({
  data: {
    loading: true,
    refreshing: false,
    error: '',
    accessDenied: false,
    view: 'groups',
    groupsVisible: false,
    monthlyVisible: false,
    groupsTabClass: 'jiuyou-tab jiuyou-tab--active',
    monthlyTabClass: 'jiuyou-tab',
    predictions: [],
    zoneBoard: null,
    powerZones: [],
    theme: 'light',
    capture: null,
    navigation: null,
    monthly: [],
    visibleGroups: [],
    monthlyRows: [],
    eventMonth: '',
    weekIndex: 0,
    zone: 1,
    half: 'upper',
    finalPhase: false,
    groupLabel: '',
    monthlyTier: 'divine',
    resultView: 'seed',
    periodOptions: [],
    weekOptions: [],
    zoneOptions: [],
    halfOptions: [],
    groupOptions: [],
    monthlyTierOptions: MONTHLY_TIERS,
    selectedMonthIndex: 0,
    selectedWeekIndex: 0,
    selectedZoneIndex: 0,
    selectedHalfIndex: 0,
    selectedGroupIndex: 0,
    selectedMonthlyTierIndex: 0,
    selectedMonthLabel: '暂无月份',
    selectedWeekLabel: '暂无周次',
    selectedZoneLabel: '暂无战区',
    selectedHalfLabel: '暂无半区',
    selectedGroupLabel: '暂无分组',
    selectedMonthlyTierLabel: '神威',
  },

  onShareAppMessage() {
    return jiuyouShareMessage(this.data || {})
  },

  onLoad(options = {}) {
    this._loadId = 0
    this._pointsVisit = api.newVisit?.()
    theme.syncPage(this)
    return this.openSharedScope(options) || this.load()
  },

  onHide() { this._pointsVisit = null },

  onShow() {
    const returning = this._pointsVisit === null
    if (returning) this._pointsVisit = api.newVisit?.()
    const entry = wx.getEnterOptionsSync?.()
    if (entry?.path?.replace(/^\//, '') === 'pages/jiuyou/index' && this.openSharedScope(entry.query)) return
    if (returning) this.load()
  },

  onUnload() {
    this._loadId = (this._loadId || 0) + 1
    this._groupOffsets = null
  },

  onResize() {
    this.measureGroupOffsets()
  },

  openSharedScope(options) {
    const scope = sharedJiuyouState(options || {})
    if (!scope) return false
    const fingerprint = JSON.stringify(scope)
    if (fingerprint === this._sharedFingerprint) return false
    this._sharedFingerprint = fingerprint
    this._pendingShare = scope
    this.setData(scope)
    return this.load()
  },

  async load({ retriedZone = false } = {}) {
    const loadId = (this._loadId || 0) + 1
    this._loadId = loadId
    this._groupOffsets = null
    this._lastGroupJump = null
    const request = {
      eventMonth: this.data.eventMonth,
      weekIndex: this.data.weekIndex,
      zone: this.data.zone,
      half: this.data.finalPhase ? 'final' : this.data.half,
      view: this.data.view,
    }
    const loading = !this.data.capture || request.view === 'forecast' || request.view === 'power'
    this.setData({ loading, refreshing: !loading, error: '', accessDenied: false, predictions: [], zoneBoard: null, monthlyVisible: false })
    try {
      await auth.ensureLogin()
      const result = await (this._pointsVisit
        ? api.get(buildJiuyouRequestPath(request), { visit: this._pointsVisit })
        : api.get(buildJiuyouRequestPath(request)))
      if (loadId !== this._loadId) return
      const shared = this._pendingShare
      this._pendingShare = null
      const capture = normalizeCapture(result.capture)
      if (shared?.view === 'groups' && (!capture || capture.eventMonth !== shared.eventMonth
        || Number(capture.weekIndex) !== shared.weekIndex || Number(capture.zone) !== shared.zone || capture.half !== shared.half)) {
        this.setData({ eventMonth: '', weekIndex: 0, zone: 1, half: 'upper', finalPhase: false, groupLabel: '', resultView: 'seed' })
        return this.load()
      }
      const predicting = request.view === 'forecast'
      const board = request.view === 'power' ? zoneBoard(result.zonePower, request) : null
      const powerZones = request.view !== 'power' ? [] : result.zonePower?.availableZones ?? [
        ...[...(result.monthly?.rows || []), ...(result.navigation?.rows || [])]
          .filter(row => row.half !== 'final').map(row => row.zone),
        ...(board ? [board.zone] : []),
      ]
      if (!retriedZone && powerZones.length && !powerZones.includes(request.zone)) {
        this.setData({ zone: Number(powerZones[0]) })
        return this.load({ retriedZone: true })
      }
      const matchesRequest = capture && (!request.eventMonth || capture.eventMonth === request.eventMonth)
        && (!request.weekIndex || Number(capture.weekIndex) === Number(request.weekIndex))
        && (!request.zone || Number(capture.zone) === Number(request.zone))
        && (!request.half || capture.half === request.half)
      const predictions = predicting && matchesRequest ? forecastGroups(result.forecast, capture) : []
      const previousScope = captureScope(this.data.capture)
      const scope = captureScope(capture)
      const scopeChanged = scope !== previousScope
      if (scopeChanged || !this._resultOverrides) this._resultOverrides = new Map()
      const linkedGroup = predicting ? predictions.find(group => group.label === shared?.groupLabel)
        : shared?.view === 'groups' && capture?.groups.find((group) => group.label === shared.groupLabel)
      if (linkedGroup) this._resultOverrides.set(linkedGroup.label, shared.resultView)
      this.setData({
        loading: false,
        refreshing: false,
        capture,
        predictions,
        zoneBoard: board,
        powerZones,
        navigation: result.navigation || null,
        monthly: flattenMonthly(result.monthly),
        groupLabel: linkedGroup?.label || (scopeChanged || shared ? '' : this.data.groupLabel),
      }, () => {
        if (loadId !== this._loadId) return
        this.applyFilterState(() => {
          if (loadId !== this._loadId) return
          this.measureGroupOffsets(linkedGroup || (previousScope && scopeChanged) ? this.data.selectedGroupIndex : null)
        })
      })
    } catch (error) {
      if (loadId !== this._loadId) return
      this.setData({
        loading: false,
        refreshing: false,
        capture: null,
        navigation: null,
        monthly: [],
        visibleGroups: [],
        monthlyRows: [],
        accessDenied: error?.response?.status === 403,
        error: api.pointsError?.(error) || '暂无可展示内容',
      })
    }
  },

  applyFilterState(callback) {
    const state = buildNavigationOptions({
      navigation: this.data.navigation,
      capture: this.data.capture,
      monthly: this.data.monthly,
      predictions: this.data.predictions,
      powerZones: this.data.powerZones,
      view: this.data.view,
      eventMonth: this.data.eventMonth,
      weekIndex: this.data.weekIndex,
      finalPhase: this.data.finalPhase,
      zone: this.data.zone,
      half: this.data.half,
      groupLabel: this.data.groupLabel,
      monthlyTier: this.data.monthlyTier,
      resultOverrides: this._resultOverrides,
    })
    this.setData({
      ...state,
      groupsVisible: ['groups', 'forecast'].includes(this.data.view) && Boolean(this.data.capture),
      monthlyVisible: this.data.view === 'monthly',
      groupsTabClass: this.data.view === 'groups' ? 'jiuyou-tab jiuyou-tab--active' : 'jiuyou-tab',
      monthlyTabClass: this.data.view === 'monthly' ? 'jiuyou-tab jiuyou-tab--active' : 'jiuyou-tab',
    }, callback)
  },

  measureGroupOffsets(jumpIndex = null) {
    if (!this.data.groupsVisible || this.data.refreshing || !this.data.visibleGroups.length || typeof wx.createSelectorQuery !== 'function') return
    const request = (this._groupMeasureId || 0) + 1
    this._groupMeasureId = request
    const loadId = this._loadId
    const query = wx.createSelectorQuery()
    query.selectAll('.jiuyou-weekly-group').boundingClientRect()
    query.selectViewport().scrollOffset()
    query.select('.jiuyou-page').boundingClientRect()
    query.exec(([panels, viewport, page]) => {
      if (request !== this._groupMeasureId || loadId !== this._loadId || !this.data.groupsVisible
        || !Array.isArray(panels) || panels.length !== this.data.visibleGroups.length
        || !Number.isFinite(viewport?.scrollTop) || panels.some((panel) => !Number.isFinite(panel?.top))) return
      const scrollTop = viewport.scrollTop
      const height = wx.getWindowInfo?.()?.windowHeight ?? wx.getSystemInfoSync?.()?.windowHeight
      const max = Number.isFinite(height) && Number.isFinite(page?.bottom)
        ? Math.max(0, page.bottom + scrollTop - height)
        : Infinity
      this._groupOffsets = { tops: panels.map((panel) => panel.top + scrollTop), max }
      if (jumpIndex === null || !Number.isFinite(this._groupOffsets.tops[jumpIndex]) || typeof wx.pageScrollTo !== 'function') return
      const target = Math.min(max, Math.max(0, this._groupOffsets.tops[jumpIndex] - GROUP_SCROLL_INSET))
      this._lastGroupJump = target
      wx.pageScrollTo({ scrollTop: target, duration: 0 })
    })
  },

  updateActiveGroup(index) {
    const group = this.data.visibleGroups[index]
    if (!group || index === this.data.selectedGroupIndex) return
    this.setData({
      groupLabel: group.label,
      selectedGroupLabel: group.label,
      selectedGroupIndex: index,
      resultView: group.resultView,
    })
  },

  onPageScroll({ scrollTop }) {
    if (!this.data.groupsVisible || this.data.refreshing || !this._groupOffsets || !Number.isFinite(scrollTop)) return
    if (Number.isFinite(this._lastGroupJump) && Math.abs(this._lastGroupJump - scrollTop) <= GROUP_SCROLL_TOLERANCE) return
    this._lastGroupJump = null
    const { tops, max } = this._groupOffsets
    if (max > 0 && scrollTop >= max - GROUP_SCROLL_TOLERANCE) {
      this.updateActiveGroup(tops.length - 1)
      return
    }
    let index = tops.length - 1
    while (index > 0 && tops[index] > scrollTop + GROUP_SCROLL_INSET + GROUP_SCROLL_TOLERANCE) index -= 1
    this.updateActiveGroup(index)
  },

  changeView(event) {
    const view = event.currentTarget.dataset.view || 'groups'
    if (view === this.data.view || !['groups', 'forecast', 'monthly', 'power'].includes(view)) return
    this._groupOffsets = null
    this._lastGroupJump = null
    this._pendingShare = null
    this._loadId = (this._loadId || 0) + 1
    const period = this.data.navigation?.periods?.find(item => item.eventMonth === this.data.eventMonth)
    const predicting = view === 'forecast'
    const available = this.data.navigation?.rows?.filter(item => item.zone === this.data.zone && item.half !== 'final') || []
    const nextHalf = available.find(item => item.half === this.data.half)?.half || available[0]?.half || 'upper'
    const half = predicting ? nextHalf : view === 'groups' ? this.data.half : ''
    const weekIndex = predicting ? forecastWeek(period, this.data.weekIndex) : this.data.weekIndex
    const zone = (view === 'power' || predicting) ? this.data.zone || 1 : this.data.zone
    const reload = view !== 'monthly' || this.data.loading || this.data.refreshing || !this.data.navigation
    this.setData({
      view, zone, groupLabel: '', half, weekIndex, finalPhase: false, resultView: 'seed',
      predictions: [], zoneBoard: null, visibleGroups: [], monthlyVisible: false, refreshing: false,
      groupsTabClass: view === 'groups' ? 'jiuyou-tab jiuyou-tab--active' : 'jiuyou-tab',
      monthlyTabClass: view === 'monthly' ? 'jiuyou-tab jiuyou-tab--active' : 'jiuyou-tab',
    })
    if (reload) return this.load()
    this.applyFilterState()
  },

  selectMonth(event) {
    const selected = pickerOption(this.data.periodOptions, event)
    if (!selected) return
    const period = (this.data.navigation?.periods || []).find((item) => item.eventMonth === selected.value)
    const weeks = Array.isArray(period?.weeks) ? period.weeks : []
    const weekIndex = this.data.view === 'forecast' ? forecastWeek(period) : Number(weeks[weeks.length - 1] || 0)
    const finalWeeks = Array.isArray(period?.finalWeeks) ? period.finalWeeks : []
    const finalPhase = this.data.view === 'groups' && finalWeeks.includes(weekIndex)
    this.setData({
      eventMonth: selected.value,
      weekIndex,
      zone: ['forecast', 'power'].includes(this.data.view) ? this.data.zone || 1 : 0,
      half: finalPhase ? 'final' : this.data.view === 'forecast' ? 'upper' : '',
      finalPhase,
      groupLabel: '',
      resultView: finalPhase ? 'settled' : 'seed',
    }, () => this.load())
  },

  selectWeek(event) {
    const selected = pickerOption(this.data.weekOptions, event)
    if (!selected) return
    const finalPhase = selected.value === 'final'
    const period = (this.data.navigation?.periods || []).find((item) => item.eventMonth === this.data.eventMonth)
    const finalWeeks = Array.isArray(period?.finalWeeks) ? period.finalWeeks : []
    const weekIndex = finalPhase ? Number(finalWeeks[finalWeeks.length - 1] || 0) : Number(selected.value)
    const predicting = this.data.view === 'forecast'
    this.setData({ weekIndex, zone: predicting ? this.data.zone : 0, half: predicting ? this.data.half : finalPhase ? 'final' : '', finalPhase, groupLabel: '', resultView: finalPhase ? 'settled' : 'seed' }, () => this.load())
  },

  selectZone(event) {
    const selected = pickerOption(this.data.zoneOptions, event)
    if (!selected) return
    if (this.data.view === 'monthly') {
      this.setData({ zone: Number(selected.value) }, () => this.applyFilterState())
      return
    }
    const zone = Number(selected.value)
    const half = this.data.finalPhase ? 'final' : firstAvailableHalf(this.data.navigation?.rows, zone)
    if (this.data.view === 'forecast' && half === 'final') return
    this.setData({ zone, half, groupLabel: '', resultView: this.data.finalPhase ? 'settled' : 'seed' }, () => this.load())
  },

  selectHalf(event) {
    const selected = pickerOption(this.data.halfOptions, event)
    if (!selected) return
    this.setData({ half: selected.value, groupLabel: '', resultView: 'seed' }, () => this.load())
  },

  selectGroup(event) {
    if (!this.data.groupsVisible || this.data.refreshing || !pickerOption(this.data.groupOptions, event)) return
    const index = Number(event.detail.value)
    this.updateActiveGroup(index)
    this.measureGroupOffsets(index)
  },

  selectMonthlyTier(event) {
    const selected = pickerOption(this.data.monthlyTierOptions, event)
    if (!selected) return
    this.setData({ monthlyTier: selected.value }, () => this.applyFilterState())
  },

  selectResult(event) {
    if (this.data.view !== 'groups' || !this.data.groupsVisible || this.data.refreshing) return
    const { view, groupIndex } = event.currentTarget.dataset
    const index = Number(groupIndex)
    const group = this.data.capture?.groups[index]
    const visibleGroup = this.data.visibleGroups[index]
    if (!group || !visibleGroup || (view !== 'seed' && view !== 'settled')
      || (view === 'settled' && !group.settled && !group.resultAvailable) || view === visibleGroup.resultView) return
    this._resultOverrides.set(group.label, view)
    const visibleGroups = [...this.data.visibleGroups]
    visibleGroups[index] = presentGroup(group, view, this.data.finalPhase)
    this._groupOffsets = null
    this._lastGroupJump = null
    this.setData({
      visibleGroups,
      ...(index === this.data.selectedGroupIndex ? { resultView: view } : {}),
    }, () => this.measureGroupOffsets())
  },

  openGuild(event) {
    const target = guildRouteFromPath(event.currentTarget.dataset.guildPath)
    if (!target || !Number.isInteger(target.regionId) || target.regionId < 1 || !target.unionId) return
    wx.navigateTo({ url: `/pages/guild-detail/index?regionId=${encodeURIComponent(target.regionId)}&unionId=${encodeURIComponent(target.unionId)}` })
  },

  goProfile() {
    wx.switchTab({ url: '/pages/profile/index' })
  },
})
