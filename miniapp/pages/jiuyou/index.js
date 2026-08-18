const api = require('../../services/api')
const auth = require('../../services/auth')

function messageFor(error, fallback) {
  return error?.response?.data?.message || error?.message || fallback
}

function halfLabel(value) {
  return value === 'upper' ? '上半区' : value === 'lower' ? '下半区' : '—'
}

function tierLabel(value) {
  return value === 'divine' ? '神威' : value === 'peak' ? '巅峰' : value || '分组'
}

function flattenMonthly(monthly) {
  return (monthly?.rows || []).map((row) => ({
    ...row,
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
    capture: null,
    navigation: null,
    monthly: [],
  },

  onLoad() {
    this.load()
  },

  async load() {
    this.setData({ loading: !this.data.capture, refreshing: Boolean(this.data.capture), error: '', accessDenied: false })
    try {
      await auth.ensureLogin()
      const result = await api.get('/local-data/jiuyou')
      this.setData({
        loading: false,
        refreshing: false,
        capture: result.capture || null,
        navigation: result.navigation || null,
        monthly: flattenMonthly(result.monthly),
      })
    } catch (error) {
      this.setData({
        loading: false,
        refreshing: false,
        capture: null,
        monthly: [],
        accessDenied: error?.response?.status === 403,
        error: messageFor(error, '九幽数据暂时无法读取'),
      })
    }
  },

  changeView(event) {
    this.setData({ view: event.currentTarget.dataset.view || 'groups' })
  },

  goProfile() {
    wx.switchTab({ url: '/pages/profile/index' })
  },
})
