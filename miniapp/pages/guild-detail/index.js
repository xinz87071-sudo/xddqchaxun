const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatAttrPercent, formatNumber, formatPower } = require('../../services/format')
const theme = require('../../services/theme')
const share = require('../../services/share')

const GUILD_HISTORY_RANGES = [7, 15, 30, 60, 90]
const MEMBER_SORT_OPTIONS = [
  { field: 'latest_power', direction: 'desc', label: '战力：高到低' },
  { field: 'latest_power', direction: 'asc', label: '战力：低到高' },
  { field: 'role_name', direction: 'asc', label: '角色名：A-Z' },
  { field: 'role_name', direction: 'desc', label: '角色名：Z-A' },
  { field: 'rate', direction: 'desc', label: '评级：高到低' },
  { field: 'rate', direction: 'asc', label: '评级：低到高' },
  { field: 'role_level', direction: 'desc', label: '等级：高到低' },
  { field: 'role_level', direction: 'asc', label: '等级：低到高' },
  { field: 'damage_buff', direction: 'desc', label: '增伤：高到低' },
  { field: 'damage_reduction', direction: 'desc', label: '减伤：高到低' },
  { field: 'bonus_sum', direction: 'desc', label: '增减和：高到低' },
  { field: 'strong_spirit', direction: 'desc', label: '强灵：高到低' },
  { field: 'weak_spirit', direction: 'desc', label: '弱灵：高到低' },
  { field: 'strong_heal', direction: 'desc', label: '强疗：高到低' },
  { field: 'weak_heal', direction: 'desc', label: '弱疗：高到低' },
]

function displayDate(value) {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value)
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function numeric(value) {
  const parsed = Number(String(value == null ? '' : value).replace(/,/g, ''))
  return Number.isFinite(parsed) ? parsed : 0
}

function rateLabel(value) {
  const rate = Number(value)
  if (rate >= 4) return '至尊'
  if (rate === 3) return '巅峰'
  if (rate === 2) return '精锐'
  if (rate === 1) return '逍遥'
  return '云游'
}

function normalizeMember(member) {
  const rate = Number(member.rate || 0)
  const bonusSum = numeric(member.damage_buff) + numeric(member.damage_reduction)
  return {
    ...member,
    bonus_sum: bonusSum,
    powerText: formatPower(member.latest_power),
    levelText: formatNumber(member.role_level),
    rateText: rateLabel(rate),
    hasRate: rate > 0,
    rateClass: `member-rate member-rate--${Math.max(0, Math.min(4, rate))}`,
    attributes: [
      { label: '增伤', value: formatAttrPercent(member.damage_buff) },
      { label: '减伤', value: formatAttrPercent(member.damage_reduction) },
      { label: '增减和', value: formatAttrPercent(bonusSum) },
      { label: '强灵', value: formatAttrPercent(member.strong_spirit) },
      { label: '弱灵', value: formatAttrPercent(member.weak_spirit) },
      { label: '强疗', value: formatAttrPercent(member.strong_heal) },
      { label: '弱疗', value: formatAttrPercent(member.weak_heal) },
    ],
  }
}

function normalizeDeparted(member) {
  return {
    ...member,
    powerText: formatPower(member.last_power),
    levelText: formatNumber(member.role_level),
    departedAtText: displayDate(member.departed_at),
  }
}

function normalizeHistory(rows) {
  const values = Array.isArray(rows) ? rows : []
  const maxPower = Math.max(1, ...values.map((row) => numeric(row.total_power)))
  return values.map((row, index) => ({
    ...row,
    label: displayDate(row.recorded_at).slice(5, 10),
    powerText: formatPower(row.total_power),
    memberCountText: formatNumber(row.member_count),
    powerRatio: Math.max(4, Math.round(numeric(row.total_power) / maxPower * 100)),
    pointIndex: index,
  }))
}

