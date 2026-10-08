const api = require('../../services/api')
const auth = require('../../services/auth')
const theme = require('../../services/theme')
const share = require('../../services/share')

function normalizeRebindAvailableAt(value) {
  if (!value) return null
  const timestamp = new Date(value).getTime()
  return Number.isFinite(timestamp) && timestamp > Date.now() ? value : null
}

function displayDate(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function roleLabel(role) {
  if (role === 'admin') return '管理员'
  if (role === 'member') return '会员'
  return '普通用户'
}

function normalizeUser(user) {
  if (!user) return null
  return {
    ...user,
    flagship_active: Boolean(user.flagship_active),
    flagship_expires_at: user.flagship_expires_at || '',
  }
}

Page({
  data: {
    loading: true,
    error: '',
    identity: null,
    user: null,
    roleLabel: '',
    boundAtText: '',
    expiresAtText: '',
    rebindAtText: '',
    unbinding: false,
    message: '',
    theme: 'light',
    membershipOpen: false,
  },

  onShareAppMessage() {
    return share.createShareMessage()
  },

  onShow() {
    theme.syncPage(this)
    this.load()
  },

  async load() {
    this.setData({ loading: true, error: '', message: '' })
    try {
      const existing = await auth.ensureLogin().catch(() => null)
      if (!existing) {
        this.setData({
          loading: false,
          error: '',
          identity: null,
          user: null,
          roleLabel: '',
          boundAtText: '',
          expiresAtText: '',
          rebindAtText: '',
          message: '',
        })
        return
      }
      const identityResponse = await auth.refreshIdentity().catch(() => existing)
      const identity = identityResponse ? { ...identityResponse, rebindAvailableAt: normalizeRebindAvailableAt(identityResponse.rebindAvailableAt) } : identityResponse
      const user = normalizeUser(identity?.siteUser || null)
      this.setData({
        loading: false,
        identity,
        user,
        roleLabel: roleLabel(user?.role),
        boundAtText: displayDate(identity?.miniBoundAt),
        expiresAtText: displayDate(user?.flagship_expires_at),
        rebindAtText: displayDate(normalizeRebindAvailableAt(identity?.rebindAvailableAt)),
      })
    } catch (error) {
      this.setData({
        loading: false,
        error: '暂无可展示内容',
      })
    }
  },

  openBinding() {
    wx.navigateTo({ url: '/pages/binding/binding' })
  },

  async unbindMini() {
    const reviewAccess = this.data.identity?.reviewAccess === true
    const confirmed = await new Promise((resolve) => {
      wx.showModal({
        title: reviewAccess ? '退出审核体验' : '解除小程序绑定',
        content: reviewAccess ? '退出后将恢复微信游客状态，不会影响普通绑定码，确定继续吗？' : '解除后将立即退出网站关联，并进入 7 天换绑冷却期，确定继续吗？',
        confirmText: reviewAccess ? '退出体验' : '确认解除',
        cancelText: reviewAccess ? '继续体验' : '暂不解除',
        success: (result) => resolve(Boolean(result.confirm)),
        fail: () => resolve(false),
      })
    })
    if (!confirmed) return
    this.setData({ unbinding: true, error: '', message: '' })
    try {
      const result = await api.post('/api/mini/binding/unbind-self')
      const reviewExit = reviewAccess || result?.reviewAccess === true
      await auth.refreshIdentity().catch(() => null)
      const identity = {
        bound: false,
        reviewAccess: false,
        miniBoundAt: null,
        unboundAt: new Date().toISOString(),
        rebindAvailableAt: reviewExit ? null : (result?.rebindAvailableAt || null),
        siteUsername: null,
        siteUser: null,
      }
      auth.saveIdentity(identity)
      this.setData({
        unbinding: false,
        identity,
        user: null,
        roleLabel: '',
        boundAtText: '',
        rebindAtText: reviewExit ? '' : displayDate(normalizeRebindAvailableAt(identity.rebindAvailableAt)),
        message: reviewExit ? '已退出审核体验' : '已解除绑定，7 天后可以重新绑定网站账号',
      })
    } catch (error) {
      this.setData({ unbinding: false, error: '解除绑定未完成，请稍后重试' })
    }
  },

  openMembership() {
    if (this.data.identity?.reviewAccess === true) return
    this.setData({ membershipOpen: true })
  },

  closeMembership() {
    this.setData({ membershipOpen: false })
  },
})
