const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatNumber, formatTrillionPower } = require('../../services/format')
const theme = require('../../services/theme')
const share = require('../../services/share')

const DISCOVERY_JOB_STORAGE_KEY = 'wendingtai_mini_registration_discovery_job'
const DISCOVERY_JOB_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const DISCOVERY_PHASE_LABELS = {
  queued: '已排队，等待处理…',
  catalog: '正在读取山头与妖盟目录…',
  alliance: '正在从游戏查询妖盟…',
  members: '正在采集妖盟成员数据…',
  complete: '妖盟已添加',
  failed: '添加失败，请稍后重试',
}

function normalizeDiscoveryUnionId(value) {
  const unionId = String(value == null ? '' : value).trim().replace(/^#/, '')
  return /^\d{8,20}$/.test(unionId) ? unionId : ''
}

function isDiscoveryJobId(value) {
  return typeof value === 'string' && DISCOVERY_JOB_ID_PATTERN.test(value)
}

function clearStoredDiscoveryJob() {
  try {
    if (typeof wx !== 'undefined' && typeof wx.removeStorageSync === 'function') {
      wx.removeStorageSync(DISCOVERY_JOB_STORAGE_KEY)
    }
  } catch { /* Storage is optional in older test/runtime shims. */ }
}

function storeDiscoveryJob(jobId, unionId) {
  try {
    if (typeof wx !== 'undefined' && typeof wx.setStorageSync === 'function') {
      // This is a de-identified read-only job locator, not an auth/session token.
      // Restoring it can only issue GETs; a user must explicitly submit any new job.
      wx.setStorageSync(DISCOVERY_JOB_STORAGE_KEY, { jobId, unionId })
    }
  } catch { /* Storage is optional in older test/runtime shims. */ }
}

function readStoredDiscoveryJob() {
  try {
    if (typeof wx === 'undefined' || typeof wx.getStorageSync !== 'function') return null
    const stored = wx.getStorageSync(DISCOVERY_JOB_STORAGE_KEY)
    const unionId = normalizeDiscoveryUnionId(stored && stored.unionId)
    if (!stored || !isDiscoveryJobId(stored.jobId) || !unionId) {
      if (stored) clearStoredDiscoveryJob()
      return null
    }
    return { id: stored.jobId, unionId, status: 'queued', phase: 'queued' }
  } catch { return null }
}

function discoveryErrorMessage(error, action) {
  const status = Number(error && error.response && error.response.status) || 0
  const body = error && error.response && error.response.data
  const code = body && typeof body.error === 'string' ? body.error : ''
  if (action === 'query' && status === 404) return '任务已失效，请重新提交'
  if (status === 401) return '登录状态已失效，请重新登录后重试'
  if (status === 403) {
    if (code === 'alliance_excluded' && body && typeof body.message === 'string') return body.message.slice(0, 100)
    if (code === 'mini_review_read_only') return '当前账号暂不支持添加'
    return '当前账号无权提交该请求'
  }
  if (status === 409) return '当前采集繁忙，请稍后重试'
  if (status === 429) return '提交过于频繁，请稍后再试'
  if (status === 400 && body && typeof body.message === 'string') return body.message.slice(0, 100)
  if (status >= 500) return action === 'query' ? '进度暂不可用，请稍后重试' : '添加服务暂不可用，请稍后重试'
  const detail = `${error && error.errMsg || ''} ${error && error.message || ''}`
  if (/timeout|timed out|超时/i.test(detail)) return '连接超时，请稍后重试'
  if (action === 'query' && error && error.message === 'invalid discovery job') return '获取进度失败，请稍后重试'
  if (status) return action === 'query' ? '获取进度失败，请稍后重试' : '添加失败，请稍后重试'
  return action === 'query' ? '网络暂不可用，请稍后重试' : '网络暂不可用，请稍后重试'
}

function discoveryStatusText(job) {
  if (!job) return ''
  const message = typeof job.message === 'string' ? job.message.trim() : ''
  if (message) return message.slice(0, 120)
  if (job.status === 'success') {
    const allianceName = job.result && typeof job.result.allianceName === 'string'
      ? job.result.allianceName.trim()
      : ''
    return `${allianceName || '妖盟'}已添加`
  }
  return DISCOVERY_PHASE_LABELS[job.phase] || DISCOVERY_PHASE_LABELS[job.status] || '正在查询添加进度…'
}

function publicDiscoveryJob(job, expectedId, unionId) {
  if (!job || typeof job !== 'object' || Array.isArray(job)
    || job.id !== expectedId || !['queued', 'running', 'success', 'failed'].includes(job.status)) {
    throw new Error('invalid discovery job')
  }
  const result = job.result && typeof job.result === 'object' ? job.result : null
  return {
    id: expectedId,
    unionId,
    status: job.status,
    phase: typeof job.phase === 'string' && Object.prototype.hasOwnProperty.call(DISCOVERY_PHASE_LABELS, job.phase)
      ? job.phase
      : '',
    message: typeof job.message === 'string' ? job.message.slice(0, 120) : '',
    result: result ? {
      allianceName: typeof result.allianceName === 'string' ? result.allianceName.slice(0, 80) : '',
    } : null,
  }
}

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
    allianceName: String(user.alliance_name || '我的妖盟'),
    regionName: String(user.region_name || `跨服 ${regionId}`),
  }
}

