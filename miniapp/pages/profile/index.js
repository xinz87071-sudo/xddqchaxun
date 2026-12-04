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

  openLogin() {
    wx.navigateTo({
      url: '/pages/login/index',
      fail(error) {
        const detail = String(error?.errMsg || '')
        console.warn('[miniapp] Failed to open website account login', detail)
        const missingPage = /page.*(?:not found|not exist|not in app\.json)/i.test(detail)
        wx.showModal({
          title: '无法打开账号登录',
          content: missingPage
            ? '当前小程序版本没有账号登录页。请在开发者工具里重新编译，或更新小程序版本后再试。'
            : '登录页未能打开，请返回「我的」后再试。',
          showCancel: false,
        })
      },
    })
  },

  openRegister() {
    wx.navigateTo({ url: '/pages/register/index' })
  },

  async unbindMini() {
    const confirmed = await new Promise((resolve) => {
      wx.showModal({
        title: '解除小程序绑定',
        content: '解除后将立即退出网站关联，并进入 7 天换绑冷却期，确定继续吗？',
        confirmText: '确认解除',
        cancelText: '暂不解除',
        success: (result) => resolve(Boolean(result.confirm)),
        fail: () => resolve(false),
      })
    })
    if (!confirmed) return
    this.setData({ unbinding: true, error: '', message: '' })
    try {
      const result = await api.post('/api/mini/binding/unbind-self')
      await auth.refreshIdentity().catch(() => null)
      const identity = {
        bound: false,
        miniBoundAt: null,
        unboundAt: new Date().toISOString(),
        rebindAvailableAt: result.rebindAvailableAt || null,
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
        rebindAtText: displayDate(normalizeRebindAvailableAt(identity.rebindAvailableAt)),
        message: '已解除绑定，7 天后可以重新绑定网站账号',
      })
    } catch (error) {
      this.setData({ unbinding: false, error: '解除绑定未完成，请稍后重试' })
    }
  },

  openMembership() {
    this.setData({ membershipOpen: true })
  },

  closeMembership() {
    this.setData({ membershipOpen: false })
  },
})
