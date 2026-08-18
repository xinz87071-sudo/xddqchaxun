const api = require('../../services/api')
const auth = require('../../services/auth')

Page({
  data: {
    loading: true,
    identity: null,
    ranking: [],
    error: '',
  },

  onShow() {
    this.load()
  },

  async load() {
    this.setData({ loading: true, error: '' })
    try {
      const identity = await auth.ensureLogin()
      const [current, rankings] = await Promise.all([
        auth.refreshIdentity().catch(() => identity),
        api.get('/local-data/rankings?board=alliance_power'),
      ])
      this.setData({
        loading: false,
        identity: current,
        ranking: (rankings.rows || []).slice(0, 3),
      })
    } catch (error) {
      this.setData({ loading: false, error: error?.response?.data?.message || error?.message || '暂时无法读取数据' })
    }
  },

  openRankings() {
    wx.navigateTo({ url: '/pages/rankings/rankings' })
  },

  openBinding() {
    wx.navigateTo({ url: '/pages/binding/binding' })
  },
})
