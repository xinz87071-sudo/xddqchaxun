const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatNumber, formatPower } = require('../../services/format')
const theme = require('../../services/theme')
const share = require('../../services/share')

const MONTHLY_TIERS = [
  { value: 'divine', label: '神威' },
  { value: 'elite', label: '精锐' },
]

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
  return String(left?.label || '').localeCompare(String(right?.label || ''), 'zh-CN')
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
    settlementPointsLabel: group.tier === 'divine' ? '月度积分' : '本周积分',
    settlementRankLabel: group.tier === 'divine' ? '月榜' : '周榜',
  }
}

function buildNavigationOptions({ navigation, capture, monthly, view, eventMonth, weekIndex, finalPhase, zone, half, groupLabel, monthlyTier, resultView }) {
  const periods = Array.isArray(navigation?.periods) ? navigation.periods : []
  const rows = Array.isArray(navigation?.rows) ? navigation.rows : []
  const periodOptions = periods.map((period) => ({ value: period.eventMonth, label: period.eventMonth }))
  const month = selectedOption(periodOptions, eventMonth, navigation?.eventMonth)?.value || ''
  const period = periods.find((item) => item.eventMonth === month)
  const weeks = Array.isArray(period?.weeks) ? period.weeks : []
  const finalWeeks = Array.isArray(period?.finalWeeks) ? period.finalWeeks : []
  const finalWeekIndex = Number(finalWeeks[finalWeeks.length - 1] || 0)
  const inferredFinalPhase = Boolean(finalPhase || (capture?.half === 'final' && finalWeekIndex === Number(weekIndex || navigation?.weekIndex)))
  const weekOptions = [
    ...weeks.map((value) => ({ value: String(value), label: `第 ${value} 周` })),
    ...(finalWeekIndex ? [{ value: 'final', label: '九幽决赛' }] : []),
  ]
  const week = inferredFinalPhase
    ? finalWeekIndex
    : Number(selectedOption(weekOptions, weekIndex, navigation?.weekIndex)?.value || 0)
  const sourceRows = view === 'monthly' && monthly.length ? monthly : rows
  const zoneOptions = [...new Set(sourceRows.map((row) => Number(row.zone)).filter((value) => value > 0))]
    .sort((left, right) => left - right)
    .map((value) => ({ value: String(value), label: `第 ${value} 战区` }))
  const selectedZone = Number(selectedOption(zoneOptions, zone, capture?.zone)?.value || 0)
  const halfOptions = ['upper', 'lower']
    .filter((value) => rows.some((row) => Number(row.zone) === selectedZone && row.half === value))
    .map((value) => ({ value, label: halfLabel(value) }))
  const selectedHalf = inferredFinalPhase ? 'final' : selectedOption(halfOptions, half, capture?.half)?.value || ''
  const groups = Array.isArray(capture?.groups) ? capture.groups : []
  const groupOptions = groups.map((group) => ({ value: group.label, label: group.label }))
  const selectedGroup = selectedOption(groupOptions, groupLabel, groups[0]?.label)?.value || ''
  const selectedGroupData = groups.find((group) => group.label === selectedGroup) || null
  const selectedResultView = (selectedGroupData?.settled || selectedGroupData?.resultAvailable) && resultView === 'settled' ? 'settled' : 'seed'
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
    visibleGroups: selectedGroupData ? [presentGroup(selectedGroupData, selectedResultView, inferredFinalPhase)] : [],
    monthlyRows: monthly.filter((row) => row.zone === selectedZone && row.tier === selectedTier),
    initialResultTabClass: selectedResultView === 'seed' ? 'jiuyou-result-tab jiuyou-result-tab--active' : 'jiuyou-result-tab',
    settledResultTabClass: selectedResultView === 'settled' ? 'jiuyou-result-tab jiuyou-result-tab--active' : 'jiuyou-result-tab',
  }
}

