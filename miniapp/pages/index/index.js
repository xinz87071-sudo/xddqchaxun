const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatNumber, formatTrillionPower } = require('../../services/format')
const theme = require('../../services/theme')
const share = require('../../services/share')

function formatDate(value) {
  if (!value) return '暂未更新'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function rankLabel(index) {
  return ['冠', '亚', '季'][index] || String(index + 1)
}

function ownGuildFromIdentity(identity) {
  const user = identity?.bound === true ? identity.siteUser : null
  const regionId = Number(user?.region_id)
  const unionId = String(user?.union_id || '')
  if (!Number.isInteger(regionId) || regionId < 1 || !unionId) return null
  return {
    regionId,
    unionId,
    allianceName: String(user.alliance_name || (identity?.reviewAccess === true ? '审核展示妖盟' : '我的妖盟')),
    regionName: String(user.region_name || `跨服 ${regionId}`),
  }
}

Page({
  data: {
    loading: true,
    summaryLoading: true,
    identity: null,
    myGuild: null,
    myGuildLabel: '我的妖盟',
    catalog: null,
    ranking: [],
    error: '',
    theme: 'light',
  },

  onShareAppMessage() {
    return share.createShareMessage()
  },

  onShow() {
    theme.syncPage(this)
    this.load()
  },

  async load() {
    this.setData({ loading: true, summaryLoading: true, error: '' })
    try {
      const identity = await auth.ensureLogin().catch(() => null)
      const [rankings, status] = await Promise.all([
        api.get('/api/mini/data/rankings?board=alliance_power'),
        api.get('/api/mini/data/status'),
      ])
      const current = identity ? await auth.refreshIdentity().catch(() => identity) : null
      this.setData({
        loading: false,
        summaryLoading: false,
        identity: current,
        myGuild: ownGuildFromIdentity(current),
        myGuildLabel: current?.reviewAccess === true ? '审核展示妖盟' : '我的妖盟',
        catalog: status.catalog ? {
          allianceCount: formatNumber(status.catalog.allianceCount),
          memberCount: formatNumber(status.catalog.memberCount),
          updatedAt: formatDate(status.catalog.lastUpdated),
        } : null,
        ranking: (rankings.rows || []).slice(0, 10).map((row, index) => ({
          ...row,
          key: `${row.regionId}-${row.unionId}`,
          powerText: formatTrillionPower(row.totalPower),
          rankLabel: rankLabel(index),
        })),
      })
    } catch (error) {
      this.setData({
        loading: false,
        summaryLoading: false,
        error: '暂无可展示内容',
      })
    }
  },

  openRankings() {
    wx.switchTab({ url: '/pages/rankings/rankings' })
  },

  openGuild(event) {
    const row = event.currentTarget.dataset.row || {}
    const regionId = Number(row.regionId)
    const unionId = String(row.unionId || '')
    if (!Number.isInteger(regionId) || regionId < 1 || !unionId) return
    wx.navigateTo({ url: `/pages/guild-detail/index?regionId=${encodeURIComponent(regionId)}&unionId=${encodeURIComponent(unionId)}` })
  },

  openMyGuild() {
    const guild = this.data.myGuild || {}
    const regionId = Number(guild.regionId)
    const unionId = String(guild.unionId || '')
    if (!Number.isInteger(regionId) || regionId < 1 || !unionId) return
    wx.navigateTo({ url: `/pages/guild-detail/index?regionId=${encodeURIComponent(regionId)}&unionId=${encodeURIComponent(unionId)}` })
  },

  openBinding() {
    wx.navigateTo({ url: '/pages/binding/binding' })
  },

  openCross() {
    wx.switchTab({ url: '/pages/cross/index' })
  },

  openJiuyou() {
    wx.switchTab({ url: '/pages/jiuyou/index' })
  },

  openSearch() {
    wx.navigateTo({ url: '/pages/search/index' })
  },

  openProfile() {
    wx.switchTab({ url: '/pages/profile/index' })
  },
})
