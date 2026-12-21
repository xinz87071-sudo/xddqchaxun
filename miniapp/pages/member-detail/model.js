const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatAttrPercent, formatRawAttributeValue, formatNumber, formatPower } = require('../../services/format')
const theme = require('../../services/theme')
const { buildAttributeSections } = require('../../services/extraAttributes')

const MEMBER_HISTORY_RANGES = [7, 15, 30, 45, 60, 90, 180, 365]
const REALMS = [
  [1, 15, '炼气'], [16, 35, '筑基'], [36, 55, '金丹'], [56, 95, '元婴'], [96, 155, '化神'],
  [156, 235, '炼虚'], [236, 335, '合体'], [336, 455, '大乘'], [456, 595, '真仙'], [596, 755, '天仙'],
  [756, 935, '玄仙'], [936, 1200, '金仙'], [1201, 1500, '仙君'], [1501, 1800, '仙王'],
  [1801, 2099, '仙帝'], [2100, 2550, '仙尊'], [2551, 3000, '半神'], [3001, 3500, '神君'], [3501, Infinity, '神尊'],
]
const MEMBER_ATTRIBUTES = [
  { key: 'damage_buff', label: '增伤', tone: 'gold', format: 'percent' },
  { key: 'damage_reduction', label: '减伤', tone: 'jade', format: 'percent' },
  { key: 'strong_spirit', label: '强灵', tone: 'violet', format: 'percent' },
  { key: 'weak_spirit', label: '弱灵', tone: 'blue', format: 'percent' },
  { key: 'strong_heal', label: '强疗', tone: 'amber', format: 'percent' },
  { key: 'weak_heal', label: '弱疗', tone: 'teal', format: 'percent' },
  {
    key: 'parry',
    label: '格挡',
    tone: 'gold',
    format: 'raw',
    description: '高于对方抗格挡时，有概率触发格挡，按比例无视对方最终增伤。',
  },
  {
    key: 'reduce_parry',
    label: '抗格挡',
    tone: 'jade',
    format: 'raw',
    description: '用于与对方格挡比较，影响对方格挡效果的触发。',
  },
  {
    key: 'breaking_armor',
    label: '破甲',
    tone: 'violet',
    format: 'raw',
    description: '高于对方抗破甲时，有概率触发破甲，按比例无视对方最终减伤。',
  },
  {
    key: 'reduce_breaking_armor',
    label: '抗破甲',
    tone: 'blue',
    format: 'raw',
    description: '用于与对方破甲比较，影响对方破甲效果的触发。',
  },
]

function rawMemberAttribute(value) {
  if (value == null || !['string', 'number', 'bigint'].includes(typeof value)) return '—'
  const text = String(value).trim()
  if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) return '—'
  return formatRawAttributeValue(text)
}

function numeric(value) {
  const parsed = Number(String(value == null ? '' : value).replace(/,/g, ''))
  return Number.isFinite(parsed) ? parsed : 0
}

