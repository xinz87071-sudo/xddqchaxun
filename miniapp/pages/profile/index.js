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

function pointsFailure(error) {
  const response = error?.response
  if (response?.status === 404 && response.data?.error === 'mini_endpoint_not_found') return '积分服务暂未上线'
  if (response?.status === 429) return '刷新频繁，请稍后再试'
  if (!response && error?.errMsg) return '请检查网络连接'
  return '积分暂时无法加载'
}

const emptyProfile = {
  identity: null, user: null, roleLabel: '', boundAtText: '', expiresAtText: '', rebindAtText: '',
  canViewGuildTrends: false, accountToolsAvailable: false,
  pointsVisible: false, points: null, pointsLoading: false, pointsError: '',
}

Page({
  data: {
    loading: true,
    error: '',
    ...emptyProfile,
    infoOpen: false, bindingOpen: false, bindingError: '',
    unbinding: false,
    message: '',
    theme: 'light',
    membershipOpen: false,
    communityOpen: false,
    historyOpen: false, historyLoading: false, historyRows: [], historyCursor: null, historyError: '', historyAlliance: '',
    passwordOpen: false, passwordBusy: false, passwordError: '', passwordMessage: '',
    currentPassword: '', newPassword: '', confirmPassword: '',
    pointsAdBusy: false,
  },

  onShareAppMessage() {
    return share.createShareMessage()
  },

  onShow() {
    theme.syncPage(this)
    if (!this.data.pointsAdBusy && !this.data.unbinding) this.load()
  },

  async onPullDownRefresh() {
    try {
      if (this.data.loading || this.data.pointsLoading || this.data.pointsAdBusy || this.data.unbinding || this.data.passwordBusy) return
      if (this.data.passwordOpen) await this.refreshPoints()
      else await this.load()
    } finally {
      wx.stopPullDownRefresh()
    }
  },

  onHide() {
    if (this.data.communityOpen) this.closeCommunity()
    this.resetAccountTools()
  },
  onUnload() {
    this._disposed = true
    this._cancelPointsAd?.()
    this.resetAccountTools()
  },

  resetAccountTools() {
    this._accountRequest = (this._accountRequest || 0) + 1
    this.setData({
      infoOpen: false, bindingOpen: false, bindingError: '',
      historyOpen: false, historyLoading: false, historyRows: [], historyCursor: null, historyError: '', historyAlliance: '',
      passwordOpen: false, passwordBusy: false, passwordError: '', passwordMessage: '',
      currentPassword: '', newPassword: '', confirmPassword: '',
    })
  },

  async load() {
    this.resetAccountTools()
    const request = this._accountRequest
    this.setData({ ...emptyProfile, loading: true, error: '', message: '', membershipOpen: false })
    // ensureLogin 已经刷新过身份，不再重复请求 /me。
    const current = await auth.ensureLogin().catch(() => null)
    if (this._disposed || request !== this._accountRequest) return
    if (!current) {
      this.setData({ loading: false, error: '微信登录未完成' })
      return
    }
    const identity = { ...current, rebindAvailableAt: normalizeRebindAvailableAt(current.rebindAvailableAt) }
    const user = normalizeUser(identity?.siteUser)
    const accountToolsAvailable = Boolean(identity.bound && !identity.reviewAccess && user)
    const pointsVisible = !identity.reviewAccess && (!identity.bound || Boolean(user))
    this.setData({
      loading: false, identity, user, accountToolsAvailable, pointsVisible,
      roleLabel: roleLabel(user?.role),
      canViewGuildTrends: Boolean(accountToolsAvailable && user.union_id),
      boundAtText: displayDate(identity.miniBoundAt),
      expiresAtText: displayDate(user?.flagship_expires_at),
      rebindAtText: displayDate(identity.rebindAvailableAt),
    })
    if (pointsVisible) await this.refreshPoints()
  },

  async refreshPoints() {
    if (!this.data.pointsVisible || this.data.pointsLoading || this.data.pointsAdBusy || this.data.unbinding) return
    const request = this._accountRequest
    this.setData({ pointsLoading: true, pointsError: '' })
    try {
      const { points } = await api.get('/api/mini/points')
      if (this._disposed || request !== this._accountRequest) return
      const numbers = [points?.remaining, points?.base, points?.spent, points?.adClaims, points?.adReward, points?.adLimit]
      if (!numbers.every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error('Invalid points balance')
      this.setData({ points, pointsLoading: false })
    } catch (error) {
      if (this._disposed || request !== this._accountRequest) return
      if (error?.response?.status === 401) {
        this.resetAccountTools()
        this.setData({ ...emptyProfile, error: '微信登录已过期', membershipOpen: false })
        return
      }
      this.setData({ points: null, pointsLoading: false, pointsError: pointsFailure(error) })
    }
  },

  showPointsRules() {
    const points = this.data.points
    const reward = points?.adUnitId && !points.unlimited ? `完整观看一次视频可得 ${points.adReward} 分，每日最多 ${points.adLimit} 次。` : ''
    wx.showModal({
      title: '积分规则',
      content: [
        '微信游客每天 3 分，绑定妖盟后每天 5 分。会员免扣积分。',
        '完整排行榜、九幽、搜索、属性对比、妖盟详情和趋势每项扣 1 分，自己的妖盟也一样。跨服列表免费。',
        '同一内容 5 分钟内重复查看不再扣分。请求失败或没有结果不扣分。',
        reward,
        '北京时间每天 0 点重置。绑定账号后，网站和小程序共用余额。',
      ].filter(Boolean).join('\n\n'),
      showCancel: false, confirmText: '知道了', confirmColor: '#246b63',
    })
  },

  toggleAccountInfo() {
    this.setData({ infoOpen: !this.data.infoOpen })
  },

  toggleBinding() {
    if (!this.data.unbinding) this.setData({ bindingOpen: !this.data.bindingOpen, bindingError: '' })
  },

  async watchRewardedVideo() {
    const points = this.data.points
    if (this.data.pointsAdBusy || this.data.pointsLoading || this.data.unbinding || points?.unlimited || (points && points.adClaims >= points.adLimit)) return
    if (!points?.adUnitId || typeof wx.createRewardedVideoAd !== 'function') {
      return wx.showToast({ title: '激励视频暂不可用', icon: 'none' })
    }
    this.setData({ pointsAdBusy: true, pointsError: '' })
    let attempt = ''
    let ad = null
    let settled = false
    const finish = async (earned) => {
      if (settled) return
      settled = true
      this._cancelPointsAd = null
      ad?.offClose?.(onClose)
      ad?.offError?.(onError)
      try {
        if (!earned || !attempt) return
        const result = await api.post('/api/mini/points/ad/complete', { attempt, isEnded: true })
        if (!this._disposed) {
          this.setData({ points: result.points, pointsError: '' })
          wx.showToast({ title: `已获得 ${result.points.adReward || 5} 积分`, icon: 'success' })
        }
      } catch {
        if (!this._disposed) this.setData({ pointsError: '奖励暂未到账，请刷新积分。' })
      } finally {
        if (!this._disposed) this.setData({ pointsAdBusy: false })
      }
    }
    const onClose = (result) => {
      if (settled) return
      const completed = result?.isEnded === true
      if (!completed && !this._disposed) wx.showToast({ title: '未完整观看，本次未加分', icon: 'none' })
      void finish(completed)
    }
    const onError = () => {
      if (settled) return
      void finish(false)
      if (!this._disposed) this.setData({ pointsError: '视频暂时无法播放，请稍后再试。' })
    }
    this._cancelPointsAd = () => { void finish(false) }
    try {
      const start = await api.post('/api/mini/points/ad/start', {})
      if (settled) return
      attempt = start.attempt
      ad = wx.createRewardedVideoAd({ adUnitId: points.adUnitId })
      ad.onClose(onClose)
      ad.onError(onError)
      try { await ad.show() }
      catch { if (!settled) { await ad.load(); if (!settled) await ad.show() } }
    } catch (error) {
      if (settled) return
      await finish(false)
      if (!this._disposed) this.setData({
        pointsError: error?.response?.data?.error === 'daily_ad_limit' ? '今日视频奖励已领完。' : '视频暂时无法播放，请稍后再试。',
      })
    }
  },

  openGuildTrends() {
    if (!this.data.canViewGuildTrends) return
    wx.navigateTo({ url: '/pages/guild-trends/index' })
  },

  canManageAccount() { return Boolean(this.data.identity?.bound && !this.data.identity.reviewAccess && this.data.user) },

  toggleMembershipHistory() {
    if (!this.canManageAccount()) return
    if (this.data.historyOpen) {
      this._historyRequest = (this._historyRequest || 0) + 1
      this.setData({ historyOpen: false, historyLoading: false })
      return
    }
    this.setData({ historyOpen: true, historyRows: [], historyCursor: null, historyError: '', historyAlliance: '' })
    return this.loadMembershipHistory()
  },

  loadMoreMembershipHistory() {
    if (this.data.historyCursor) return this.loadMembershipHistory(this.data.historyCursor)
  },

  async loadMembershipHistory(cursor = null) {
    if (!this.canManageAccount() || !this.data.historyOpen || this.data.historyLoading) return
    const request = this._historyRequest = (this._historyRequest || 0) + 1
    const accountRequest = this._accountRequest
    const current = () => this._historyRequest === request && this._accountRequest === accountRequest
    this.setData({ historyLoading: true, historyError: '' })
    try {
      const result = await api.get(`/api/mini/account/membership-history${cursor ? `?beforeId=${encodeURIComponent(cursor)}` : ''}`)
      if (!current()) return
      const rows = Array.isArray(result?.rows) ? result.rows.map(row => ({
        id: row.id, action: ({ open: '开通', renew: '续费', reduce: '扣减' })[row.operation] || '变动',
        duration: `${row.duration ?? '—'}${({ day: '天', week: '周', month: '个月' })[row.unit] || ''}`,
        before: displayDate(row.previousExpiresAt), after: displayDate(row.expiresAt), date: displayDate(row.occurredAt),
      })) : []
      this.setData({
        historyRows: cursor ? [...this.data.historyRows, ...rows] : rows,
        historyCursor: Number.isSafeInteger(result?.nextBeforeId) && result.nextBeforeId > 0 ? result.nextBeforeId : null,
        historyAlliance: result?.allianceName || '',
      })
    } catch (error) {
      const code = error?.response?.data?.error
      if (current()) this.setData({ historyError: code === 'current_alliance_not_found' ? '暂无可确认的当前妖盟'
        : code === 'invalid_history_cursor' ? '妖盟或分页已变动，请收起后重新查看' : '续费记录暂不可用，请稍后重试' })
    } finally {
      if (current()) this.setData({ historyLoading: false })
    }
  },

  openPassword() {
    if (this.data.unbinding) return
    if (this.data.passwordOpen) return this.closePassword()
    if (this.canManageAccount()) this.setData({ passwordOpen: true, passwordMessage: '', passwordError: '' })
  },

  closePassword() {
    if (this.data.passwordBusy) return
    this.setData({ passwordOpen: false, passwordError: '', currentPassword: '', newPassword: '', confirmPassword: '' })
  },

  onPasswordInput(event) {
    const field = event.currentTarget.dataset.field
    if (['currentPassword', 'newPassword', 'confirmPassword'].includes(field)) this.setData({ [field]: event.detail.value })
  },

  async submitPassword() {
    if (!this.canManageAccount() || !this.data.passwordOpen || this.data.passwordBusy || this.data.unbinding) return
    const { currentPassword, newPassword, confirmPassword } = this.data
    if (!currentPassword.trim() || !newPassword.trim()) return this.setData({ passwordError: '请填写当前密码和新密码' })
    if (newPassword !== confirmPassword) return this.setData({ passwordError: '两次输入的新密码不一致' })
    const accountRequest = this._accountRequest
    this.setData({ passwordBusy: true, passwordError: '' })
    try {
      await api.post('/api/mini/account/password', { currentPassword, newPassword })
      if (this._accountRequest !== accountRequest) return
      this.setData({ passwordBusy: false, passwordMessage: '密码已更新，网站请使用新密码重新登录' })
      this.closePassword()
    } catch (error) {
      const code = error?.response?.data?.error
      const status = error?.response?.status
      if (this._accountRequest === accountRequest) this.setData({
        passwordBusy: false, currentPassword: code === 'invalid_current_password' ? '' : currentPassword,
        passwordError: code === 'invalid_current_password' ? '当前密码错误，请重新输入'
          : status === 429 ? '操作过于频繁，请稍后重试'
          : code === 'weak_password' ? '新密码须为 8–72 位，并包含字母和数字' : '修改密码未完成，请稍后重试',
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
    if (!this.data.identity?.bound || this.data.unbinding || this.data.pointsAdBusy || this.data.passwordBusy) return
    const request = this._accountRequest
    const confirmed = await new Promise((resolve) => {
      wx.showModal({
        title: '解除小程序绑定',
        content: this.data.identity.reviewAccess ? '确认解除当前绑定吗？' : '解除后将不再与网站账号同步，1 小时后才能重新绑定。确定继续吗？',
        confirmText: '确认解除',
        cancelText: '暂不解除',
        success: (result) => resolve(Boolean(result.confirm)),
        fail: () => resolve(false),
      })
    })
    if (!confirmed || this._disposed || request !== this._accountRequest || this.data.unbinding) return
    this.setData({ unbinding: true, bindingError: '', message: '' })
    try {
      const result = await api.post('/api/mini/binding/unbind-self')
      // 解绑会撤销旧凭证，恢复游客身份后才能重新查询积分。
      api.saveToken('')
      auth.saveIdentity(null)
      if (this._disposed) return
      this.setData({ unbinding: false })
      await this.load()
      if (!this._disposed && !this.data.identity?.bound) {
        this.setData({ message: result.rebindAvailableAt ? '已解除绑定，1 小时后可重新绑定' : '已解除绑定' })
      }
    } catch {
      if (!this._disposed) this.setData({ unbinding: false, bindingError: '解除绑定未完成，请稍后重试' })
    }
  },

  openMembership() {
    this.setData({ membershipOpen: true })
  },

  closeMembership() {
    this.setData({ membershipOpen: false })
  },

  openCommunity() {
    this.setData({ communityOpen: true })
  },

  closeCommunity() {
    this.setData({ communityOpen: false })
  },
})