function buildJiuyouRequestPath({ eventMonth, weekIndex, zone, half, view }) {
  const params = []
  if (eventMonth) params.push(`eventMonth=${encodeURIComponent(eventMonth)}`)
  if (view === 'groups') {
    if (Number(weekIndex) > 0) params.push(`weekIndex=${encodeURIComponent(weekIndex)}`)
    if (Number(zone) > 0) params.push(`zone=${encodeURIComponent(zone)}`)
    if (half === 'upper' || half === 'lower' || half === 'final') params.push(`half=${encodeURIComponent(half)}`)
  }
  return `/api/mini/data/jiuyou${params.length ? `?${params.join('&')}` : ''}`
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
    initialResultTabClass: 'jiuyou-result-tab jiuyou-result-tab--active',
    settledResultTabClass: 'jiuyou-result-tab',
  },

  onShareAppMessage() {
    return share.createShareMessage()
  },

  onLoad() {
    this._loadId = 0
    this._defaultedFinalScope = ''
    theme.syncPage(this)
    this.load()
  },

  async load() {
    const loadId = (this._loadId || 0) + 1
    this._loadId = loadId
    const request = {
      eventMonth: this.data.eventMonth,
      weekIndex: this.data.weekIndex,
      zone: this.data.zone,
      half: this.data.finalPhase ? 'final' : this.data.half,
      view: this.data.view,
    }
    this.setData({ loading: !this.data.capture, refreshing: Boolean(this.data.capture), error: '', accessDenied: false })
    try {
      await auth.ensureLogin()
      const result = await api.get(buildJiuyouRequestPath(request))
      if (loadId !== this._loadId) return
      const capture = normalizeCapture(result.capture)
      const selectedGroup = capture?.groups.find((group) => group.label === this.data.groupLabel) || capture?.groups[0]
      const finalScope = capture?.half === 'final' && selectedGroup?.settled
        ? [capture.eventMonth, capture.weekIndex, capture.zone, selectedGroup.label].join(':')
        : ''
      const shouldDefaultFinalSettlement = Boolean(finalScope && finalScope !== this._defaultedFinalScope)
      this._defaultedFinalScope = finalScope
      this.setData({
        loading: false,
        refreshing: false,
        capture,
        navigation: result.navigation || null,
        monthly: flattenMonthly(result.monthly),
        resultView: shouldDefaultFinalSettlement ? 'settled' : this.data.resultView,
      }, () => this.applyFilterState())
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
        error: '暂无可展示内容',
      })
    }
  },

  applyFilterState() {
    const state = buildNavigationOptions({
      navigation: this.data.navigation,
      capture: this.data.capture,
      monthly: this.data.monthly,
      view: this.data.view,
      eventMonth: this.data.eventMonth,
      weekIndex: this.data.weekIndex,
      finalPhase: this.data.finalPhase,
      zone: this.data.zone,
      half: this.data.half,
      groupLabel: this.data.groupLabel,
      monthlyTier: this.data.monthlyTier,
      resultView: this.data.resultView,
    })
    this.setData({
      ...state,
      groupsVisible: this.data.view === 'groups' && Boolean(this.data.capture),
      monthlyVisible: this.data.view === 'monthly',
      groupsTabClass: this.data.view === 'groups' ? 'jiuyou-tab jiuyou-tab--active' : 'jiuyou-tab',
      monthlyTabClass: this.data.view === 'monthly' ? 'jiuyou-tab jiuyou-tab--active' : 'jiuyou-tab',
    })
  },

  changeView(event) {
    const view = event.currentTarget.dataset.view || 'groups'
    if (view === this.data.view) return
    this.setData({ view, groupLabel: '', half: view === 'monthly' ? '' : this.data.half, finalPhase: view === 'monthly' ? false : this.data.finalPhase, resultView: 'seed' }, () => {
      if (view === 'groups') this.load()
      else this.applyFilterState()
    })
  },

  selectMonth(event) {
    const selected = pickerOption(this.data.periodOptions, event)
    if (!selected) return
    const period = (this.data.navigation?.periods || []).find((item) => item.eventMonth === selected.value)
    const weeks = Array.isArray(period?.weeks) ? period.weeks : []
    const weekIndex = Number(weeks[weeks.length - 1] || 0)
    const finalWeeks = Array.isArray(period?.finalWeeks) ? period.finalWeeks : []
    const finalPhase = finalWeeks.includes(weekIndex)
    this.setData({
      eventMonth: selected.value,
      weekIndex,
      zone: 0,
      half: finalPhase ? 'final' : '',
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
    this.setData({ weekIndex, zone: 0, half: finalPhase ? 'final' : '', finalPhase, groupLabel: '', resultView: finalPhase ? 'settled' : 'seed' }, () => this.load())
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
    this.setData({ zone, half, groupLabel: '', resultView: this.data.finalPhase ? 'settled' : 'seed' }, () => this.load())
  },

  selectHalf(event) {
    const selected = pickerOption(this.data.halfOptions, event)
    if (!selected) return
    this.setData({ half: selected.value, groupLabel: '', resultView: 'seed' }, () => this.load())
  },

  selectGroup(event) {
    const selected = pickerOption(this.data.groupOptions, event)
    if (!selected) return
    this.setData({ groupLabel: selected.value, resultView: this.data.finalPhase ? 'settled' : 'seed' }, () => this.applyFilterState())
  },

  selectMonthlyTier(event) {
    const selected = pickerOption(this.data.monthlyTierOptions, event)
    if (!selected) return
    this.setData({ monthlyTier: selected.value }, () => this.applyFilterState())
  },

  selectResult(event) {
    const view = event.currentTarget.dataset.view
    const settled = event.currentTarget.dataset.settled === true || event.currentTarget.dataset.settled === 'true'
    if ((view !== 'seed' && view !== 'settled') || (view === 'settled' && !settled) || view === this.data.resultView) return
    this.setData({ resultView: view }, () => this.applyFilterState())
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