Page({
  data: {
    loading: true,
    summaryLoading: true,
    identity: null,
    myGuild: null,
    catalog: null,
    ranking: [],
    error: '',
    theme: 'light',
    canAddGuild: false,
    discoveryOpen: false,
    discoveryUnionId: '',
    discoveryJob: null,
    discoveryBusy: false,
    discoveryError: '',
    discoveryStatusText: '',
  },

  onShareAppMessage() {
    return share.createShareMessage()
  },

  onShow() {
    this._pageHidden = false
    this._pageDestroyed = false
    this.restoreDiscoveryJob()
    theme.syncPage(this)
    this.load()
    this.resumeDiscovery()
  },

  onHide() {
    this._pageHidden = true
    this.stopDiscoveryPolling()
  },

  onUnload() {
    this._pageHidden = true
    this._pageDestroyed = true
    this._discoverySubmissionVersion = (this._discoverySubmissionVersion || 0) + 1
    this._discoverySubmitting = false
    this.stopDiscoveryPolling()
  },

  async load() {
    if (this._pageDestroyed) return
    this.setData({ loading: true, summaryLoading: true, error: '' })
    try {
      const identity = await auth.ensureLogin().catch(() => null)
      const [rankings, status] = await Promise.all([
        api.get('/api/mini/data/rankings?board=alliance_power'),
        api.get('/api/mini/data/status'),
      ])
      const current = identity ? await auth.refreshIdentity().catch(() => identity) : null
      if (this._pageDestroyed) return
      this.setData({
        loading: false,
        summaryLoading: false,
        identity: current,
        canAddGuild: Boolean(current && !current.reviewAccess),
        myGuild: ownGuildFromIdentity(current),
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
      if (this._pageDestroyed) return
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

  openDiscovery() {
    if (!this.data.canAddGuild) return
    this.restoreDiscoveryJob()
    if (this._discoverySubmitting) {
      this.setData({ discoveryOpen: true, discoveryError: '' })
      return
    }
    const job = this.data.discoveryJob
    if (job && (job.status === 'queued' || job.status === 'running')) {
      this.setData({ discoveryOpen: true, discoveryBusy: false, discoveryError: '' })
      this.resumeDiscovery()
      return
    }
    this.setData({ discoveryOpen: true, discoveryUnionId: '', discoveryJob: null, discoveryBusy: false, discoveryError: '', discoveryStatusText: '' })
  },

  closeDiscovery() {
    this.stopDiscoveryPolling()
    this.setData({ discoveryOpen: false, discoveryBusy: Boolean(this._discoverySubmitting) })
  },

  restoreDiscoveryJob() {
    if (this.data.discoveryJob) return this.data.discoveryJob
    const job = readStoredDiscoveryJob()
    if (!job) return null
    this.setData({ discoveryJob: job, discoveryUnionId: job.unionId, discoveryStatusText: discoveryStatusText(job) })
    return job
  },

  stopDiscoveryPolling() {
    this._discoveryPollVersion = (this._discoveryPollVersion || 0) + 1
    if (this._discoveryTimer !== null && this._discoveryTimer !== undefined) clearTimeout(this._discoveryTimer)
    this._discoveryTimer = null
  },

  onDiscoveryInput(event) {
    this.setData({ discoveryUnionId: String(event.detail.value || '').replace(/[^\d#]/g, ''), discoveryError: '' })
  },

  async submitDiscovery() {
    if (this.data.discoveryBusy || this._discoverySubmitting || !this.data.canAddGuild) return
    const unionId = normalizeDiscoveryUnionId(this.data.discoveryUnionId)
    if (!unionId) {
      this.setData({ discoveryError: '请输入正确的数字妖盟 ID' })
      return
    }
    this.stopDiscoveryPolling()
    const version = this._discoverySubmissionVersion = (this._discoverySubmissionVersion || 0) + 1
    this._discoverySubmitting = true
    this.setData({ discoveryBusy: true, discoveryError: '', discoveryJob: null, discoveryStatusText: '正在提交添加请求…' })
    try {
      const identity = await auth.ensureLogin()
      if (version !== this._discoverySubmissionVersion) return
      if (!identity || identity.reviewAccess) {
        this.setData({ canAddGuild: false, identity: identity || null, discoveryBusy: false, discoveryStatusText: '', discoveryError: '当前账号暂不支持添加' })
        return
      }
      const result = await api.post('/api/mini/registration/discovery', { unionId })
      if (version !== this._discoverySubmissionVersion) return
      if (!result || !isDiscoveryJobId(result.jobId)) throw new Error('添加失败，请稍后重试')
      const job = { id: result.jobId, unionId, status: 'queued', phase: 'queued' }
      storeDiscoveryJob(job.id, unionId)
      this.setData({ discoveryJob: job, discoveryBusy: false, discoveryError: '', discoveryStatusText: discoveryStatusText(job) })
      if (!this._pageHidden && this.data.discoveryOpen) await this.resumeDiscovery()
    } catch (error) {
      if (version !== this._discoverySubmissionVersion) return
      const errorCode = error && error.response && error.response.data && error.response.data.error
      if (Number(error && error.response && error.response.status) === 403 && errorCode === 'mini_review_read_only') {
        this.setData({ canAddGuild: false })
      }
      this.setData({ discoveryBusy: false, discoveryStatusText: '', discoveryError: discoveryErrorMessage(error, 'submit') })
    } finally {
      if (version === this._discoverySubmissionVersion) this._discoverySubmitting = false
    }
  },

  resumeDiscovery() {
    const job = this.data.discoveryJob
    if (this._pageHidden || !this.data.discoveryOpen || !job?.id || !['queued', 'running'].includes(job.status)) return
    const active = this._discoveryActiveRequest
    if (active) {
      if (active.jobId === job.id && active.version === this._discoveryPollVersion) return active.promise
      return active.promise.catch(() => undefined).then(() => this.resumeDiscovery())
    }
    this.stopDiscoveryPolling()
    const version = this._discoveryPollVersion
    this.setData({ discoveryBusy: true, discoveryError: '' })
    return this.startDiscoveryPoll(job.id, version, 0)
  },

  startDiscoveryPoll(jobId, version, attempt) {
    const active = { jobId, version, promise: null }
    this._discoveryActiveRequest = active
    active.promise = this.pollDiscovery(jobId, version, attempt)
      .finally(() => {
        if (this._discoveryActiveRequest === active) this._discoveryActiveRequest = null
      })
    return active.promise
  },

  async pollDiscovery(jobId, version, attempt) {
    if (this._pageHidden || version !== this._discoveryPollVersion) return
    try {
      if (this._discoveryNeedsLogin) {
        const identity = await auth.ensureLogin()
        if (this._pageHidden || version !== this._discoveryPollVersion) return
        this._discoveryNeedsLogin = false
        this.setData({ identity: identity || null, canAddGuild: Boolean(identity && !identity.reviewAccess) })
      }
      const job = await api.get(`/api/mini/registration/discovery/${encodeURIComponent(jobId)}`)
      if (this._pageHidden || version !== this._discoveryPollVersion) return
      const currentJob = publicDiscoveryJob(job, jobId, this.data.discoveryJob && this.data.discoveryJob.unionId || '')
      this.setData({ discoveryJob: currentJob, discoveryStatusText: discoveryStatusText(currentJob) })
      if (currentJob.status === 'success' || currentJob.status === 'failed') {
        clearStoredDiscoveryJob()
        this.setData({ discoveryBusy: false })
        if (currentJob.status === 'success') this.load()
        return
      }
      if (attempt >= 179) {
        this.setData({ discoveryBusy: false, discoveryError: '仍在处理中，请稍后查看进度' })
        return
      }
      this._discoveryTimer = setTimeout(() => {
        this._discoveryTimer = null
        this.startDiscoveryPoll(jobId, version, attempt + 1)
      }, 2000)
    } catch (error) {
      if (this._pageHidden || version !== this._discoveryPollVersion) return
      if (Number(error && error.response && error.response.status) === 401) this._discoveryNeedsLogin = true
      if (Number(error && error.response && error.response.status) === 404) {
        const unionId = this.data.discoveryJob && this.data.discoveryJob.unionId || this.data.discoveryUnionId
        clearStoredDiscoveryJob()
        this.setData({ discoveryJob: null, discoveryUnionId: unionId, discoveryStatusText: '', discoveryBusy: false, discoveryError: discoveryErrorMessage(error, 'query') })
        return
      }
      this.setData({ discoveryBusy: false, discoveryError: discoveryErrorMessage(error, 'query') })
    }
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
