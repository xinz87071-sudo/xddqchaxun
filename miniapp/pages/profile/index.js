const auth = require('../../services/auth')
const theme = require('../../services/theme')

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
    theme: 'light',
    membershipOpen: false,
  },

  onShow() {
    theme.syncPage(this)
    this.load()
  },

  async load() {
    this.setData({ loading: true, error: '' })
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
        })
        return
      }
      const identity = await auth.refreshIdentity().catch(() => existing)
      const user = normalizeUser(identity?.siteUser || null)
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
        error: '暂无可展示内容',
      })
    }
  },

  openBinding() {
    wx.navigateTo({ url: '/pages/binding/binding' })
  },

  toggleTheme() {
    theme.toggleTheme()
  },

  openMembership() {
    this.setData({ membershipOpen: true })
  },

  closeMembership() {
    this.setData({ membershipOpen: false })
  },
})
