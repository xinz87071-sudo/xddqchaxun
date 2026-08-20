const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatNumber, formatPower } = require('../../services/format')
const theme = require('../../services/theme')

function encodeQuery(value) {
  return encodeURIComponent(String(value || '').trim())
}

function normalizeRegion(row) {
  return {
    ...row,
    alliances: (row.alliances || []).map((alliance) => ({
      ...alliance,
      memberCountText: formatNumber(alliance.memberCount || 0),
      powerText: formatPower(alliance.totalPower),
    })),
  }
}

Page({
  data: {
    loading: true,
    refreshing: false,
    query: '',
    rows: [],
    total: 0,
    mountains: null,
    error: '',
    accessDenied: false,
    theme: 'light',
  },

  onLoad() {
    theme.syncPage(this)
    this.load()
  },

  async load() {
    const query = String(this.data.query || '').trim()
    this.setData({ loading: !this.data.rows.length, refreshing: Boolean(this.data.rows.length), error: '', accessDenied: false })
    try {
      await auth.ensureLogin()
      const suffix = query ? `&q=${encodeQuery(query)}` : ''
      const result = await api.get(`/api/mini/data/cross/regions?limit=100${suffix}`)
      this.setData({
        loading: false,
        refreshing: false,
        rows: (result.rows || []).map(normalizeRegion),
        total: formatNumber(result.total || 0),
        mountains: result.mountains || null,
      })
    } catch (error) {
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

  onQueryInput(event) {
    this.setData({ query: String(event.detail.value || '') })
  },

  submitSearch() {
    this.load()
  },

  clearSearch() {
    this.setData({ query: '' }, () => this.load())
  },

  goProfile() {
    wx.switchTab({ url: '/pages/profile/index' })
  },
})
