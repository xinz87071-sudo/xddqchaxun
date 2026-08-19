const api = require('../../services/api')
const auth = require('../../services/auth')
const theme = require('../../services/theme')

Page({
  data: {
    loading: true,
    rows: [],
    error: '',
    theme: 'light',
  },

  onLoad() {
    theme.syncPage(this)
    this.load()
  },

  async load() {
    this.setData({ loading: true, error: '' })
    try {
      await auth.ensureLogin().catch(() => null)
      const result = await api.get('/api/mini/data/rankings?board=alliance_power')
      this.setData({ loading: false, rows: result.rows || [] })
    } catch (error) {
      this.setData({ loading: false, error: '暂无可展示内容' })
    }
  },

  retry() {
    this.load()
  },
})