function normalizeGuildPayload(payload) {
  const guild = payload?.guild || {}
  const premiumAccess = payload?.access?.premium === true
  const ownGuild = payload?.access?.ownGuild === true || guild.is_own_alliance === true
  const members = premiumAccess ? (payload.members || []).map(normalizeMember) : []
  const regionParts = [guild.region_name, guild.parent_alliance]
  regionParts.push(ownGuild ? '我的妖盟' : '跨区妖盟')
  return {
    guild: {
      ...guild,
      powerText: formatPower(guild.total_power),
      updatedAtText: displayDate(guild.last_update_at),
      regionText: regionParts.filter(Boolean).join(' · '),
      gradeRows: [
        { label: '至尊', value: `${guild.grades?.S?.current ?? guild.grade_s_num ?? 0}${guild.rating_has_quota === false ? '' : `/${guild.grades?.S?.max ?? guild.grade_s_max ?? 0}`}` },
        { label: '巅峰', value: `${guild.grades?.A?.current ?? guild.grade_a_num ?? 0}${guild.rating_has_quota === false ? '' : `/${guild.grades?.A?.max ?? guild.grade_a_max ?? 0}`}` },
        { label: '精锐', value: `${guild.grades?.B?.current ?? guild.grade_b_num ?? 0}${guild.rating_has_quota === false ? '' : `/${guild.grades?.B?.max ?? guild.grade_b_max ?? 0}`}` },
        { label: '逍遥', value: `${guild.grades?.C?.current ?? guild.grade_c_num ?? 0}${guild.rating_has_quota === false ? '' : `/${guild.grades?.C?.max ?? guild.grade_c_max ?? 0}`}` },
      ],
      leaders: (guild.leaders || []).map((leader) => ({ ...leader, powerText: formatPower(leader.power) })),
    },
    members,
    departed: premiumAccess ? (payload.departed || []).map(normalizeDeparted) : [],
    changes: payload?.changes || { days: 30, joined: 0, left: 0 },
    premiumAccess,
    ownGuild,
    ratingConfigured: payload?.meta?.ratingConfigured === true,
    canConfigureRatingAccount: payload?.access?.canConfigureRatingAccount === true,
    canExportMembers: payload?.access?.canExportMembers === true,
    exportOptions: payload?.access?.exportOptions || [],
    history: normalizeHistory(payload?.history || []),
  }
}

function validRouteId(value) {
  return /^[A-Za-z0-9._~-]{1,128}$/.test(String(value || ''))
}

function drawGuildPowerXAxis(context, points, left, bottom, width) {
  const visibleStep = Math.max(1, Math.ceil((points.length - 1) / 5))
  const labels = new Set([0, points.length - 1])
  for (let index = visibleStep; index < points.length - 1; index += visibleStep) labels.add(index)
  context.fillStyle = '#839498'
  context.font = '10px sans-serif'
  context.textAlign = 'center'
  context.textBaseline = 'top'
  for (const index of labels) {
    const x = left + width * index / Math.max(1, points.length - 1)
    context.fillText(points[index].label || '', x, bottom + 10)
  }
}

function drawGuildPowerYAxis(context, left, top, width, height, minValue, maxValue) {
  const tickCount = 4
  context.fillStyle = '#839498'
  context.font = '10px sans-serif'
  context.textAlign = 'left'
  context.textBaseline = 'middle'
  for (let index = 0; index < tickCount; index += 1) {
    const ratio = index / (tickCount - 1)
    const y = top + height * ratio
    const value = maxValue - (maxValue - minValue) * ratio
    context.fillText(index === 0 ? formatPower(maxValue) : formatPower(value), left + width + 8, y)
  }
}

