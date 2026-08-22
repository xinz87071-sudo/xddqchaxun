const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatAttrPercent, formatNumber, formatPower } = require('../../services/format')
const theme = require('../../services/theme')
const share = require('../../services/share')

const MEMBER_HISTORY_RANGES = [7, 15, 30, 45, 60, 90, 180, 365]
const REALMS = [
  [1, 15, '炼气'], [16, 35, '筑基'], [36, 55, '金丹'], [56, 95, '元婴'], [96, 155, '化神'],
  [156, 235, '炼虚'], [236, 335, '合体'], [336, 455, '大乘'], [456, 595, '真仙'], [596, 755, '天仙'],
  [756, 935, '玄仙'], [936, 1200, '金仙'], [1201, 1500, '仙君'], [1501, 1800, '仙王'],
  [1801, 2099, '仙帝'], [2100, 2550, '仙尊'], [2551, 3000, '半神'], [3001, 3500, '神君'],
]

function numeric(value) {
  const parsed = Number(String(value == null ? '' : value).replace(/,/g, ''))
  return Number.isFinite(parsed) ? parsed : 0
}

function dateLabel(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value || '')
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getMonth() + 1}-${pad(date.getDate())}`
}

function realmForLevel(value) {
  const level = Math.trunc(Number(value))
  const realm = REALMS.find(([min, max]) => level >= min && level <= max)
  return realm ? realm[2] : '境界未知'
}

function rateLabel(value) {
  const rate = Number(value)
  if (rate >= 4) return '至尊'
  if (rate === 3) return '巅峰'
  if (rate === 2) return '精锐'
  if (rate === 1) return '逍遥'
  return '云游'
}

function validRouteId(value) {
  return /^[A-Za-z0-9._~-]{1,128}$/.test(String(value || ''))
}

function normalizeMember(member) {
  const rate = Number(member.rate || 0)
  return {
    ...member,
    powerText: formatPower(member.latest_power),
    levelText: formatNumber(member.role_level),
    realmText: realmForLevel(member.role_level),
    rateText: rateLabel(rate),
    hasRate: rate > 0,
    attributes: [
      { label: '增伤', value: formatAttrPercent(member.damage_buff), tone: 'gold' },
      { label: '减伤', value: formatAttrPercent(member.damage_reduction), tone: 'jade' },
      { label: '强灵', value: formatAttrPercent(member.strong_spirit), tone: 'violet' },
      { label: '弱灵', value: formatAttrPercent(member.weak_spirit), tone: 'blue' },
      { label: '强疗', value: formatAttrPercent(member.strong_heal), tone: 'amber' },
      { label: '弱疗', value: formatAttrPercent(member.weak_heal), tone: 'teal' },
    ],
  }
}

function normalizeHistory(rows) {
  const values = Array.isArray(rows) ? rows : []
  const maximum = Math.max(1, ...values.map((row) => numeric(row.power)))
  return values.map((row) => ({
    ...row,
    label: dateLabel(row.recorded_at),
    powerText: formatPower(row.power),
    levelText: formatNumber(row.role_level),
    powerRatio: Math.max(4, Math.round(numeric(row.power) / maximum * 100)),
  }))
}

function drawMemberHistory(points) {
  if (!Array.isArray(points) || points.length < 2 || !wx.createSelectorQuery) return
  wx.createSelectorQuery().select('#memberHistoryCanvas').fields({ node: true, size: true }).exec((result) => {
    const target = result && result[0]
    const canvas = target?.node
    if (!canvas || !target.width || !target.height) return
    const dpr = wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : 1
    canvas.width = target.width * dpr
    canvas.height = target.height * dpr
    const context = canvas.getContext('2d')
    context.scale(dpr, dpr)
    const left = 24
    const top = 18
    const width = Math.max(1, target.width - 42)
    const height = Math.max(1, target.height - 38)
    const powers = points.map((point) => numeric(point.power))
    const levels = points.map((point) => numeric(point.role_level))
    const lowPower = Math.min(...powers)
    const powerSpan = Math.max(1, Math.max(...powers) - lowPower)
    const lowLevel = Math.min(...levels)
    const levelSpan = Math.max(1, Math.max(...levels) - lowLevel)
    context.clearRect(0, 0, target.width, target.height)
    context.strokeStyle = '#d3dde0'
    context.setLineDash([4, 4])
    for (let index = 0; index < 4; index += 1) {
      const y = top + height / 3 * index
      context.beginPath()
      context.moveTo(left, y)
      context.lineTo(left + width, y)
      context.stroke()
    }
    context.setLineDash([])
    const pointAt = (index, value, low, span) => ({
      x: left + width * index / Math.max(1, points.length - 1),
      y: top + height - (value - low) / span * height,
    })
    context.beginPath()
    points.forEach((point, index) => {
      const current = pointAt(index, numeric(point.power), lowPower, powerSpan)
      if (index === 0) context.moveTo(current.x, current.y)
      else context.lineTo(current.x, current.y)
    })
    context.strokeStyle = '#547eff'
    context.lineWidth = 4
    context.stroke()
    context.beginPath()
    points.forEach((point, index) => {
      const current = pointAt(index, numeric(point.role_level), lowLevel, levelSpan)
      if (index === 0) context.moveTo(current.x, current.y)
      else context.lineTo(current.x, current.y)
    })
    context.strokeStyle = '#c17a17'
    context.lineWidth = 2
    context.stroke()
  })
}

Page({
  data: {
    loading: true,
    error: '',
    accessDenied: false,
    member: null,
    history: [],
    historyDays: 30,
    historyRanges: MEMBER_HISTORY_RANGES,
    theme: 'light',
  },

  onShareAppMessage() {
    return share.createShareMessage()
  },

  onLoad(options) {
    this._regionId = Number(options.regionId)
    this._unionId = String(options.unionId || '')
    this._memberId = String(options.memberId || '')
    theme.syncPage(this)
    if (!Number.isInteger(this._regionId) || this._regionId < 1 || !validRouteId(this._unionId) || !validRouteId(this._memberId)) {
      this.setData({ loading: false, error: '未找到可查看的成员' })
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
    const memberId = this._memberId
    this.setData({ loading: true, error: '', accessDenied: false })
    try {
      await auth.ensureLogin()
      const guild = await api.get(`/api/mini/data/cross/${regionId}/union/${unionId}`)
      if (guild?.access?.premium !== true) {
        this.setData({ loading: false, accessDenied: true })
        return
      }
      const rawMember = (guild.members || []).find((row) => String(row.id) === memberId)
      if (!rawMember) {
        this.setData({ loading: false, error: '该成员当前不在妖盟成员列表中' })
        return
      }
      this.setData({ loading: false, member: normalizeMember(rawMember) }, () => this.loadHistory(this.data.historyDays))
    } catch (error) {
      const status = error?.response?.status
      this.setData({ loading: false, accessDenied: status === 401 || status === 403, error: status === 401 || status === 403 ? '' : '暂无可展示内容' })
    }
  },

  async loadHistory(days) {
    const regionId = this._regionId
    const unionId = this._unionId
    const memberId = this._memberId
    if (!this.data.member) return
    try {
      const result = await api.get(`/api/mini/data/cross/${regionId}/${unionId}/member/${memberId}/history?days=${days}`)
      this.setData({ historyDays: days, history: normalizeHistory(result.rows || []) }, () => drawMemberHistory(this.data.history))
    } catch {
      this.setData({ historyDays: days, history: [] }, () => drawMemberHistory([]))
    }
  },

  selectHistoryRange(event) {
    const days = Number(event.currentTarget.dataset.days)
    if (!MEMBER_HISTORY_RANGES.includes(days) || days === this.data.historyDays) return
    this.loadHistory(days)
  },

  goBack() {
    wx.navigateBack({ delta: 1 })
  },

  goProfile() {
    wx.switchTab({ url: '/pages/profile/index' })
  },
})
