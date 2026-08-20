const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatNumber, formatPower } = require('../../services/format')
const theme = require('../../services/theme')

function halfLabel(value) {
  return value === 'upper' ? '上半区' : value === 'lower' ? '下半区' : '—'
}

function tierLabel(value) {
  return value === 'divine' ? '神威' : value === 'elite' ? '精英' : value || '分组'
}

function normalizeAlliance(alliance) {
  return {
    ...alliance,
    powerText: formatPower(alliance.power),
    monthlyPointsText: formatNumber(alliance.monthlyPoints),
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
  const groups = Array.isArray(capture.groups) ? capture.groups.map(normalizeGroup) : []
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
  }))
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
  },

  onLoad() {
    theme.syncPage(this)
    this.load()
  },

  async load() {
    this.setData({ loading: !this.data.capture, refreshing: Boolean(this.data.capture), error: '', accessDenied: false })
    try {
      await auth.ensureLogin()
      const result = await api.get('/api/mini/data/jiuyou')
      this.setData({
        loading: false,
        refreshing: false,
        capture: normalizeCapture(result.capture),
        navigation: result.navigation || null,
        monthly: flattenMonthly(result.monthly),
        groupsVisible: Boolean(result.capture),
        monthlyVisible: false,
        groupsTabClass: 'jiuyou-tab jiuyou-tab--active',
        monthlyTabClass: 'jiuyou-tab',
      })
    } catch (error) {
      this.setData({
        loading: false,
        refreshing: false,
        capture: null,
        monthly: [],
        accessDenied: error?.response?.status === 403,
        error: '暂无可展示内容',
      })
    }
  },

  changeView(event) {
    const view = event.currentTarget.dataset.view || 'groups'
    this.setData({
      view,
      groupsVisible: view === 'groups' && Boolean(this.data.capture),
      monthlyVisible: view === 'monthly',
      groupsTabClass: view === 'groups' ? 'jiuyou-tab jiuyou-tab--active' : 'jiuyou-tab',
      monthlyTabClass: view === 'monthly' ? 'jiuyou-tab jiuyou-tab--active' : 'jiuyou-tab',
    })
  },

  goProfile() {
    wx.switchTab({ url: '/pages/profile/index' })
  },
})
