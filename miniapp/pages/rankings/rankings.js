const api = require('../../services/api')
const auth = require('../../services/auth')

Page({
  data: {
    loading: true,
    rows: [],
    error: '',
  },

  onLoad() {
    this.load()
  },

  async load() {
    this.setData({ loading: true, error: '' })
    try {
      await auth.ensureLogin()
      const result = await api.get('/local-data/rankings?board=alliance_power')
      this.setData({ loading: false, rows: result.rows || [] })
    } catch (error) {
      this.setData({ loading: false, error: error?.response?.data?.message || error?.message || '排行榜暂时无法读取' })
    }
  },

  retry() {
    this.load()
  },
})
