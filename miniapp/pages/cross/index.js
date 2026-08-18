const api = require('../../services/api')
const auth = require('../../services/auth')

function messageFor(error, fallback) {
  return error?.response?.data?.message || error?.message || fallback
}

function encodeQuery(value) {
  return encodeURIComponent(String(value || '').trim())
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
  },

  onLoad() {
    this.load()
  },

  async load() {
    const query = String(this.data.query || '').trim()
    this.setData({ loading: !this.data.rows.length, refreshing: Boolean(this.data.rows.length), error: '', accessDenied: false })
    try {
      await auth.ensureLogin()
      const suffix = query ? `&q=${encodeQuery(query)}` : ''
      const result = await api.get(`/local-data/cross/regions?limit=100${suffix}`)
      this.setData({
        loading: false,
        refreshing: false,
        rows: result.rows || [],
        total: result.total || 0,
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
        error: messageFor(error, '跨服数据暂时无法读取'),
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
