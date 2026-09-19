const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatNumber, formatPower } = require('../../services/format')
const theme = require('../../services/theme')
const share = require('../../services/share')

const SCOPES = [
  { value: 'all', label: '全部' },
  { value: 'alliances', label: '妖盟' },
  { value: 'members', label: '成员' },
]
const FIELDS = [
  { value: 'power', label: '个人战力', unit: '万亿' }, { value: 'level', label: '等级', unit: '级' },
  { value: 'damage_buff', label: '增伤', unit: '%' }, { value: 'damage_reduction', label: '减伤', unit: '%' },
  { value: 'strong_spirit', label: '强灵', unit: '%' }, { value: 'weak_spirit', label: '弱灵', unit: '%' },
  { value: 'strong_heal', label: '强疗', unit: '%' }, { value: 'weak_heal', label: '弱疗', unit: '%' },
]
const OPS = [
  { value: 'gt', label: '大于' }, { value: 'gte', label: '大于等于' },
  { value: 'lt', label: '小于' }, { value: 'lte', label: '小于等于' },
  { value: 'eq', label: '等于' }, { value: 'between', label: '区间' },
]
function exactDecimalKey(value) {
  const parts = String(value).split('.')
  return parts[0].padStart(18, '0') + (parts[1] || '').padEnd(12, '0')
}

function normalizeServerLabel(value) {
  return String(value || '').replace(/\s/g, '').replace(/山(?=\d|$)/g, '').replace(/服$/, '')
}

function normalizeAlliance(row) {
  return {
    ...row,
    memberCountText: formatNumber(row.memberCount),
    powerText: formatPower(row.totalPower),
  }
}

function normalizeMember(row) {
  const hasWorldLevel = row.universeLevel != null
  const hasSpinalLevel = row.divineSpinalLevel != null
  return {
    ...row,
    powerText: formatPower(row.power),
    roleLevelText: formatNumber(row.roleLevel),
    hasWorldLevel,
    worldLevelText: hasWorldLevel ? formatNumber(row.universeLevel) : '',
    hasSpinalLevel,
    spinalLevelText: hasSpinalLevel ? formatNumber(row.divineSpinalLevel) : '',
  }
}

