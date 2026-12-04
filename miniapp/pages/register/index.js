const api = require('../../services/api')
const auth = require('../../services/auth')
const theme = require('../../services/theme')

const regionsPath = '/api/registration/regions'
const discoveryPath = '/api/mini/registration/discovery'

function searchRows(rows, query, label, id) {
  const keyword = query.trim().toLowerCase()
  return keyword ? rows.filter(row => `${row[label]} ${row[id]}`.toLowerCase().includes(keyword)) : rows
}

function message(error, fallback) {
  return error?.response?.data?.message || fallback
}

function clearVerification(page) {
  page.verificationVersion = (page.verificationVersion || 0) + 1
  return { verified: false, verifying: false, password: '', confirmation: '', error: '' }
}

Page({
  data: {
    theme: 'light', step: 1, query: '', regions: [], alliances: [], region: null, alliance: null,
    filteredRegions: [], filteredAlliances: [], roleId: '', roleName: '',
    verified: false, verifying: false, loadingRegions: false, loadingAlliances: false,
    username: '', password: '', confirmation: '', submitting: false, registered: false, error: '',
    discoveryOpen: false, discoveryUnionId: '', discoveryBusy: false, discoveryJob: null, discoveryError: '',
  },

  onLoad() {
    this.closed = false
    theme.syncPage(this)
    return this.loadRegions()
  },

  onUnload() {
    this.closed = true
    if (this.discoveryTimer != null) clearTimeout(this.discoveryTimer)
  },

  async loadRegions() {
    if (this.data.loadingRegions) return
    this.setData({ loadingRegions: true, error: '' })
    try {
      const { rows } = await api.get(regionsPath)
      if (this.closed) return
      const regions = Array.isArray(rows) ? rows : []
      this.setData({
        regions,
        filteredRegions: searchRows(regions, this.data.query, 'name', 'id'),
        error: regions.length ? '' : '暂无可注册的山头',
      })
    } catch (error) {
      if (!this.closed) this.setData({ error: message(error, '山头加载失败，请重试') })
    } finally {
      if (!this.closed) this.setData({ loadingRegions: false })
    }
  },

  selectRegion(event) {
    if (this.data.step !== 1 || this.data.submitting || this.data.registered) return
    const region = this.data.filteredRegions[event.currentTarget.dataset.index]
    if (!region) return
    this.allianceVersion = (this.allianceVersion || 0) + 1
    this.setData({
      ...clearVerification(this), step: 2, query: '', region, alliance: null, alliances: [],
      filteredAlliances: [], loadingAlliances: false, roleId: '', roleName: '',
    })
    return this.loadAlliances()
  },

  async loadAlliances() {
    const { region } = this.data
    if (!region || this.data.loadingAlliances) return
    const version = this.allianceVersion = (this.allianceVersion || 0) + 1
    const current = () => !this.closed && this.allianceVersion === version
    this.setData({ loadingAlliances: true, error: '' })
    try {
      const { rows } = await api.get(`${regionsPath}/${region.id}/alliances`)
      if (!current()) return
      const alliances = Array.isArray(rows) ? rows : []
      this.setData({
        alliances,
        filteredAlliances: searchRows(alliances, this.data.query, 'allianceName', 'unionId'),
        error: alliances.length ? '' : '该山头暂无可注册的妖盟',
      })
    } catch (error) {
      if (current()) this.setData({ error: message(error, '妖盟加载失败，请重试') })
    } finally {
      if (current()) this.setData({ loadingAlliances: false })
    }
  },

  selectAlliance(event) {
    if (this.data.step !== 2 || this.data.submitting || this.data.registered) return
    const alliance = this.data.filteredAlliances[event.currentTarget.dataset.index]
    if (!alliance) return
    this.setData({ ...clearVerification(this), step: 3, query: '', alliance, roleId: '', roleName: '' })
  },

  onQuery(event) {
    const query = String(event.detail.value || '')
    if (this.data.step === 1) this.setData({ query, filteredRegions: searchRows(this.data.regions, query, 'name', 'id') })
    if (this.data.step === 2) this.setData({ query, filteredAlliances: searchRows(this.data.alliances, query, 'allianceName', 'unionId') })
  },

  changeRegion() {
    if (this.data.submitting || this.data.registered) return
    this.allianceVersion = (this.allianceVersion || 0) + 1
    this.setData({
      ...clearVerification(this), step: 1, query: '', region: null, alliance: null, alliances: [],
      filteredRegions: this.data.regions, filteredAlliances: [], loadingAlliances: false, roleId: '', roleName: '',
    })
  },

  editAlliance() {
    if (this.data.submitting || this.data.registered || !this.data.region) return
    this.setData({
      ...clearVerification(this), step: 2, query: '', alliance: null,
      filteredAlliances: this.data.alliances, roleId: '', roleName: '',
    })
  },

  editRole() {
    if (this.data.submitting || this.data.registered || !this.data.alliance) return
    this.setData({ ...clearVerification(this), step: 3 })
  },

  onRoleId(event) { this.updateRole('roleId', String(event.detail.value || '').replace(/\D/g, '')) },
  onRoleName(event) { this.updateRole('roleName', event.detail.value) },
  onUsername(event) { this.updateAccount('username', event.detail.value) },
  onPassword(event) { this.updateAccount('password', event.detail.value) },
  onConfirm(event) { this.updateAccount('confirmation', event.detail.value) },

  updateRole(field, value) {
    if (this.data.step === 3 && !this.data.submitting && !this.data.registered) {
      this.setData({ ...clearVerification(this), [field]: value })
    }
  },

  updateAccount(field, value) {
    if (this.data.verified && !this.data.submitting && !this.data.registered) this.setData({ [field]: value, error: '' })
  },

  memberFields() {
    const { region, alliance, roleId, roleName } = this.data
    return {
      regionId: region?.id,
      unionId: alliance?.unionId,
      gameRoleId: roleId.trim(),
      gameRoleName: roleName.trim(),
    }
  },

  async ensureGuest() {
    const identity = await auth.ensureLogin()
    if (this.closed) return false
    if (!identity || identity.reviewAccess) {
      this.setData({ error: '当前微信暂不能注册，请返回「我的」查看' })
      return false
    }
    if (identity?.bound) {
      this.setData({ error: '当前微信已绑定账号，请返回「我的」查看' })
      return false
    }
    if (identity?.rebindAvailableAt && Date.parse(identity.rebindAvailableAt) > Date.now()) {
      this.setData({ error: '当前微信处于换绑冷却期，请返回「我的」查看可换绑时间' })
      return false
    }
    return true
  },

  async verify() {
    if (this.data.step !== 3 || this.data.verifying || this.data.submitting || this.data.registered) return
    const member = this.memberFields()
    if (!member.regionId || !member.unionId || !/^\d{6,20}$/.test(member.gameRoleId) || !member.gameRoleName) {
      this.setData({ error: '请选择山头和妖盟，填写正确的角色 ID 和名称' })
      return
    }
    const version = this.verificationVersion
    const current = () => !this.closed && this.verificationVersion === version
    this.setData({ verifying: true, verified: false, error: '' })
    try {
      if (!await this.ensureGuest() || !current()) return
      const result = await api.post('/api/mini/registration/member/verify', member)
      if (!current()) return
      if (result?.ok !== true) throw new Error('Invalid verification response')
      this.setData({ verified: true, step: 4 })
    } catch (error) {
      if (current()) this.setData({ error: message(error, '角色核对未完成，请重试') })
    } finally {
      if (current()) this.setData({ verifying: false })
    }
  },

  async submit() {
    if (this.data.step !== 4 || !this.data.verified || this.data.submitting || this.data.registered) return
    const username = this.data.username.trim()
    const password = this.data.password.trim()
    if (!username || username.length > 24) {
      this.setData({ error: '请输入 1–24 位用户名' })
      return
    }
    if (password.length < 8 || password.length > 72 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      this.setData({ error: '密码须为 8–72 位，并同时包含字母和数字' })
      return
    }
    if (password !== this.data.confirmation.trim()) {
      this.setData({ error: '两次输入的密码不一致' })
      return
    }
    const member = this.memberFields()
    this.setData({ submitting: true, error: '' })
    try {
      if (!await this.ensureGuest() || this.closed) return
      const result = await api.post('/api/mini/auth/register', { ...member, username, password })
      if (result?.ok !== true || !result.token || !result.identity?.bound) throw new Error('Invalid registration response')
      api.saveToken(result.token)
      auth.saveIdentity(result.identity)
      if (!this.closed) {
        this.setData({ registered: true, password: '', confirmation: '' })
        wx.showToast({ title: '注册并绑定成功', icon: 'success' })
        this.openProfile()
      }
    } catch (error) {
      if (!this.closed) {
        const code = error?.response?.data?.error
        if (code === 'game_member_mismatch') {
          this.setData({ ...clearVerification(this), step: 3 })
        } else if (code === 'alliance_not_found') {
          this.editAllianceAfterSubmit = true
        }
        this.setData({ error: message(error, '未能确认注册结果，请先返回「我的」查看绑定状态') })
      }
    } finally {
      if (!this.closed) {
        this.setData({ submitting: false })
        if (this.editAllianceAfterSubmit) {
          this.editAllianceAfterSubmit = false
          const error = this.data.error
          this.editAlliance()
          this.setData({ error })
        }
      }
    }
  },

  openDiscovery() {
    if (this.data.step > 2) return
    this.setData({ discoveryOpen: true })
    if (this.data.discoveryJob && !this.data.discoveryBusy && ['queued', 'running'].includes(this.data.discoveryJob.status)) {
      return this.resumeDiscovery()
    }
  },

  closeDiscovery() {
    if (this.data.discoveryBusy) return
    this.setData({ discoveryOpen: false })
  },

  onDiscoveryInput(event) {
    if (!this.data.discoveryBusy && !this.data.discoveryJob) {
      this.setData({ discoveryUnionId: String(event.detail.value || '').replace(/[^\d#]/g, ''), discoveryError: '' })
    }
  },

  async submitDiscovery() {
    if (this.closed || this.data.discoveryBusy || this.data.discoveryJob) return
    const unionId = this.data.discoveryUnionId.trim().replace(/^#/, '')
    if (!/^\d{8,20}$/.test(unionId)) {
      this.setData({ discoveryError: '请输入正确的数字妖盟 ID' })
      return
    }
    this.setData({ discoveryBusy: true, discoveryError: '', error: '' })
    try {
      if (!await this.ensureGuest() || this.closed) {
        if (!this.closed) this.setData({ discoveryBusy: false, discoveryError: this.data.error, error: '' })
        return
      }
      const result = await api.post(discoveryPath, { unionId })
      if (this.closed) return
      if (!/^[0-9a-f-]{36}$/i.test(result?.jobId || '')) throw new Error('Invalid job')
      const job = { id: result.jobId, status: 'queued', message: '补录请求已提交，正在等待处理' }
      this.setData({ discoveryJob: job })
      await this.pollDiscovery(job.id, 0)
    } catch (error) {
      if (!this.closed) this.setData({ discoveryBusy: false, discoveryError: message(error, '未能确认补录提交结果，请稍后重试') })
    }
  },

  async resumeDiscovery() {
    const job = this.data.discoveryJob
    if (this.closed || this.data.discoveryBusy || !job || !['queued', 'running'].includes(job.status)) return
    this.setData({ discoveryBusy: true, discoveryError: '' })
    try {
      await auth.ensureLogin()
      if (!this.closed) await this.pollDiscovery(job.id, 0)
    } catch (error) {
      if (!this.closed) this.setData({ discoveryBusy: false, discoveryError: message(error, '暂时无法查询补录进度') })
    }
  },

  async pollDiscovery(jobId, attempt) {
    try {
      const job = await api.get(`${discoveryPath}/${encodeURIComponent(jobId)}`)
      if (this.closed) return
      if (!job || !['queued', 'running', 'success', 'failed'].includes(job.status)) throw new Error('Invalid job')
      this.setData({ discoveryJob: { ...job, id: jobId } })
      if (job.status === 'success' || job.status === 'failed') {
        this.setData({ discoveryBusy: false })
        return
      }
      if (attempt >= 179) {
        this.setData({ discoveryBusy: false, discoveryError: '仍在处理中，可稍后再次查看进度' })
        return
      }
      this.discoveryTimer = setTimeout(() => {
        this.discoveryTimer = null
        if (!this.closed) this.pollDiscovery(jobId, attempt + 1)
      }, 2000)
    } catch (error) {
      if (!this.closed) {
        const expired = error?.response?.status === 404
        this.setData({
          discoveryBusy: false, ...(expired ? { discoveryJob: null } : {}),
          discoveryError: message(error, '暂时无法查询补录进度，可重试查询'),
        })
      }
    }
  },

  resetDiscovery() {
    if (this.data.discoveryBusy) return
    this.setData({ discoveryJob: null, discoveryError: '' })
  },

  async finishDiscovery() {
    if (this.data.discoveryBusy || this.data.discoveryJob?.status !== 'success') return
    this.setData({ discoveryOpen: false, discoveryJob: null, discoveryError: '', discoveryUnionId: '' })
    this.changeRegion()
    await this.loadRegions()
  },

  backToLogin() {
    if (this.data.submitting || this.data.discoveryBusy) return
    const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : []
    if (pages[pages.length - 2]?.route === 'pages/login/index') {
      wx.navigateBack({ delta: 1 })
      return
    }
    wx.redirectTo({ url: '/pages/login/index' })
  },

  openProfile() {
    wx.switchTab({ url: '/pages/profile/index' })
  },
})