function historyAttributeValue(value) {
  const text = String(value == null ? '' : value).trim().replace(/,/g, '')
  if (!text) return null
  const parsed = Number(text)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

function dateLabel(value) {
  const raw = String(value || '').trim().replace('T', ' ')
  const matched = raw.match(/^(\d{4}-\d{2}-\d{2})(?:\s+(\d{2}:\d{2}))?/)
  if (matched) return matched[1].slice(5)
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value || '')
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getMonth() + 1}-${pad(date.getDate())}`
}

function fullDateLabel(value) {
  const raw = String(value || '').trim().replace('T', ' ')
  const matched = raw.match(/^(\d{4}-\d{2}-\d{2})/)
  if (matched) return matched[1]
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return raw
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function realmForLevel(value) {
  const level = Math.trunc(Number(value))
  const realm = REALMS.find(([min, max]) => level >= min && level <= max)
  return realm ? realm[2] : '境界未知'
}

function normalizedRate(value) {
  let rate
  if (typeof value === 'number') rate = value
  else if (typeof value === 'string' && /^\d+$/.test(value.trim())) rate = Number(value.trim())
  else return null
  return Number.isInteger(rate) && rate >= 0 && rate <= 4 ? rate : null
}

function rateLabel(value) {
  const rate = normalizedRate(value)
  if (rate === null) return '—'
  if (rate === 4) return '至尊'
  if (rate === 3) return '巅峰'
  if (rate === 2) return '精锐'
  if (rate === 1) return '逍遥'
  return '云游'
}

function validRouteId(value) {
  return /^[A-Za-z0-9._~-]{1,128}$/.test(String(value || ''))
}

function normalizeMember(member) {
  const rate = normalizedRate(member.rate)
  const hasWorldLevel = member.universe_level != null
  const hasSpinalLevel = member.divine_spinal_level != null
  const attributes = MEMBER_ATTRIBUTES.map((attribute) => ({
    ...attribute,
    value: attribute.format === 'raw'
      ? rawMemberAttribute(member[attribute.key])
      : formatAttrPercent(member[attribute.key]),
  }))
  const extra = member.extra_attributes || member.extraAttributes
  const panel = extra
    ? buildAttributeSections(extra, attributes)
    : { attributes, attributeSections: [], attributeCount: attributes.filter(attr => attr.value !== '—').length }
  for (const section of panel.attributeSections) {
    for (const group of section.groups) {
      for (const attr of group.attributes) {
        if (!['attack', 'hp', 'defense', 'speed'].includes(attr.key)) continue
        const compact = formatPower(attr.value)
        if (compact !== attr.value) attr.compactValue = compact
      }
    }
  }
  return {
    ...member,
    rate,
    powerText: formatPower(member.latest_power),
    levelText: formatNumber(member.role_level),
    realmText: realmForLevel(member.role_level),
    rateText: rateLabel(rate),
    hasRate: rate !== null,
    hasWorldLevel,
    worldLevelText: hasWorldLevel ? formatNumber(member.universe_level) : '',
    hasSpinalLevel,
    spinalLevelText: hasSpinalLevel ? formatNumber(member.divine_spinal_level) : '',
    ...panel,
  }
}

function normalizeHistory(rows) {
  const latestByDate = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    const day = dateLabel(row.recorded_at)
    const previous = latestByDate.get(day)
    if (!previous || String(previous.recorded_at || '').localeCompare(String(row.recorded_at || '')) < 0) {
      latestByDate.set(day, row)
    }
  }
  return [...latestByDate.values()]
    .sort((left, right) => String(left.recorded_at || '').localeCompare(String(right.recorded_at || '')))
    .map((row) => ({
    ...row,
    label: dateLabel(row.recorded_at),
    recordedAtText: fullDateLabel(row.recorded_at),
    powerText: formatPower(row.power),
    levelText: formatNumber(row.role_level),
    chartPower: numeric(row.power) / 1_000_000_000_000,
    damageBuff: historyAttributeValue(row.damage_buff),
    damageReduction: historyAttributeValue(row.damage_reduction),
  }))
}

function buildBonusHistory(points) {
  return (points || []).filter((point) => point.damageBuff != null || point.damageReduction != null)
}

const EMPTY_BONUS_SELECTION = { startIndex: null, endIndex: null }

function nextBonusSelection(selection, index) {
  if (!Number.isInteger(index) || index < 0) return selection
  if (selection?.startIndex == null || selection?.endIndex != null) return { startIndex: index, endIndex: null }
  if (index <= selection.startIndex) return selection
  return { startIndex: selection.startIndex, endIndex: index }
}

function signedNumberText(value, fractionDigits = 2) {
  if (value == null || !Number.isFinite(value)) return '—'
  const sign = value > 0 ? '+' : value < 0 ? '-' : ''
  const absolute = Math.abs(value).toFixed(fractionDigits)
  const parts = absolute.split('.')
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}${parts.join('.')}`
}

