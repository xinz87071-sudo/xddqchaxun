const api = require('../../services/api')
const auth = require('../../services/auth')

const SCOPES = [
  { value: 'all', label: '全部' },
  { value: 'alliances', label: '妖盟' },
  { value: 'members', label: '成员' },
  { value: 'regions', label: '跨服' },
]

function messageFor(error, fallback) {
  return error?.response?.data?.message || error?.message || fallback
}

Page({
  data: {
    input: '',
    query: '',
    scope: 'all',
    scopes: SCOPES,
    loading: false,
    searched: false,
    accessDenied: false,
    error: '',
    alliances: [],
    members: [],
    regions: [],
    resultCount: 0,
  },

  onInput(event) {
    this.setData({ input: String(event.detail.value || '') })
  },

  selectScope(event) {
    const scope = event.currentTarget.dataset.scope || 'all'
    this.setData({ scope }, () => {
      if (this.data.query) this.search()
    })
  },

  async search() {
    const query = String(this.data.input || '').trim()
    if (!query) {
      this.setData({ query: '', searched: false, error: '', alliances: [], members: [], regions: [], resultCount: 0 })
      return
    }
    this.setData({ loading: true, searched: true, query, error: '', accessDenied: false })
    try {
      await auth.ensureLogin()
      const result = await api.get(`/local-data/search?q=${encodeURIComponent(query)}&scope=${this.data.scope}&limit=50`)
      const alliances = result.alliances || []
      const members = result.members || []
      const regions = result.regions || []
      this.setData({
        loading: false,
        alliances,
        members,
        regions,
        resultCount: alliances.length + members.length + regions.length,
      })
    } catch (error) {
      this.setData({
        loading: false,
        alliances: [],
        members: [],
        regions: [],
        resultCount: 0,
        accessDenied: error?.response?.status === 403,
        error: messageFor(error, '搜索暂时无法使用'),
      })
    }
  },

  goProfile() {
    wx.switchTab({ url: '/pages/profile/index' })
  },
})