Page({
  data: {
    input: '',
    query: '',
    scope: 'all',
    scopes: SCOPES,
    loading: false,
    searched: false,
    accessDenied: false,
    error: '',
    alliances: [],
    members: [],
    regions: [],
    resultCount: 0,
    resultCountText: '0',
    theme: 'light',
    serverInput: '', serverOptions: [], selectedServers: [],
    guildInput: '', guildOptions: [], selectedGuilds: [],
    conditions: [], fields: FIELDS, operators: OPS,
    sortIndex: 0, directionIndex: 1, directions: ['升序', '降序'],
    offset: 0, memberTotal: 0, page: 1, pages: 1, filterError: '',
    batchOpen: false, batchText: '', batchPending: false, batchError: '', batchReport: null,
  },

  onShareAppMessage() {
    return share.createShareMessage()
  },

  onShow() {
    theme.syncPage(this)
  },

  onInput(event) {
    this.setData({ input: String(event.detail.value || '') })
  },

  selectScope(event) {
    const scope = event.currentTarget.dataset.scope || 'all'
    this.setData({ scope }, () => {
      if (this.data.query) this.search()
    })
  },

  onUnload() { clearTimeout(this.serverTimer); clearTimeout(this.guildTimer); this.searchVersion = (this.searchVersion || 0) + 1; this.batchVersion = (this.batchVersion || 0) + 1 },

  toggleBatch() { this.setData({ batchOpen: !this.data.batchOpen }) },
  onBatchInput(event) { this.setData({ batchText: String(event.detail.value || ''), batchReport: null, batchError: '' }) },
  async addBatch() {
    if (this.data.batchPending || !this.data.batchText.trim()) return
    const version = this.batchVersion = (this.batchVersion || 0) + 1
    this.setData({ batchPending: true, batchError: '', batchReport: null })
    try {
      await auth.ensureLogin()
      const result = await api.get(`/api/mini/data/search?batch=1&text=${encodeURIComponent(this.data.batchText)}`)
      if (version !== this.batchVersion) return
      const previous = this.data.selectedServers
      const merged = [...new Map([...previous, ...result.servers].map(row => [row.id, row])).values()]
      if (merged.length > 200) { this.setData({ batchError: '最多选择200个区服，请先移除部分已选区服' }); return }
      const added = merged.length - previous.length
      this.setData({ selectedServers: merged, batchText: result.unresolved.map(row => row.input).join('\n'),
        serverOptions: this.data.serverOptions.map(row => ({ ...row, checked: merged.some(selected => selected.id === row.id) })),
        batchReport: { ...result, added, skipped: result.duplicateCount + result.servers.length - added } })
    } catch (error) {
      const messages = {
        400: '区服列表无效，请检查格式和长度',
        401: '登录已失效，请重新登录后重试',
        403: '请先绑定具有搜索权限的网站账号',
        429: '请求过于频繁，请稍后重试',
      }
      const message = messages[error?.response?.status]
        || (/timeout/i.test(String(error?.errMsg || '')) ? '请求超时，请稍后重试' : '批量识别暂时不可用，请稍后重试')
      if (version === this.batchVersion) this.setData({ batchError: message })
    } finally { if (version === this.batchVersion) this.setData({ batchPending: false }) }
  },

  onServerInput(event) {
    const query = String(event.detail.value || '')
    this.setData({ serverInput: query })
    clearTimeout(this.serverTimer)
    if (!query.trim()) { this.setData({ serverOptions: [] }); return }
    this.serverTimer = setTimeout(async () => {
      try {
        await auth.ensureLogin()
        const result = await api.get(`/api/mini/data/search?options=1&q=${encodeURIComponent(query)}`)
        if (this.data.serverInput !== query) return
        const options = (result.servers || []).map(row => ({ ...row, checked: this.data.selectedServers.some(s => s.id === row.id) }))
        const exact = options.filter(row => normalizeServerLabel(row.label) === normalizeServerLabel(query))
        if (exact.length === 1 && !this.data.selectedServers.some(row => row.id === exact[0].id)) {
          this.setData({ selectedServers: [...this.data.selectedServers, { id: exact[0].id, label: exact[0].label }], serverOptions: options.map(row => ({ ...row, checked: row.id === exact[0].id })) })
        } else {
          this.setData({ serverOptions: options })
        }
      } catch { this.setData({ filterError: '区服选项加载失败' }) }
    }, 250)
  },
  selectServers(event) {
    const checked = event.detail.value.map(Number)
    const visible = this.data.serverOptions.map(row => row.id)
    const retained = this.data.selectedServers.filter(row => !visible.includes(row.id))
    this.setData({ selectedServers: [...retained, ...this.data.serverOptions.filter(row => checked.includes(row.id))], serverOptions: this.data.serverOptions.map(row => ({ ...row, checked: checked.includes(row.id) })) })
  },
  removeServer(event) {
    const id = Number(event.currentTarget.dataset.id)
    this.setData({ selectedServers: this.data.selectedServers.filter(row => row.id !== id), serverOptions: this.data.serverOptions.map(row => ({ ...row, checked: row.id === id ? false : row.checked })) })
  },
  onGuildInput(event) {
    const query = String(event.detail.value || '')
    this.setData({ guildInput: query })
    clearTimeout(this.guildTimer)
    if (!query.trim()) { this.setData({ guildOptions: [] }); return }
    this.guildTimer = setTimeout(async () => {
      try {
        await auth.ensureLogin()
        const result = await api.get(`/api/mini/data/search?q=${encodeURIComponent(query)}&scope=alliances`)
        if (this.data.guildInput !== query) return
        this.setData({ guildOptions: (result.alliances || []).map(row => ({ id: row.unionId, label: row.name, checked: this.data.selectedGuilds.some(s => s.id === row.unionId) })) })
      } catch { this.setData({ filterError: '妖盟选项加载失败' }) }
    }, 250)
  },
  selectGuilds(event) {
    const checked = event.detail.value
    const visible = this.data.guildOptions.map(row => row.id)
    this.setData({ selectedGuilds: [...this.data.selectedGuilds.filter(row => !visible.includes(row.id)), ...this.data.guildOptions.filter(row => checked.includes(row.id))], guildOptions: this.data.guildOptions.map(row => ({ ...row, checked: checked.includes(row.id) })) })
  },
  removeGuild(event) {
    const id = String(event.currentTarget.dataset.id)
    this.setData({ selectedGuilds: this.data.selectedGuilds.filter(row => row.id !== id), guildOptions: this.data.guildOptions.map(row => ({ ...row, checked: row.id === id ? false : row.checked })) })
  },
  addCondition() {
    if (this.data.conditions.length >= 16) return
    this.setData({ conditions: [...this.data.conditions, { fieldIndex: 0, opIndex: 0, value: '', max: '' }] })
  },
  removeCondition(event) { this.setData({ conditions: this.data.conditions.filter((_, i) => i !== Number(event.currentTarget.dataset.index)) }) },
  changeCondition(event) {
    const { index, key } = event.currentTarget.dataset
    const value = key === 'fieldIndex' || key === 'opIndex' ? Number(event.detail.value) : event.detail.value
    this.setData({ conditions: this.data.conditions.map((row, i) => i === Number(index) ? { ...row, [key]: value } : row) })
  },
  changeSort(event) { this.setData({ [event.currentTarget.dataset.key]: Number(event.detail.value) }, () => { if (this.data.searched) this.search() }) },
  resetFilters() {
    this.searchVersion = (this.searchVersion || 0) + 1
    this.batchVersion = (this.batchVersion || 0) + 1
    this.setData({ batchOpen: false, batchText: '', batchPending: false, batchError: '', batchReport: null })
    this.setData({ input: '', query: '', serverInput: '', guildInput: '', selectedServers: [], selectedGuilds: [], serverOptions: [], guildOptions: [], conditions: [], sortIndex: 0, directionIndex: 1, searched: false, loading: false, filterError: '', error: '', members: [], alliances: [], regions: [], offset: 0 })
  },
  previousPage() { return this.performSearch(Math.max(0, this.data.offset - 50)) },
  nextPage() { return this.performSearch(this.data.offset + 50) },

  async search() {
    return this.performSearch(0)
  },
  async performSearch(offset) {
    const query = String(this.data.input || '').trim()
    const conditions = this.data.conditions.map(row => ({ field: FIELDS[row.fieldIndex].value, op: OPS[row.opIndex].value, value: row.value, max: row.max }))
    for (const row of conditions) {
      if (!/^\d{1,18}(?:\.\d{1,12})?$/.test(row.value) || (row.op === 'between' && (!/^\d{1,18}(?:\.\d{1,12})?$/.test(row.max) || exactDecimalKey(row.max) < exactDecimalKey(row.value)))) {
        this.setData({ filterError: '请填写有效数值，区间上限不能小于下限' }); return
      }
    }
    const filters = { servers: this.data.selectedServers.map(row => row.id), unions: this.data.selectedGuilds.map(row => row.id), conditions, sort: FIELDS[this.data.sortIndex].value, direction: this.data.directionIndex ? 'desc' : 'asc' }
    const scope = filters.servers.length || filters.unions.length || conditions.length ? 'members' : this.data.scope
    const version = this.searchVersion = (this.searchVersion || 0) + 1
    this.setData({ loading: true, searched: true, query, scope, error: '', filterError: '', accessDenied: false })
    try {
      await auth.ensureLogin()
      const result = await api.get(`/api/mini/data/search?q=${encodeURIComponent(query)}&scope=${scope}&limit=50&offset=${offset}&filters=${encodeURIComponent(JSON.stringify(filters))}`)
      if (version !== this.searchVersion) return
      const alliances = (result.alliances || []).map(normalizeAlliance)
      const members = (result.members || []).map(normalizeMember)
      const regions = []
      const memberTotal = result.memberTotal == null ? members.length : result.memberTotal
      const resultCount = alliances.length + memberTotal + regions.length
      this.setData({
        loading: false,
        alliances,
        members,
        regions,
        resultCount,
        resultCountText: formatNumber(resultCount),
        memberTotal, offset, page: Math.floor(offset / 50) + 1, pages: Math.max(1, Math.ceil(memberTotal / 50)),
      })
    } catch (error) {
      if (version !== this.searchVersion) return
      this.setData({
        loading: false,
        alliances: [],
        members: [],
        regions: [],
        resultCount: 0,
        resultCountText: '0',
        accessDenied: error?.response?.status === 403,
        error: '暂无可展示内容',
      })
    }
  },

  openGuild(event) {
    const row = event.currentTarget.dataset.row || {}
    const regionId = Number(row.regionId)
    const unionId = String(row.unionId || '')
    if (!Number.isInteger(regionId) || regionId < 1 || !unionId) return
    wx.navigateTo({ url: `/pages/guild-detail/index?regionId=${encodeURIComponent(regionId)}&unionId=${encodeURIComponent(unionId)}` })
  },

  openMember(event) {
    const row = event.currentTarget.dataset.row || {}
    const regionId = Number(row.regionId)
    const unionId = String(row.unionId || '')
    const memberId = String(row.playerId || '')
    if (!Number.isInteger(regionId) || regionId < 1 || !unionId || !memberId) return
    wx.navigateTo({ url: `/pages/member-detail/index?regionId=${encodeURIComponent(regionId)}&unionId=${encodeURIComponent(unionId)}&memberId=${encodeURIComponent(memberId)}` })
  },

  goProfile() {
    wx.switchTab({ url: '/pages/profile/index' })
  },
})
