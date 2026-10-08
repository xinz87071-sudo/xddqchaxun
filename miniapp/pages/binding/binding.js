const api = require('../../services/api')
const auth = require('../../services/auth')
const theme = require('../../services/theme')
const share = require('../../services/share')

const WEBSITE_LOGIN_URL = 'https://xddqhub.xyz/login'

function normalizeRebindAvailableAt(value) {
  if (!value) return null
  const timestamp = new Date(value).getTime()
  return Number.isFinite(timestamp) && timestamp > Date.now() ? value : null
}

function displayDate(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function codeSlots(value) {
  const code = String(value || '').slice(0, 8)
  return Array.from({ length: 8 }, (_, index) => code[index] || '')
}

Page({
  data: {
    loading: true,
    submitting: false,
    unbinding: false,
    identity: null,
    websiteUrl: WEBSITE_LOGIN_URL,
    code: '',
    codeSlots: codeSlots(''),
    codeFocus: false,
    message: '',
    error: '',
    rebindAtText: '',
    theme: 'light',
  },

  onShareAppMessage() {
    return share.createShareMessage()
  },

  onLoad() {
    theme.syncPage(this)
    this.load()
  },

  async load() {
    this.setData({ loading: true, error: '', message: '' })
    try {
      await auth.ensureLogin()
      const identityResponse = await auth.refreshIdentity()
      const identity = { ...identityResponse, rebindAvailableAt: normalizeRebindAvailableAt(identityResponse.rebindAvailableAt) }
      this.setData({
        loading: false,
        identity,
        rebindAtText: displayDate(normalizeRebindAvailableAt(identity.rebindAvailableAt)),
      })
    } catch (error) {
      this.setData({ loading: false, error: '暂无可展示内容' })
    }
  },

  onCodeInput(event) {
    const code = String(event.detail.value || '').toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 8)
    this.setData({ code, codeSlots: codeSlots(code), error: '' })
  },

  focusCodeInput() {
    this.setData({ codeFocus: true })
  },

  async claim() {
    const code = String(this.data.code || '').trim()
    if (code.length !== 8) {
      this.setData({ error: '请输入 8 位绑定码' })
      return
    }
    this.setData({ submitting: true, error: '', message: '' })
    try {
      const claimResult = await api.post('/api/mini/binding/claim', { code })
      const identityResponse = await auth.refreshIdentity()
      const reviewAccess = claimResult?.reviewAccess === true || identityResponse?.reviewAccess === true
      const identity = {
        ...identityResponse,
        ...(reviewAccess ? { reviewAccess: true } : {}),
        rebindAvailableAt: normalizeRebindAvailableAt(identityResponse?.rebindAvailableAt),
      }
      this.setData({
        submitting: false,
        identity,
        code: '',
        codeSlots: codeSlots(''),
        codeFocus: false,
        message: reviewAccess ? '审核体验已开启，可查看审核展示妖盟' : '绑定成功，已建立网站账号关联',
        rebindAtText: displayDate(normalizeRebindAvailableAt(identity.rebindAvailableAt)),
      })
    } catch (error) {
      this.setData({ submitting: false, error: '绑定未完成，请核对绑定码后重试' })
    }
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
        rebindAtText: displayDate(normalizeRebindAvailableAt(identity.rebindAvailableAt)),
        message: reviewExit ? '已退出审核体验' : '已解除绑定，7 天后可以重新绑定网站账号',
      })
    } catch (error) {
      this.setData({ unbinding: false, error: '解除绑定未完成，请稍后重试' })
    }
  },

  retry() {
    this.load()
  },

  copyWebsiteUrl() {
    this.setData({ error: '', message: '' })
    wx.setClipboardData({
      data: WEBSITE_LOGIN_URL,
      success: () => {
        this.setData({ message: '网站地址已复制，请在浏览器中打开' })
      },
      fail: () => {
        this.setData({ error: `复制失败，请手动打开网站：${WEBSITE_LOGIN_URL}` })
      },
    })
  },

  goTab(event) {
    const url = event.currentTarget.dataset.url
    if (url) wx.switchTab({ url })
  },
})
