const api = require('../../services/api')
const auth = require('../../services/auth')
const theme = require('../../services/theme')

function displayDate(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

Page({
  data: {
    loading: true,
    submitting: false,
    identity: null,
    code: '',
    message: '',
    error: '',
    rebindAtText: '',
    theme: 'light',
  },

  onLoad() {
    theme.syncPage(this)
    this.load()
  },

  async load() {
    this.setData({ loading: true, error: '', message: '' })
    try {
      await auth.ensureLogin()
      const identity = await auth.refreshIdentity()
      this.setData({
        loading: false,
        identity,
        rebindAtText: displayDate(identity.rebindAvailableAt),
      })
    } catch (error) {
      this.setData({ loading: false, error: '暂无可展示内容' })
    }
  },

  onCodeInput(event) {
    this.setData({ code: String(event.detail.value || '').toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 8), error: '' })
  },

  async claim() {
    const code = String(this.data.code || '').trim()
    if (code.length !== 8) {
      this.setData({ error: '请输入 8 位绑定码' })
      return
    }
    this.setData({ submitting: true, error: '', message: '' })
    try {
      await api.post('/api/mini/binding/claim', { code })
      const identity = await auth.refreshIdentity()
      this.setData({
        submitting: false,
        identity,
        code: '',
        message: '绑定成功，已建立网站账号关联',
        rebindAtText: displayDate(identity.rebindAvailableAt),
      })
    } catch (error) {
      this.setData({ submitting: false, error: '绑定未完成，请核对绑定码后重试' })
    }
  },

  retry() {
    this.load()
  },
})
