const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatNumber, formatPower } = require('../../services/format')
const theme = require('../../services/theme')
const share = require('../../services/share')

const SCOPES = [
  { value: 'all', label: '全部' },
  { value: 'alliances', label: '妖盟' },
  { value: 'members', label: '成员' },
  { value: 'regions', label: '跨服' },
]

function normalizeAlliance(row) {
  return {
    ...row,
    memberCountText: formatNumber(row.memberCount),
    powerText: formatPower(row.totalPower),
  }
}

function normalizeMember(row) {
  return {
    ...row,
    powerText: formatPower(row.power),
    roleLevelText: formatNumber(row.roleLevel),
  }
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
    resultCountText: '0',
    theme: 'light',
  },

  onShareAppMessage() {
    return share.createShareMessage()
  },

  onShow() {
    theme.syncPage(this)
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
      this.setData({ query: '', searched: false, error: '', alliances: [], members: [], regions: [], resultCount: 0, resultCountText: '0' })
      return
    }
    this.setData({ loading: true, searched: true, query, error: '', accessDenied: false })
    try {
      await auth.ensureLogin()
      const result = await api.get(`/api/mini/data/search?q=${encodeURIComponent(query)}&scope=${this.data.scope}&limit=50`)
      const alliances = (result.alliances || []).map(normalizeAlliance)
      const members = (result.members || []).map(normalizeMember)
      const regions = result.regions || []
      const resultCount = alliances.length + members.length + regions.length
      this.setData({
        loading: false,
        alliances,
        members,
        regions,
        resultCount,
        resultCountText: formatNumber(resultCount),
      })
    } catch (error) {
      this.setData({
        loading: false,
        alliances: [],
        members: [],
        regions: [],
        resultCount: 0,
        resultCountText: '0',
        accessDenied: error?.response?.status === 403,
        error: '暂无可展示内容',
      })
    }
  },

  openGuild(event) {
    const row = event.currentTarget.dataset.row || {}
    const regionId = Number(row.regionId)
    const unionId = String(row.unionId || '')
    if (!Number.isInteger(regionId) || regionId < 1 || !unionId) return
    wx.navigateTo({ url: `/pages/guild-detail/index?regionId=${encodeURIComponent(regionId)}&unionId=${encodeURIComponent(unionId)}` })
  },

  openMember(event) {
    const row = event.currentTarget.dataset.row || {}
    const regionId = Number(row.regionId)
    const unionId = String(row.unionId || '')
    const memberId = String(row.playerId || '')
    if (!Number.isInteger(regionId) || regionId < 1 || !unionId || !memberId) return
    wx.navigateTo({ url: `/pages/member-detail/index?regionId=${encodeURIComponent(regionId)}&unionId=${encodeURIComponent(unionId)}&memberId=${encodeURIComponent(memberId)}` })
  },

  goProfile() {
    wx.switchTab({ url: '/pages/profile/index' })
  },
})