function signedDirectPercentText(value) {
  if (value == null || !Number.isFinite(value)) return '—'
  const sign = value > 0 ? '+' : value < 0 ? '-' : ''
  const absolute = Math.abs(value).toFixed(1).replace(/\.0$/, '')
  const parts = absolute.split('.')
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}${parts.join('.')}%`
}

function buildBonusMetricComparison(startValue, endValue) {
  const start = startValue == null || !Number.isFinite(Number(startValue)) ? null : Number(startValue)
  const end = endValue == null || !Number.isFinite(Number(endValue)) ? null : Number(endValue)
  if (start == null || end == null) {
    return {
      startValue: start,
      endValue: end,
      delta: null,
      relativePercent: null,
      relativeText: '暂无完整数据',
      deltaText: '暂无完整数据',
    }
  }
  const delta = end - start
  const relativePercent = start === 0 ? null : delta / start * 100
  return {
    startValue: start,
    endValue: end,
    delta,
    relativePercent,
    relativeText: relativePercent == null ? '无法计算' : `${signedNumberText(relativePercent)}%`,
    deltaText: signedDirectPercentText(delta / 10),
  }
}

function buildBonusComparison(points, startIndex, endIndex) {
  const start = points?.[startIndex]
  const end = points?.[endIndex]
  if (!start || !end) return null
  const damageBuff = buildBonusMetricComparison(start.damageBuff, end.damageBuff)
  const damageReduction = buildBonusMetricComparison(start.damageReduction, end.damageReduction)
  return {
    startIndex,
    endIndex,
    damageBuff,
    damageReduction,
  }
}

function nicePowerStep(value) {
  if (!Number.isFinite(value) || value <= 0) return 0.01
  const exponent = 10 ** Math.floor(Math.log10(value))
  const fraction = value / exponent
  const niceFraction = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10
  return niceFraction * exponent
}

function buildPowerAxisDomain(points) {
  const values = points.map((point) => numeric(point.chartPower)).filter(Number.isFinite)
  if (!values.length) return [0, 1]
  const min = Math.min(...values)
  const max = Math.max(...values)
  const minimumStep = max >= 100 ? 1 : max >= 10 ? 0.2 : max >= 1 ? 0.05 : 0.01
  const step = nicePowerStep(Math.max((max - min) / 3, minimumStep))
  const lower = Math.max(0, Math.floor(min / step) * step - step)
  const upper = Math.ceil(max / step) * step + step
  const precision = Math.max(0, Math.ceil(-Math.log10(step)) + 1)
  return [Number(lower.toFixed(precision)), Number(upper.toFixed(precision))]
}

function buildLevelAxisDomain(points) {
  const values = points.map((point) => numeric(point.role_level)).filter(Number.isFinite)
  if (!values.length) return [0, 1]
  const min = Math.min(...values)
  const max = Math.max(...values)
  const spread = Math.max(4, max - min)
  const padding = Math.max(2, Math.ceil(spread * 0.12))
  return [Math.max(0, min - padding), max + padding]
}

function buildBonusAxisDomain(points) {
  const values = (points || [])
    .flatMap((point) => [point.damageBuff, point.damageReduction])
    .filter((value) => value != null)
    .map((value) => Number(value) / 10)
    .filter(Number.isFinite)
  if (!values.length) return [0, 1]
  const minimum = Math.min(...values)
  const maximum = Math.max(...values)
  const spread = Math.max(2, maximum - minimum)
  const padding = Math.max(0.5, spread * 0.12)
  return [Math.max(0, minimum - padding), maximum + padding]
}

function chartValueLabel(value, maximumFractionDigits) {
  return Number(value).toLocaleString('zh-CN', { maximumFractionDigits, minimumFractionDigits: 0 })
}

function drawRoundedBar(context, x, y, width, height) {
  const radius = Math.min(5, width / 2, height)
  if (radius <= 0 || typeof context.roundRect !== 'function') {
    context.fillRect(x, y, width, height)
    return
  }
  context.beginPath()
  context.roundRect(x, y, width, height, radius)
  context.fill()
}

function drawMemberHistory(page, points, activeIndex = -1) {
  if (!Array.isArray(points) || typeof wx === 'undefined' || !wx.createSelectorQuery) return
  const query = page.createSelectorQuery ? page.createSelectorQuery() : wx.createSelectorQuery()
  query.select('#memberHistoryCanvas').fields({ node: true, size: true }).exec((result) => {
    if (page._disposed || page.data.historyLoading || page.data.historyMode !== 'power') return
    const target = result && result[0]
    const canvas = target?.node
    if (!canvas || !target.width || !target.height) return
    const dpr = wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : 1
    canvas.width = target.width * dpr
    canvas.height = target.height * dpr
    const context = canvas.getContext('2d')
    context.scale(dpr, dpr)
    context.clearRect(0, 0, target.width, target.height)
    if (!points.length) {
      page._memberHistoryChartGeometry = null
      return
    }
    const left = 38
    const right = 52
    const top = 18
    const bottom = 36
    const width = Math.max(1, target.width - left - right)
    const height = Math.max(1, target.height - top - bottom)
    const [powerLow, powerHigh] = buildPowerAxisDomain(points)
    const [levelLow, levelHigh] = buildLevelAxisDomain(points)
    const powerSpan = Math.max(Number.EPSILON, powerHigh - powerLow)
    const levelSpan = Math.max(Number.EPSILON, levelHigh - levelLow)
    const pointAt = (index, value, low, span) => ({
      x: left + width * index / Math.max(1, points.length - 1),
      y: top + height - (value - low) / span * height,
    })
    const powerAt = (index) => pointAt(index, numeric(points[index].chartPower), powerLow, powerSpan)
    const levelAt = (index) => pointAt(index, numeric(points[index].role_level), levelLow, levelSpan)
    page._memberHistoryChartGeometry = { left, width, count: points.length }
    context.font = '11px sans-serif'
    context.setLineDash([4, 5])
    for (let index = 0; index < 4; index += 1) {
      const y = top + height / 3 * index
      const ratio = index / 3
      const powerValue = powerHigh - powerSpan * ratio
      const levelValue = levelHigh - levelSpan * ratio
      context.beginPath()
      context.moveTo(left, y)
      context.lineTo(left + width, y)
      context.strokeStyle = '#d9e3e3'
      context.lineWidth = 1
      context.stroke()
      context.fillStyle = '#58727a'
      context.textAlign = 'right'
      context.textBaseline = 'middle'
      context.fillText(chartValueLabel(powerValue, 2), left - 9, y)
      context.fillStyle = '#bc8422'
      context.textAlign = 'left'
      context.fillText(chartValueLabel(levelValue, 0), left + width + 9, y)
    }
    context.setLineDash([])

    const spacing = width / Math.max(1, points.length)
    const barWidth = Math.max(6, Math.min(22, spacing * 0.68))
    context.fillStyle = '#76a99d'
    points.forEach((point, index) => {
      const current = powerAt(index)
      drawRoundedBar(context, current.x - barWidth / 2, current.y, barWidth, top + height - current.y)
    })

    context.beginPath()
    points.forEach((point, index) => {
      const current = levelAt(index)
      if (index === 0) context.moveTo(current.x, current.y)
      else context.lineTo(current.x, current.y)
    })
    context.strokeStyle = '#bf8625'
    context.lineWidth = 2.25
    context.stroke()

    points.forEach((point, index) => {
      const current = levelAt(index)
      context.beginPath()
      context.arc(current.x, current.y, index === activeIndex ? 5.5 : 3.5, 0, Math.PI * 2)
      context.fillStyle = index === activeIndex ? '#fff' : '#d6a13a'
      context.fill()
      context.lineWidth = index === activeIndex ? 2.5 : 1.2
      context.strokeStyle = '#b77e20'
      context.stroke()
    })

    const labelStep = Math.max(1, Math.ceil(points.length / 6))
    context.fillStyle = '#5b737a'
    context.textAlign = 'center'
    context.textBaseline = 'top'
    points.forEach((point, index) => {
      if (index % labelStep !== 0) return
      context.fillText(point.label, powerAt(index).x, top + height + 9)
    })

    if (!Number.isInteger(activeIndex) || activeIndex < 0 || activeIndex >= points.length) return
    const selected = points[activeIndex]
    const selectedPoint = levelAt(activeIndex)
    const tooltipWidth = 154
    const tooltipHeight = 94
    const tooltipX = Math.max(left + 4, Math.min(selectedPoint.x - tooltipWidth / 2, left + width - tooltipWidth - 4))
    const tooltipY = top + 16
    context.save()
    context.shadowColor = 'rgba(28, 55, 62, .18)'
    context.shadowBlur = 12
    context.shadowOffsetY = 5
    context.fillStyle = 'rgba(255, 255, 255, .97)'
    if (typeof context.roundRect === 'function') {
      context.beginPath()
      context.roundRect(tooltipX, tooltipY, tooltipWidth, tooltipHeight, 8)
      context.fill()
    } else {
      context.fillRect(tooltipX, tooltipY, tooltipWidth, tooltipHeight)
    }
    context.restore()
    context.save()
    context.beginPath()
    if (typeof context.roundRect === 'function') context.roundRect(tooltipX, tooltipY, tooltipWidth, tooltipHeight, 8)
    else context.rect(tooltipX, tooltipY, tooltipWidth, tooltipHeight)
    context.strokeStyle = '#cad9dd'
    context.lineWidth = 1
    context.stroke()
    context.textAlign = 'left'
    context.textBaseline = 'middle'
    context.font = '16px sans-serif'
    context.fillStyle = '#243f47'
    context.fillText(selected.recordedAtText, tooltipX + 12, tooltipY + 23)
    context.font = '15px sans-serif'
    context.fillStyle = '#bb8120'
    context.fillText(`等级：LV ${selected.levelText}`, tooltipX + 12, tooltipY + 50)
    context.fillStyle = '#57988a'
    context.fillText(`战力：${selected.powerText}`, tooltipX + 12, tooltipY + 76)
    context.restore()
  })
}

function drawMemberBonusHistory(page, points, activeIndex = -1, selectedIndices = []) {
  if (!Array.isArray(points) || typeof wx === 'undefined' || !wx.createSelectorQuery) return
  const query = page.createSelectorQuery ? page.createSelectorQuery() : wx.createSelectorQuery()
  query.select('#memberBonusHistoryCanvas').fields({ node: true, size: true }).exec((result) => {
    if (page._disposed || page.data.historyLoading || page.data.historyMode !== 'bonus') return
    const target = result && result[0]
    const canvas = target?.node
    if (!canvas || !target.width || !target.height || points.length < 2) {
      page._memberBonusHistoryChartGeometry = null
      return
    }
    const dpr = wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : 1
    canvas.width = target.width * dpr
    canvas.height = target.height * dpr
    const context = canvas.getContext('2d')
    context.scale(dpr, dpr)
    context.clearRect(0, 0, target.width, target.height)
    const left = 45
    const right = 18
    const top = 18
    const bottom = 36
    const width = Math.max(1, target.width - left - right)
    const height = Math.max(1, target.height - top - bottom)
    const [low, high] = buildBonusAxisDomain(points)
    const span = Math.max(Number.EPSILON, high - low)
    const pointAt = (index, value) => ({
      x: left + width * index / Math.max(1, points.length - 1),
      y: top + height - (value / 10 - low) / span * height,
    })
    page._memberBonusHistoryChartGeometry = { left, width, count: points.length }
    const selectedSet = new Set((selectedIndices || []).filter((index) => Number.isInteger(index)))
    context.font = '11px sans-serif'
    context.setLineDash([4, 5])
    for (let index = 0; index < 4; index += 1) {
      const y = top + height / 3 * index
      const value = high - span * index / 3
      context.beginPath()
      context.moveTo(left, y)
      context.lineTo(left + width, y)
      context.strokeStyle = '#d9e3e3'
      context.lineWidth = 1
      context.stroke()
      context.fillStyle = '#58727a'
      context.textAlign = 'right'
      context.textBaseline = 'middle'
      context.fillText(formatAttrPercent(Math.round(value * 10)), left - 9, y)
    }
    context.setLineDash([])
    selectedIndices.forEach((index, markerIndex) => {
      if (!Number.isInteger(index) || index < 0 || index >= points.length) return
      const x = left + width * index / Math.max(1, points.length - 1)
      context.save()
      context.setLineDash([3, 4])
      context.strokeStyle = markerIndex === 0 ? '#bf8625' : '#3d8d7d'
      context.lineWidth = 1.25
      context.beginPath()
      context.moveTo(x, top)
      context.lineTo(x, top + height)
      context.stroke()
      context.setLineDash([])
      context.restore()
    })
    const drawSeries = (field, lineColor, pointColor) => {
      let hasPrevious = false
      context.beginPath()
      points.forEach((point, index) => {
        const value = point[field]
        if (value == null) {
          hasPrevious = false
          return
        }
        const current = pointAt(index, value)
        if (hasPrevious) context.lineTo(current.x, current.y)
        else context.moveTo(current.x, current.y)
        hasPrevious = true
      })
      context.strokeStyle = lineColor
      context.lineWidth = 2.25
      context.stroke()
      points.forEach((point, index) => {
        const value = point[field]
        if (value == null) return
        const current = pointAt(index, value)
        context.beginPath()
        const selected = selectedSet.has(index)
        context.arc(current.x, current.y, selected || index === activeIndex ? 5.5 : 3.5, 0, Math.PI * 2)
        context.fillStyle = selected || index === activeIndex ? '#fff' : pointColor
        context.fill()
        context.lineWidth = selected || index === activeIndex ? 2.5 : 1.2
        context.strokeStyle = lineColor
        context.stroke()
      })
    }
    drawSeries('damageBuff', '#bf8625', '#d6a13a')
    drawSeries('damageReduction', '#3d8d7d', '#69ab9e')
    const labelStep = Math.max(1, Math.ceil(points.length / 6))
    context.fillStyle = '#5b737a'
    context.textAlign = 'center'
    context.textBaseline = 'top'
    points.forEach((point, index) => {
      if (index % labelStep !== 0) return
      context.fillText(point.label, left + width * index / Math.max(1, points.length - 1), top + height + 9)
    })
  })
}

module.exports = {
  data: {
    loading: true,
    error: '',
    accessDenied: false,
    member: null,
    attributeSectionIndex: 0,
    expandedAttribute: '',
    historyMode: 'power',
    historyLoading: false,
    history: [],
    bonusHistory: [],
    historyDetail: null,
    bonusSelection: { ...EMPTY_BONUS_SELECTION },
    bonusComparison: null,
    historyDays: 30,
    historyRanges: MEMBER_HISTORY_RANGES,
    theme: 'light',
  },

  onLoad(options) {
    this._pointsVisit = /^[\w-]{16,80}$/.test(options.visit || '') ? options.visit : api.newVisit?.()
    this._regionId = Number(options.regionId)
    this._unionId = String(options.unionId || '')
    this._memberId = String(options.memberId || '')
    if (!this.data.embedded) theme.syncPage(this)
    if (!Number.isInteger(this._regionId) || this._regionId < 1 || !validRouteId(this._unionId) || !validRouteId(this._memberId)) {
      this.setData({ loading: false, error: '未找到可查看的成员' })
      return
    }
    // Only a mounted, authorized guild view supplies the already loaded row.
    if (this.data.embedded && options.member && String(options.member.id) === this._memberId) {
      this.showMember(options.member)
      return
    }
    this.load()
  },

  onUnload() {
    this._disposed = true
  },

  showMember(member) {
    this.setData({ loading: false, member: normalizeMember(member), attributeSectionIndex: 0 }, () => this.loadHistory(this.data.historyDays))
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
      if (this._disposed) return
      const guild = await api.get(`/api/mini/data/cross/${regionId}/union/${unionId}`, { visit: this._pointsVisit })
      if (this._disposed) return
      if (guild?.access?.premium !== true && guild?.access?.pointsRead !== true) {
        this.setData({ loading: false, accessDenied: true })
        return
      }
      const rawMember = (guild.members || []).find((row) => String(row.id) === memberId)
      if (!rawMember) {
        this.setData({ loading: false, error: '该成员当前不在妖盟成员列表中' })
        return
      }
      this.showMember(rawMember)
    } catch (error) {
      if (this._disposed) return
      const status = error?.response?.status
      const pointsError = api.pointsError?.(error)
      const denied = !pointsError && (status === 401 || status === 403)
      this.setData({ loading: false, accessDenied: denied, error: pointsError || (denied ? '' : '暂无可展示内容') })
    }
  },

  async loadHistory(days) {
    const regionId = this._regionId
    const unionId = this._unionId
    const memberId = this._memberId
    if (!this.data.member || this._disposed) return
    const request = this._historyRequest = (this._historyRequest || 0) + 1
    this._memberHistoryChartGeometry = this._memberBonusHistoryChartGeometry = null
    this.setData({ historyDays: days, historyLoading: true, historyDetail: null,
      bonusSelection: { ...EMPTY_BONUS_SELECTION }, bonusComparison: null })
    let history = []
    try {
      const result = await api.get(`/api/mini/data/cross/${regionId}/${unionId}/member/${memberId}/history?days=${days}`, { visit: this._pointsVisit })
      history = normalizeHistory(result.rows || [])
    } catch { /* Render the empty state for this period. */ }
    if (this._disposed || request !== this._historyRequest) return
    this.setData({ historyLoading: false, history, bonusHistory: buildBonusHistory(history) }, () => this.drawActiveHistory())
  },

  drawActiveHistory() {
    if (this._disposed || this.data.historyLoading) return
    if (this.data.historyMode === 'bonus') {
      const { startIndex, endIndex } = this.data.bonusSelection || EMPTY_BONUS_SELECTION
      drawMemberBonusHistory(this, this.data.bonusHistory, -1, [startIndex, endIndex].filter(Number.isInteger))
    } else {
      drawMemberHistory(this, this.data.history)
    }
  },

  switchHistoryMode(event) {
    const mode = event.currentTarget.dataset.mode
    if (!['power', 'bonus'].includes(mode) || this.data.historyMode === mode) return
    this.setData({ historyMode: mode, historyDetail: null }, () => this.drawActiveHistory())
  },

  toggleAttributeValue(event) {
    const key = event.currentTarget.dataset.key
    if (!key) return
    this.setData({ expandedAttribute: this.data.expandedAttribute === key ? '' : key })
  },

  selectBonusHistoryPoint(index) {
    const points = this.data.bonusHistory || []
    if (!Number.isInteger(index) || index < 0 || index >= points.length) return this.data.bonusSelection
    const selection = nextBonusSelection(this.data.bonusSelection || EMPTY_BONUS_SELECTION, index)
    const comparison = selection.endIndex == null ? null : buildBonusComparison(points, selection.startIndex, selection.endIndex)
    this.setData({ bonusSelection: selection, bonusComparison: comparison })
    return selection
  },

  clearBonusSelection() {
    this.setData({ bonusSelection: { ...EMPTY_BONUS_SELECTION }, bonusComparison: null }, () => {
      const selectedRecordedAt = String(this.data.historyDetail?.recordedAt || '')
      const activeIndex = (this.data.bonusHistory || []).findIndex((row) => String(row.recorded_at || '') === selectedRecordedAt)
      drawMemberBonusHistory(this, this.data.bonusHistory || [], activeIndex)
    })
  },

  onHistoryChartTouch(event) {
    const touch = event.touches?.[0] || event.changedTouches?.[0]
    const x = Number(touch?.x)
    const isBonusChart = event.currentTarget?.dataset?.chart === 'member-bonus-history'
    const geometry = isBonusChart ? this._memberBonusHistoryChartGeometry : this._memberHistoryChartGeometry
    const history = isBonusChart ? (this.data.bonusHistory || []) : (this.data.history || [])
    if (!Number.isFinite(x) || !geometry || !history.length) return
    const ratio = Math.max(0, Math.min(1, (x - geometry.left) / Math.max(1, geometry.width)))
    const index = Math.max(0, Math.min(history.length - 1, Math.round(ratio * Math.max(1, history.length - 1))))
    const commitsBonusSelection = !isBonusChart || !event.type || event.type === 'touchend'
    const selectedBonusSelection = isBonusChart && commitsBonusSelection
      ? this.selectBonusHistoryPoint(index)
      : this.data.bonusSelection
    if (!isBonusChart && this.data.historyDetail?.index === index) return
    const point = history[index]
    this.setData({
      historyDetail: {
        index,
        recordedAt: String(point.recorded_at || ''),
        recordedAtText: point.recordedAtText || fullDateLabel(point.recorded_at),
        levelText: point.levelText || formatNumber(point.role_level),
        powerText: point.powerText || formatPower(point.power),
        damageBuffText: (() => {
          const value = point.damageBuff ?? historyAttributeValue(point.damage_buff)
          return value == null ? '—' : formatAttrPercent(value)
        })(),
        damageReductionText: (() => {
          const value = point.damageReduction ?? historyAttributeValue(point.damage_reduction)
          return value == null ? '—' : formatAttrPercent(value)
        })(),
      },
    }, () => {
      const selectedRecordedAt = String(point.recorded_at || '')
      const mainIndex = (this.data.history || []).findIndex((row) => String(row.recorded_at || '') === selectedRecordedAt)
      const bonusIndex = (this.data.bonusHistory || []).findIndex((row) => String(row.recorded_at || '') === selectedRecordedAt)
      if (!isBonusChart) return drawMemberHistory(this, this.data.history || [], mainIndex)
      const selectedIndices = [selectedBonusSelection?.startIndex, selectedBonusSelection?.endIndex]
        .filter((value) => Number.isInteger(value))
      drawMemberBonusHistory(this, this.data.bonusHistory || [], bonusIndex, selectedIndices)
    })
  },

  selectHistoryRange(event) {
    const days = Number(event.currentTarget.dataset.days)
    if (!MEMBER_HISTORY_RANGES.includes(days) || days === this.data.historyDays) return
    this.loadHistory(days)
  },

  goProfile() {
    wx.switchTab({ url: '/pages/profile/index' })
  },

  compareMember() {
    if (!this.data.member) return
    wx.navigateTo({ url: `/pages/player-compare/index?regionId=${encodeURIComponent(this._regionId)}&unionId=${encodeURIComponent(this._unionId)}&memberId=${encodeURIComponent(this._memberId)}` })
  },

  selectAttributeSection(event) {
    const index = Number(event.currentTarget.dataset.index)
    if (!Number.isInteger(index) || !this.data.member?.attributeSections[index] || index === this.data.attributeSectionIndex) return
    this.setData({ attributeSectionIndex: index, expandedAttribute: '' })
  },

  showAttributeDescription(event) {
    const key = event?.currentTarget?.dataset?.key
    const attribute = this.data.member?.attributes?.find((item) => item.key === key)
    if (!attribute?.description || typeof wx === 'undefined' || typeof wx.showModal !== 'function') return
    wx.showModal({
      title: attribute.label,
      content: `${attribute.value}\n\n${attribute.description}`,
      showCancel: false,
      confirmText: '知道了',
    })
  },
}