function canvasDrawLine(selector, points, field, color, fillColor) {
  if (!Array.isArray(points) || points.length < 2 || !wx.createSelectorQuery) return
  wx.createSelectorQuery().select(selector).fields({ node: true, size: true }).exec((result) => {
    const target = result && result[0]
    const canvas = target?.node
    if (!canvas || !target.width || !target.height) return
    const dpr = wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : 1
    canvas.width = target.width * dpr
    canvas.height = target.height * dpr
    const context = canvas.getContext('2d')
    context.scale(dpr, dpr)
    const values = points.map((point) => numeric(point[field]))
    const sourceLow = Math.min(...values)
    const sourceHigh = Math.max(...values)
    const padding = Math.max(Math.abs(sourceHigh) * 0.025, 1)
    const low = sourceLow === sourceHigh ? Math.max(0, sourceLow - padding) : sourceLow - padding
    const high = sourceLow === sourceHigh ? sourceHigh + padding : sourceHigh + padding
    const spread = Math.max(1, high - low)
    const left = 24
    const top = 18
    const rightAxisWidth = 86
    const width = Math.max(1, target.width - left - rightAxisWidth)
    const height = Math.max(1, target.height - top - 46)
    const bottom = top + height
    context.clearRect(0, 0, target.width, target.height)
    context.strokeStyle = '#d3dde0'
    context.lineWidth = 1
    context.setLineDash([4, 4])
    for (let index = 0; index < 4; index += 1) {
      const y = top + height / 3 * index
      context.beginPath()
      context.moveTo(left, y)
      context.lineTo(left + width, y)
      context.stroke()
    }
    context.setLineDash([])
    drawGuildPowerYAxis(context, left, top, width, height, low, high)
    drawGuildPowerXAxis(context, points, left, bottom, width)
    context.beginPath()
    points.forEach((point, index) => {
      const x = left + width * index / Math.max(1, points.length - 1)
      const y = top + height - (numeric(point[field]) - low) / spread * height
      if (index === 0) context.moveTo(x, y)
      else context.lineTo(x, y)
    })
    context.lineTo(left + width, bottom)
    context.lineTo(left, bottom)
    context.closePath()
    context.fillStyle = fillColor
    context.fill()
    context.beginPath()
    points.forEach((point, index) => {
      const x = left + width * index / Math.max(1, points.length - 1)
      const y = top + height - (numeric(point[field]) - low) / spread * height
      if (index === 0) context.moveTo(x, y)
      else context.lineTo(x, y)
    })
    context.strokeStyle = color
    context.lineWidth = 2
    context.stroke()
  })
}

function canvasDrawDistribution(selector, members, compareMembers) {
  const rows = [...(members || []), ...(compareMembers || [])]
  if (!rows.length || !wx.createSelectorQuery) return
  wx.createSelectorQuery().select(selector).fields({ node: true, size: true }).exec((result) => {
    const target = result && result[0]
    const canvas = target?.node
    if (!canvas || !target.width || !target.height) return
    const dpr = wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : 1
    canvas.width = target.width * dpr
    canvas.height = target.height * dpr
    const context = canvas.getContext('2d')
    context.scale(dpr, dpr)
    const left = 28
    const top = 18
    const width = Math.max(1, target.width - 48)
    const height = Math.max(1, target.height - 38)
    context.clearRect(0, 0, target.width, target.height)
    context.strokeStyle = '#d3dde0'
    context.lineWidth = 1
    context.setLineDash([4, 4])
    for (let index = 0; index < 4; index += 1) {
      const y = top + height / 3 * index
      context.beginPath()
      context.moveTo(left, y)
      context.lineTo(left + width, y)
      context.stroke()
    }
    context.setLineDash([])
    const maxPower = Math.max(1, ...rows.map((member) => numeric(member.latest_power)))
    const draw = (list, color) => list.forEach((member, index) => {
      const x = left + width * index / Math.max(1, list.length - 1)
      const y = top + height - numeric(member.latest_power) / maxPower * height
      context.beginPath()
      context.arc(x, y, 4, 0, Math.PI * 2)
      context.fillStyle = color
      context.fill()
      context.strokeStyle = '#ffffff'
      context.stroke()
    })
    draw(members || [], '#3fb79f')
    draw(compareMembers || [], '#a9680d')
  })
}

