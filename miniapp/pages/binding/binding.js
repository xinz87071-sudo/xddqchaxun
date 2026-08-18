const api = require('../../services/api')
const auth = require('../../services/auth')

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
  },

  onLoad() {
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
      this.setData({ loading: false, error: error?.response?.data?.message || error?.message || '绑定状态暂时无法读取' })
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
      this.setData({ submitting: false, error: error?.response?.data?.message || error?.message || '绑定失败，请检查绑定码' })
    }
  },

  retry() {
    this.load()
  },
})
