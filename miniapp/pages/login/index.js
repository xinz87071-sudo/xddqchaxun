const api = require('../../services/api')
const auth = require('../../services/auth')
const theme = require('../../services/theme')

Page({
  data: { theme: 'light', username: '', password: '', submitting: false, error: '' },

  onLoad() {
    this.closed = false
    theme.syncPage(this)
  },

  onUnload() { this.closed = true },

  onUsername(event) {
    if (!this.data.submitting) this.setData({ username: event.detail.value, error: '' })
  },

  onPassword(event) {
    if (!this.data.submitting) this.setData({ password: event.detail.value, error: '' })
  },

  async submit() {
    if (this.data.submitting || this.closed) return
    const username = this.data.username.trim()
    const password = this.data.password
    if (!username || !password.trim()) {
      this.setData({ error: '请输入账号和密码' })
      return
    }
    this.setData({ submitting: true, error: '' })
    try {
      await auth.ensureLogin()
      if (this.closed) return
      const result = await api.post('/api/mini/auth/login-account', { username, password })
      if (result?.ok !== true || typeof result.token !== 'string' || !result.token || !result.identity?.bound) {
        throw new Error('Invalid account login response')
      }
      api.saveToken(result.token)
      auth.saveIdentity(result.identity)
      if (!this.closed) {
        this.setData({ password: '' })
        wx.showToast({ title: '登录并绑定成功', icon: 'success' })
        wx.switchTab({ url: '/pages/profile/index' })
      }
    } catch (error) {
      if (!this.closed) {
        this.setData({ error: error?.response?.data?.message || '登录未完成，请稍后重试' })
      }
    } finally {
      if (!this.closed) this.setData({ submitting: false })
    }
  },

  openRegister() {
    if (!this.data.submitting) {
      this.setData({ password: '', error: '' })
      wx.navigateTo({ url: '/pages/register/index' })
    }
  },
})