Page({
  data: {
    loading: true,
    error: '',
    accessDenied: false,
    premiumAccess: false,
    guild: null,
    members: [],
    visibleMembers: [],
    memberQuery: '',
    memberSortIndex: 0,
    memberSortOptions: MEMBER_SORT_OPTIONS,
    memberSortLabel: MEMBER_SORT_OPTIONS[0].label,
    departed: [],
    changes: { days: 30, joined: 0, left: 0 },
    history: [],
    historyDays: 30,
    historyRanges: GUILD_HISTORY_RANGES,
    activeTab: 'active',
    ownGuild: false,
    canConfigureRatingAccount: false,
    canExportMembers: false,
    exportOptions: [],
    exporting: '',
    comparison: null,
    comparisonOpen: false,
    comparisonLoading: false,
    comparisonQuery: '',
    comparisonCandidates: [],
    comparisonVisible: [],
    ratingDialogOpen: false,
    ratingAccount: '',
    ratingPassword: '',
    ratingSubmitting: false,
    theme: 'light',
  },

  onShareAppMessage() {
    return share.createShareMessage()
  },

  onLoad(options) {
    this._regionId = Number(options.regionId)
    this._unionId = String(options.unionId || '')
    theme.syncPage(this)
    if (!Number.isInteger(this._regionId) || this._regionId < 1 || !validRouteId(this._unionId)) {
      this.setData({ loading: false, error: '未找到可查看的妖盟' })
      return
    }
    this.load()
  },

  onShow() {
    theme.syncPage(this)
  },

  async load() {
    const regionId = this._regionId
    const unionId = this._unionId
    if (!regionId || !unionId) return
    this.setData({ loading: true, error: '', accessDenied: false, comparison: null })
    try {
      await auth.ensureLogin()
      const result = await api.get(`/api/mini/data/cross/${regionId}/union/${unionId}`)
      const view = normalizeGuildPayload(result)
       this.setData({
         loading: false,
         ...view,
         memberQuery: '',
         memberSortIndex: 0,
         memberSortLabel: MEMBER_SORT_OPTIONS[0].label,
       }, () => {
         this.applyMemberFilters()
         this.drawCharts()
         if (view.premiumAccess) this.loadHistory(this.data.historyDays)
       })
    } catch (error) {
      const status = error?.response?.status
      this.setData({
        loading: false,
        guild: null,
        accessDenied: status === 401 || status === 403,
        error: status === 401 || status === 403 ? '' : '暂无可展示内容',
      })
    }
  },

  async loadHistory(days) {
    const regionId = this._regionId
    const unionId = this._unionId
    if (!regionId || !unionId || !this.data.premiumAccess) return
    try {
      const result = await api.get(`/api/mini/data/cross/${regionId}/${unionId}/power-history?days=${days}`)
      this.setData({ historyDays: days, history: normalizeHistory(result.rows || []) }, () => this.drawCharts())
    } catch {
      this.setData({ historyDays: days, history: [] }, () => this.drawCharts())
    }
  },

  selectHistoryRange(event) {
    const days = Number(event.currentTarget.dataset.days)
    if (!GUILD_HISTORY_RANGES.includes(days) || days === this.data.historyDays) return
    this.loadHistory(days)
  },

  selectMemberTab(event) {
    const tab = event.currentTarget.dataset.tab === 'departed' ? 'departed' : 'active'
    this.setData({ activeTab: tab })
  },

  applyMemberFilters() {
    const query = String(this.data.memberQuery || '').trim().toLowerCase()
    const option = MEMBER_SORT_OPTIONS[Number(this.data.memberSortIndex)] || MEMBER_SORT_OPTIONS[0]
    const multiplier = option.direction === 'asc' ? 1 : -1
    const visibleMembers = [...(this.data.members || [])]
      .filter((member) => !query || String(member.role_name || '').toLowerCase().includes(query))
      .sort((left, right) => {
        if (option.field === 'role_name') {
          return String(left.role_name || '').localeCompare(String(right.role_name || ''), 'zh-Hans-CN') * multiplier
        }
        const difference = numeric(left[option.field]) - numeric(right[option.field])
        if (difference) return difference * multiplier
        return String(left.role_name || '').localeCompare(String(right.role_name || ''), 'zh-Hans-CN')
      })
    this.setData({ visibleMembers, memberSortLabel: option.label })
  },

  onMemberQuery(event) {
    this.setData({ memberQuery: String(event.detail.value || '') }, () => this.applyMemberFilters())
  },

  selectMemberSort(event) {
    const memberSortIndex = Number(event.detail.value)
    if (!Number.isInteger(memberSortIndex) || !MEMBER_SORT_OPTIONS[memberSortIndex]) return
    this.setData({ memberSortIndex }, () => this.applyMemberFilters())
  },

  openMember(event) {
    if (!this.data.premiumAccess) return
    const member = event.currentTarget.dataset.member || {}
    const regionId = this._regionId
    const unionId = this._unionId
    if (!regionId || !unionId || !validRouteId(member.id)) return
    wx.navigateTo({ url: `/pages/member-detail/index?regionId=${encodeURIComponent(regionId)}&unionId=${encodeURIComponent(unionId)}&memberId=${encodeURIComponent(member.id)}` })
  },

  async downloadMembers(event) {
    const scope = String(event.currentTarget.dataset.scope || '')
    if (!this.data.canExportMembers || !scope) return
    this.setData({ exporting: scope })
    try {
      const path = `/api/mini/data/cross/${this._regionId}/union/${this._unionId}/export?scope=${encodeURIComponent(scope)}`
      const filePath = await api.download(path)
      wx.openDocument({ filePath, showMenu: true })
    } catch {
      wx.showToast({ title: '导出未完成', icon: 'none' })
    } finally {
      this.setData({ exporting: '' })
    }
  },

  openRatingAccount() {
    if (!this.data.canConfigureRatingAccount) return
    this.setData({ ratingDialogOpen: true, ratingAccount: '', ratingPassword: '' })
  },

  closeRatingAccount() {
    if (this.data.ratingSubmitting) return
    this.setData({ ratingDialogOpen: false, ratingAccount: '', ratingPassword: '' })
  },

  onRatingAccountInput(event) {
    this.setData({ ratingAccount: String(event.detail.value || '') })
  },

  onRatingPasswordInput(event) {
    this.setData({ ratingPassword: String(event.detail.value || '') })
  },

  async submitRatingAccount() {
    const account = String(this.data.ratingAccount || '').trim()
    const password = String(this.data.ratingPassword || '')
    if (!account || !password || !this.data.canConfigureRatingAccount) return
    this.setData({ ratingSubmitting: true })
    try {
      const result = await api.post(`/api/mini/data/cross/${this._regionId}/union/${this._unionId}/rating-account`, { account, password })
      this.setData({ ratingDialogOpen: false, ratingAccount: '', ratingPassword: '', ratingSubmitting: false })
      wx.showToast({ title: result.message || '已提交审核', icon: 'none' })
      this.load()
    } catch {
      this.setData({ ratingSubmitting: false, ratingPassword: '' })
      wx.showToast({ title: '提交未完成，请稍后重试', icon: 'none' })
    }
  },

  async openComparison() {
    if (!this.data.premiumAccess) return
    this.setData({ comparisonOpen: true, comparisonLoading: true, comparisonQuery: '', comparisonCandidates: [], comparisonVisible: [] })
    try {
      const result = await api.get('/api/mini/data/cross/regions?all=1')
      const candidates = (result.rows || []).flatMap((region) => (region.alliances || [])
        .filter((alliance) => Number(region.id) !== this._regionId || String(alliance.unionId) !== this._unionId)
        .map((alliance) => ({
          regionId: Number(region.id),
          regionName: region.label || region.name || `跨服 ${region.id}`,
          unionId: String(alliance.unionId),
          name: alliance.name,
          powerText: formatPower(alliance.totalPower),
          searchText: `${alliance.name || ''} ${region.label || ''} ${alliance.unionId || ''}`.toLowerCase(),
        })))
      this.setData({ comparisonLoading: false, comparisonCandidates: candidates, comparisonVisible: candidates.slice(0, 80) })
    } catch {
      this.setData({ comparisonLoading: false, comparisonVisible: [] })
    }
  },

  closeComparison() {
    this.setData({ comparisonOpen: false })
  },

  onComparisonInput(event) {
    const comparisonQuery = String(event.detail.value || '')
    const keyword = comparisonQuery.trim().toLowerCase()
    const comparisonVisible = (this.data.comparisonCandidates || [])
      .filter((row) => !keyword || row.searchText.includes(keyword))
      .slice(0, 80)
    this.setData({ comparisonQuery, comparisonVisible })
  },

  async selectComparison(event) {
    const candidate = event.currentTarget.dataset.candidate || {}
    if (!Number.isInteger(Number(candidate.regionId)) || !validRouteId(candidate.unionId)) return
    this.setData({ comparisonOpen: false, comparisonLoading: true })
    try {
      const result = await api.get(`/api/mini/data/cross/${candidate.regionId}/union/${candidate.unionId}`)
      const comparison = normalizeGuildPayload(result)
      this.setData({ comparison, comparisonLoading: false }, () => this.drawCharts())
    } catch {
      this.setData({ comparisonLoading: false })
      wx.showToast({ title: '对比妖盟暂不可用', icon: 'none' })
    }
  },

  drawCharts() {
    canvasDrawLine('#guildHistoryCanvas', this.data.history, 'total_power', '#557eff', 'rgba(85,126,255,.14)')
    canvasDrawDistribution('#memberDistributionCanvas', this.data.members, this.data.comparison?.members || [])
  },

  noop() {},

  goBack() {
    wx.navigateBack({ delta: 1 })
  },

  goProfile() {
    wx.switchTab({ url: '/pages/profile/index' })
  },
})
