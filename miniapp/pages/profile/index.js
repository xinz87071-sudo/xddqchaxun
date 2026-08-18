const auth = require('../../services/auth')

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
  },

  onShow() {
    this.load()
  },

  async load() {
    this.setData({ loading: true, error: '' })
    try {
      const existing = await auth.ensureLogin()
      const identity = await auth.refreshIdentity().catch(() => existing)
      const user = identity?.siteUser || null
      this.setData({
        loading: false,
        identity,
        user,
        roleLabel: roleLabel(user?.role),
        boundAtText: displayDate(identity?.miniBoundAt),
        expiresAtText: displayDate(user?.flagship_expires_at),
        rebindAtText: displayDate(identity?.rebindAvailableAt),
      })
    } catch (error) {
      this.setData({
        loading: false,
        error: error?.response?.data?.message || error?.message || '个人信息暂时无法读取',
      })
    }
  },

  openBinding() {
    wx.navigateTo({ url: '/pages/binding/binding' })
  },
})
