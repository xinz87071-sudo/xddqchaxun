const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatAttrPercent, formatNumber, formatPower, formatTrillionPower } = require('../../services/format')
const theme = require('../../services/theme')
const share = require('../../services/share')
const mobileExport = require('../../services/mobileExport')

const GUILD_HISTORY_RANGES = [7, 15, 30, 60, 90]
const ALL_COMPARISON_ALLIANCES = 'all'
const NO_COMPARISON_ALLIANCE = 'none'
const COMPARISON_VISIBLE_LIMIT = 120
const MEMBER_SORT_FIELDS = new Set([
  'role_name',
  'rate',
  'role_level',
  'latest_power',
  'damage_buff',
  'damage_reduction',
  'bonus_sum',
  'strong_spirit',
  'weak_spirit',
  'strong_heal',
  'weak_heal',
])

function displayDate(value) {
  if (!value) return '—'
  // SQLite timestamps arrive without an ISO date/time separator.
  const input = typeof value === 'string' ? value.replace(/^(\d{4}-\d{2}-\d{2}) (?=\d{2}:\d{2})/, '$1T') : value
  const date = new Date(input)
  if (Number.isNaN(date.getTime())) return String(value)
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function numeric(value) {
  const parsed = Number(String(value == null ? '' : value).replace(/,/g, ''))
  return Number.isFinite(parsed) ? parsed : 0
}

function comparePowerValues(left, right) {
  const first = String(left == null ? '0' : left).replace(/,/g, '')
  const second = String(right == null ? '0' : right).replace(/,/g, '')
  if (/^-?\d+$/.test(first) && /^-?\d+$/.test(second)) {
    const firstValue = BigInt(first)
    const secondValue = BigInt(second)
    if (firstValue === secondValue) return 0
    return firstValue > secondValue ? 1 : -1
  }
  return numeric(first) - numeric(second)
}

function allianceTagKey(tag) {
  return tag?.name ? `${tag.name}\u001f${String(tag.color || '').toLowerCase()}` : NO_COMPARISON_ALLIANCE
}

function allianceTagStyle(tag) {
  if (!tag?.color) return ''
  const color = String(tag.color)
  return `--tag-color:${color};border-color:${color};background-color:${color}1c;`
}

function comparisonAllianceLabel(rows, selectedAlliance) {
  if (selectedAlliance === ALL_COMPARISON_ALLIANCES) return '全部'
  if (selectedAlliance === NO_COMPARISON_ALLIANCE) return '无联盟'
  return (rows || []).find((row) => row.allianceKey === selectedAlliance)?.allianceTag?.name || '全部'
}

function buildComparisonAllianceOptions(rows, selectedAlliance) {
  const options = new Map()
  for (const row of rows || []) {
    if (!row.allianceTag || row.minSid == null || row.maxSid == null) continue
    const key = allianceTagKey(row.allianceTag)
    const current = options.get(key)
    options.set(key, {
      key,
      name: row.allianceTag.name,
      color: row.allianceTag.color,
      minSid: Math.min(current?.minSid ?? row.minSid, row.minSid),
      maxSid: Math.max(current?.maxSid ?? row.maxSid, row.maxSid),
      count: (current?.count ?? 0) + 1,
    })
  }
  const sorted = [...options.values()].sort((left, right) => left.minSid - right.minSid || left.name.localeCompare(right.name, 'zh-CN'))
  const optionCount = sorted.length + 2
  return {
    comparisonAllianceOptions: sorted.map((option, index) => ({
      ...option,
      tagStyle: allianceTagStyle(option),
      summary: `${option.minSid}-${option.maxSid}山头 · ${option.count}盟`,
      optionClass: `comparison-filter-option${selectedAlliance === option.key ? ' comparison-filter-option--active' : ''}${optionCount % 2 === 1 && index === sorted.length - 1 ? ' comparison-filter-option--wide' : ''}`,
    })),
    comparisonAllianceLabel: comparisonAllianceLabel(rows, selectedAlliance),
    comparisonAllAllianceClass: `comparison-filter-option${selectedAlliance === ALL_COMPARISON_ALLIANCES ? ' comparison-filter-option--active' : ''}`,
    comparisonNoneAllianceClass: `comparison-filter-option${selectedAlliance === NO_COMPARISON_ALLIANCE ? ' comparison-filter-option--active' : ''}`,
  }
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

function normalizeMember(member) {
  const rate = normalizedRate(member.rate)
  const bonusSum = numeric(member.damage_buff) + numeric(member.damage_reduction)
  return {
    ...member,
    rate,
    bonus_sum: bonusSum,
    powerText: formatPower(member.latest_power),
    levelText: formatNumber(member.role_level),
    rateText: rateLabel(rate),
    hasRate: rate !== null,
    rateClass: `member-rate member-rate--${rate === null ? 'missing' : rate}`,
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

function normalizeJoined(member) {
  return {
    ...member,
    powerText: formatPower(member.joined_power),
    levelText: formatNumber(member.role_level),
    joinedAtText: displayDate(member.joined_at),
    statusText: member.current_member == null ? '待确认' : member.current_member ? '在盟' : '已退盟',
  }
}

function normalizeHistory(rows) {
  const daily = new Map()
  for (const row of Array.isArray(rows) ? rows : []) {
    const day = String(row.recorded_at || '').slice(0, 10) || String(row.recorded_at || '')
    const previous = daily.get(day)
    if (!previous || String(row.recorded_at || '') > String(previous.recorded_at || '')) daily.set(day, row)
  }
  const values = [...daily.values()].sort((left, right) => String(left.recorded_at || '').localeCompare(String(right.recorded_at || '')))
  const maxPower = Math.max(1, ...values.map((row) => numeric(row.total_power)))
  return values.map((row, index) => {
    const chartLabel = displayDate(row.recorded_at).slice(0, 10)
    return {
      ...row,
      label: chartLabel.slice(5),
      chartLabel,
      chartPower: numeric(row.total_power) / 1000000000000,
      powerText: formatPower(row.total_power),
      memberCountText: formatNumber(row.member_count),
      powerRatio: Math.max(4, Math.round(numeric(row.total_power) / maxPower * 100)),
      pointIndex: index,
    }
  })
}

function normalizeGuildPayload(payload) {
  const guild = payload?.guild || {}
  const premiumAccess = payload?.access?.premium === true || payload?.access?.pointsRead === true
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
    joined: premiumAccess ? (payload.joined || []).map(normalizeJoined) : [],
    changes: payload?.changes || { days: 30, joined: 0, left: 0 },
    premiumAccess,
    ownGuild,
    exportOptions: mobileExport.guildExportOptions(payload?.access),
    ratingConfigured: payload?.meta?.ratingConfigured === true,
    canConfigureRatingAccount: payload?.access?.canConfigureRatingAccount === true,
    history: normalizeHistory(payload?.history || []),
  }
}

function validRouteId(value) {
  return /^[A-Za-z0-9._~-]{1,128}$/.test(String(value || ''))
}

function nicePowerStep(value) {
  if (!Number.isFinite(value) || value <= 0) return 0.01
  const exponent = 10 ** Math.floor(Math.log10(value))
  const fraction = value / exponent
  const niceFraction = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10
  return niceFraction * exponent
}

function buildPowerAxisDomain(points) {
  const values = (points || []).map((point) => numeric(point.chartPower)).filter(Number.isFinite)
  if (!values.length) return [0, 1]
  const minimum = Math.min(...values)
  const maximum = Math.max(...values)
  const minimumStep = maximum >= 100 ? 1 : maximum >= 10 ? 0.2 : maximum >= 1 ? 0.05 : 0.01
  const step = nicePowerStep(Math.max((maximum - minimum) / 3, minimumStep))
  const lower = Math.max(0, Math.floor(minimum / step) * step - step)
  const upper = Math.ceil(maximum / step) * step + step
  const precision = Math.max(0, Math.ceil(-Math.log10(step)) + 1)
  return [Number(lower.toFixed(precision)), Number(upper.toFixed(precision))]
}

function withCanvas(selector, draw, onTargets) {
  if (typeof wx === 'undefined' || !wx.createSelectorQuery) return
  wx.createSelectorQuery().select(selector).fields({ node: true, size: true, rect: true }).exec((result) => {
    const target = result && result[0]
    const canvas = target?.node
    if (!canvas || !target.width || !target.height) {
      onTargets?.([])
      return
    }
    const dpr = wx.getWindowInfo ? wx.getWindowInfo().pixelRatio : 1
    canvas.width = target.width * dpr
    canvas.height = target.height * dpr
    const context = canvas.getContext('2d')
    context.scale(dpr, dpr)
    context.clearRect(0, 0, target.width, target.height)
    const hitTargets = draw(context, target.width, target.height, {
      left: Number(target.left) || 0,
      top: Number(target.top) || 0,
    })
    onTargets?.(Array.isArray(hitTargets) ? hitTargets : [])
  })
}

function drawChartGrid(context, left, top, width, height, tickCount = 5) {
  context.strokeStyle = '#d3dde0'
  context.lineWidth = 1
  context.setLineDash([4, 4])
  for (let index = 0; index < tickCount; index += 1) {
    const ratio = index / Math.max(1, tickCount - 1)
    const x = left + width * ratio
    const y = top + height * ratio
    context.beginPath()
    context.moveTo(left, y)
    context.lineTo(left + width, y)
    context.stroke()
    context.beginPath()
    context.moveTo(x, top)
    context.lineTo(x, top + height)
    context.stroke()
  }
  context.setLineDash([])
}

function drawGuildPowerXAxis(context, points, left, bottom, width) {
  const tickCount = Math.min(5, points.length)
  context.fillStyle = '#839498'
  context.font = '10px sans-serif'
  context.textAlign = 'center'
  context.textBaseline = 'top'
  for (let index = 0; index < tickCount; index += 1) {
    const pointIndex = Math.round(index * (points.length - 1) / Math.max(1, tickCount - 1))
    const x = left + width * pointIndex / Math.max(1, points.length - 1)
    context.fillText(points[pointIndex].chartLabel || points[pointIndex].label || '', x, bottom + 9)
  }
}

function drawGuildPowerYAxis(context, left, top, height, minValue, maxValue) {
  const tickCount = 5
  context.fillStyle = '#839498'
  context.font = '10px sans-serif'
  context.textAlign = 'right'
  context.textBaseline = 'middle'
  for (let index = 0; index < tickCount; index += 1) {
    const ratio = index / (tickCount - 1)
    const y = top + height * ratio
    const value = maxValue - (maxValue - minValue) * ratio
    const rawValue = String(Math.round(value * 1000000000000))
    context.fillText(formatTrillionPower(rawValue), left - 9, y)
  }
}

function buildHistoryTimeline(primaryPoints, comparisonPoints) {
  const timeline = new Map()
  const add = (points, key) => {
    for (const point of points || []) {
      const label = point.chartLabel || point.label || String(point.recorded_at || '').slice(0, 10)
      if (!label) continue
      const item = timeline.get(label) || { chartLabel: label, primary: null, comparison: null }
      item[key] = point
      timeline.set(label, item)
    }
  }
  add(primaryPoints, 'primary')
  add(comparisonPoints, 'comparison')
  return [...timeline.values()].sort((left, right) => left.chartLabel.localeCompare(right.chartLabel))
}

function drawGuildPowerHistory(points, comparisonPoints, primaryGuildName, comparisonGuildName, onTargets) {
  if (!Array.isArray(points) || points.length < 2) {
    onTargets?.([])
    return
  }
  const hasComparison = Array.isArray(comparisonPoints) && comparisonPoints.length >= 2
  const timeline = buildHistoryTimeline(points, hasComparison ? comparisonPoints : [])
  withCanvas('#guildHistoryCanvas', (context, canvasWidth, canvasHeight, rect) => {
    const visiblePoints = timeline.flatMap((point) => [point.primary, point.comparison].filter(Boolean))
    const [minimum, maximum] = buildPowerAxisDomain(visiblePoints)
    const left = 70
    const top = 18
    const width = Math.max(1, canvasWidth - left - 18)
    const height = Math.max(1, canvasHeight - top - 42)
    const bottom = top + height
    const spread = Math.max(Number.EPSILON, maximum - minimum)
    drawChartGrid(context, left, top, width, height)
    drawGuildPowerYAxis(context, left, top, height, minimum, maximum)
    drawGuildPowerXAxis(context, timeline, left, bottom, width)
    const pointAt = (index, point) => ({
      x: left + width * index / Math.max(1, timeline.length - 1),
      y: top + height - (numeric(point.chartPower) - minimum) / spread * height,
    })
    const drawSeries = (key, color) => {
      let hasPrevious = false
      context.beginPath()
      timeline.forEach((entry, index) => {
        const point = entry[key]
        if (!point) {
          hasPrevious = false
          return
        }
        const coordinate = pointAt(index, point)
        if (hasPrevious) context.lineTo(coordinate.x, coordinate.y)
        else context.moveTo(coordinate.x, coordinate.y)
        hasPrevious = true
      })
      context.strokeStyle = color
      context.lineWidth = 2.4
      context.stroke()
      timeline.forEach((entry, index) => {
        const point = entry[key]
        if (!point) return
        const coordinate = pointAt(index, point)
        context.beginPath()
        context.arc(coordinate.x, coordinate.y, 3.4, 0, Math.PI * 2)
        context.fillStyle = '#fff'
        context.fill()
        context.lineWidth = 1.8
        context.strokeStyle = color
        context.stroke()
      })
    }
    drawSeries('primary', '#6c8cff')
    if (hasComparison) drawSeries('comparison', '#d29a35')
    return timeline.map((entry, index) => {
      const point = entry.primary || entry.comparison
      const coordinate = pointAt(index, point)
      return {
        chart: 'history',
        x: coordinate.x,
        y: coordinate.y,
        width: canvasWidth,
        height: canvasHeight,
        left: rect.left,
        top: rect.top,
        chartLabel: entry.chartLabel,
        primary: entry.primary,
        comparison: entry.comparison,
        primaryGuildName,
        comparisonGuildName: hasComparison ? comparisonGuildName : '',
      }
    })
  }, onTargets)
}

function buildPowerDistributionSeries(members, guildName) {
  return [...(members || [])]
    .filter((member) => numeric(member.latest_power) > 0)
    .sort((left, right) => -comparePowerValues(left.latest_power, right.latest_power))
    .map((member, index) => ({ ...member, member, guildName, x: index + 1, y: numeric(member.latest_power) / 1000000000000 }))
}

function buildBonusDistributionSeries(members, guildName) {
  return (members || [])
    .filter((member) => numeric(member.damage_buff) > 0 && numeric(member.damage_reduction) > 0)
    .map((member, index) => ({ ...member, member, guildName, x: numeric(member.damage_buff), y: numeric(member.damage_reduction), rank: index + 1 }))
}

function buildScatterAxisDomain(values) {
  const numericValues = values.filter(Number.isFinite)
  if (!numericValues.length) return [0, 1]
  const minimum = Math.min(...numericValues)
  const maximum = Math.max(...numericValues)
  const lower = Math.max(0, Math.floor(minimum * 0.92))
  const upper = Math.max(lower + 1, Math.ceil(maximum * 1.04))
  return [lower, upper]
}

function drawScatterAxes(context, left, top, width, height, xDomain, yDomain, formatX, formatY) {
  const tickCount = 5
  context.fillStyle = '#839498'
  context.font = '10px sans-serif'
  context.textBaseline = 'middle'
  for (let index = 0; index < tickCount; index += 1) {
    const ratio = index / (tickCount - 1)
    const xValue = xDomain[0] + (xDomain[1] - xDomain[0]) * ratio
    const yValue = yDomain[1] - (yDomain[1] - yDomain[0]) * ratio
    context.textAlign = 'center'
    context.textBaseline = 'top'
    context.fillText(formatX(xValue), left + width * ratio, top + height + 9)
    context.textAlign = 'right'
    context.textBaseline = 'middle'
    context.fillText(formatY(yValue), left - 9, top + height * ratio)
  }
}

function canvasDrawDistribution(selector, members, compareMembers, primaryGuildName, comparisonGuildName, mode, onTargets) {
  const primary = mode === 'bonus' ? buildBonusDistributionSeries(members, primaryGuildName) : buildPowerDistributionSeries(members, primaryGuildName)
  const comparison = mode === 'bonus' ? buildBonusDistributionSeries(compareMembers, comparisonGuildName) : buildPowerDistributionSeries(compareMembers, comparisonGuildName)
  if (!primary.length && !comparison.length) {
    onTargets?.([])
    return
  }
  withCanvas(selector, (context, canvasWidth, canvasHeight, rect) => {
    const rows = [...primary, ...comparison]
    const left = 68
    const top = 18
    const width = Math.max(1, canvasWidth - left - 18)
    const height = Math.max(1, canvasHeight - top - 42)
    const xDomain = mode === 'bonus'
      ? buildScatterAxisDomain(rows.map((row) => row.x))
      : [1, Math.max(1, ...rows.map((row) => row.x))]
    const yDomain = mode === 'bonus'
      ? buildScatterAxisDomain(rows.map((row) => row.y))
      : buildPowerAxisDomain(rows.map((row) => ({ chartPower: row.y })))
    const xSpread = Math.max(Number.EPSILON, xDomain[1] - xDomain[0])
    const ySpread = Math.max(Number.EPSILON, yDomain[1] - yDomain[0])
    const formatX = mode === 'bonus' ? (value) => formatAttrPercent(value) : (value) => String(Math.round(value))
    const formatY = mode === 'bonus'
      ? (value) => formatAttrPercent(value)
      : (value) => formatTrillionPower(String(Math.round(value * 1000000000000)))
    drawChartGrid(context, left, top, width, height)
    drawScatterAxes(context, left, top, width, height, xDomain, yDomain, formatX, formatY)
    const hitTargets = []
    const drawSeries = (series, fill, stroke) => series.forEach((point) => {
      const x = left + (point.x - xDomain[0]) / xSpread * width
      const y = top + height - (point.y - yDomain[0]) / ySpread * height
      context.beginPath()
      context.arc(x, y, 3, 0, Math.PI * 2)
      context.fillStyle = fill
      context.fill()
      context.strokeStyle = stroke
      context.lineWidth = 1
      context.stroke()
      hitTargets.push({
        chart: mode,
        x,
        y,
        width: canvasWidth,
        height: canvasHeight,
        left: rect.left,
        top: rect.top,
        member: point.member,
        guildName: point.guildName,
        rank: point.rank,
        damageBuff: point.damage_buff,
        damageReduction: point.damage_reduction,
      })
    })
    drawSeries(primary, '#43b992', '#176a56')
    drawSeries(comparison, '#e1a11a', '#8a5a00')
    return hitTargets
  }, onTargets)
}

function drawMemberPowerDistribution(members, compareMembers, primaryGuildName, comparisonGuildName, onTargets) {
  canvasDrawDistribution('#memberPowerDistributionCanvas', members, compareMembers, primaryGuildName, comparisonGuildName, 'power', onTargets)
}

function drawMemberBonusDistribution(members, compareMembers, primaryGuildName, comparisonGuildName, onTargets) {
  canvasDrawDistribution('#memberBonusDistributionCanvas', members, compareMembers, primaryGuildName, comparisonGuildName, 'bonus', onTargets)
}

function chartTooltipStyle(target, width = 250, height = 150) {
  const canvasWidth = Number(target?.width) || 320
  const canvasHeight = Number(target?.height) || 330
  const left = Math.max(8, Math.min(canvasWidth - width - 8, Number(target?.x || 0) + 12))
  const top = Math.max(8, Math.min(canvasHeight - height - 8, Number(target?.y || 0) - height - 12))
  return `left:${left}px;top:${top}px;`
}

function historyChartDetail(target) {
  const row = target?.primary || target?.row || {}
  const comparison = target?.comparison || null
  const primaryGuildName = String(target?.primaryGuildName || '')
  const comparisonGuildName = String(target?.comparisonGuildName || '')
  return {
    chart: 'history',
    title: target?.chartLabel || row.chartLabel || displayDate(row.recorded_at).slice(0, 10),
    primaryLabel: primaryGuildName ? `${primaryGuildName} 总战力` : '总战力',
    primaryValue: row.powerText || formatPower(row.total_power),
    secondaryLabel: primaryGuildName ? `${primaryGuildName} 在盟人数` : '在盟人数',
    secondaryValue: `${row.memberCountText || formatNumber(row.member_count)} 人`,
    comparisonLabel: comparison && comparisonGuildName ? `${comparisonGuildName} 总战力` : '',
    comparisonValue: comparison ? (comparison.powerText || formatPower(comparison.total_power)) : '',
    comparisonMembersLabel: comparison && comparisonGuildName ? `${comparisonGuildName} 在盟人数` : '',
    comparisonMembersValue: comparison ? `${comparison.memberCountText || formatNumber(comparison.member_count)} 人` : '',
    style: chartTooltipStyle(target, 230, 136),
  }
}

function memberChartDetail(target, chart) {
  const member = target?.member || {}
  const selectedChart = chart || target?.chart
  const isBonus = selectedChart === 'bonus'
  return {
    chart: selectedChart,
    name: member.role_name || '未知成员',
    guildName: target?.guildName || '—',
    rank: target?.rank,
    powerText: member.powerText || formatPower(member.latest_power),
    levelText: member.levelText || formatNumber(member.role_level),
    rateText: member.rateText || rateLabel(member.rate),
    damageBuffText: formatAttrPercent(member.damage_buff),
    damageReductionText: formatAttrPercent(member.damage_reduction),
    showRank: !isBonus,
    showDamage: isBonus,
    style: chartTooltipStyle(target, 260, isBonus ? 190 : 166),
  }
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
    memberSortField: 'latest_power',
    memberSortDirection: 'desc',
    departed: [],
    joined: [],
    changes: { days: 30, joined: 0, left: 0 },
    history: [],
    historyDays: 30,
    historyRanges: GUILD_HISTORY_RANGES,
    activeTab: 'active',
    ownGuild: false,
    canConfigureRatingAccount: false,
    supremeLines: null,
    comparison: null,
    comparisonHistory: [],
    comparisonOpen: false,
    comparisonLoading: false,
    comparisonQuery: '',
    comparisonAlliance: ALL_COMPARISON_ALLIANCES,
    comparisonAllianceLabel: '全部',
    comparisonAllianceFilterOpen: false,
    comparisonAllianceOptions: [],
    comparisonAllAllianceClass: 'comparison-filter-option comparison-filter-option--active',
    comparisonNoneAllianceClass: 'comparison-filter-option',
    comparisonCandidates: [],
    comparisonVisible: [],
    comparisonVisibleLimit: COMPARISON_VISIBLE_LIMIT,
    comparisonTotal: 0,
    ratingDialogOpen: false,
    ratingAccount: '',
    ratingPassword: '',
    ratingSubmitting: false,
    chartDetail: null,
    theme: 'light',
  },

  onShareAppMessage() {
    return share.createShareMessage()
  },

  onLoad(options) {
    this._pointsVisit = api.newVisit?.()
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

  onUnload() { this._supremeRequest = (this._supremeRequest || 0) + 1 },

  exportMembers() {
    const options = this.data.exportOptions || []
    if (!options.length || this.data.exporting) return
    const run = async (scope) => {
      if (this.data.exporting) return
      this.setData({ exporting: true })
      try {
        await mobileExport.shareGuildMembers(this._regionId, this._unionId, scope, this.data.exportOptions, this.data.guild?.name)
      } catch (error) {
        if (/cancel/i.test(error?.errMsg || '')) return
        const status = error?.response?.status
        wx.showToast({ title: status === 401 || status === 403 ? '当前账号没有导出权限' : status === 429 ? '请求过于频繁，请稍后再试' : error?.message || '导出失败，请稍后重试', icon: 'none' })
      } finally {
        this.setData({ exporting: false })
      }
    }
    if (options.length === 1) return run(options[0].scope)
    wx.showActionSheet({ itemList: options.map(option => option.label), success: ({ tapIndex }) => {
      if (options[tapIndex]) void run(options[tapIndex].scope)
    } })
  },

  async load() {
    const regionId = this._regionId
    const unionId = this._unionId
    if (!regionId || !unionId) return
    this._supremeRequest = (this._supremeRequest || 0) + 1
    this.setData({ loading: true, error: '', accessDenied: false, comparison: null, exportOptions: [], supremeLines: null })
    try {
      await auth.ensureLogin()
      const result = await api.get(`/api/mini/data/cross/${regionId}/union/${unionId}`, { visit: this._pointsVisit })
      const view = normalizeGuildPayload(result)
      this.setData({
        loading: false,
        ...view,
        memberQuery: '',
        memberSortField: 'latest_power',
        memberSortDirection: 'desc',
      }, () => {
         this.applyMemberFilters()
         this.drawCharts()
         if (view.premiumAccess) {
           this.loadHistory(this.data.historyDays)
           if (result.access?.premium) void this.loadSupremeLines()
         }
       })
    } catch (error) {
      const status = error?.response?.status
      this.setData({
        loading: false,
        guild: null,
        accessDenied: status === 401 || status === 403,
        error: api.pointsError?.(error) || (status === 401 || status === 403 ? '' : '暂无可展示内容'),
      })
    }
  },

  async loadSupremeLines() {
    const request = this._supremeRequest = (this._supremeRequest || 0) + 1
    const regionId = this._regionId, unionId = this._unionId
    if (!this.data.premiumAccess || !Number.isSafeInteger(regionId) || regionId < 1 || !/^[1-9]\d{0,31}$/.test(unionId)) return
    this.setData({ supremeLines: null })
    try {
      const result = await api.get(`/api/mini/data/guild/supreme-lines?regionId=${regionId}&unionId=${encodeURIComponent(unionId)}`)
      if (this._supremeRequest !== request || !this.data.premiumAccess) return
      const estimate = line => line?.status === 'estimated' && typeof line.power === 'string' && /^\d+$/.test(line.power) && /[1-9]/.test(line.power)
      if (!estimate(result?.today) || !estimate(result?.nextMonth)) return
      const month = /^(\d{4})-(0[1-9]|1[0-2])-01$/.exec(result.nextMonth.targetDate)
      this.setData({ supremeLines: {
        todayLabel: result.dailyFallback ? '昨日至尊线' : '今日至尊线',
        todayPower: formatPower(result.today.power),
        nextLabel: month ? `${Number(month[2])}月1日预测` : '下月1日预测',
        nextPower: formatPower(result.nextMonth.power),
        fallbackDay: result.dailyFallback ? result.asOfDay || '' : '',
      } })
    } catch { /* Unavailable forecasts do not affect guild details. */ }
  },

  async loadHistory(days) {
    const regionId = this._regionId
    const unionId = this._unionId
    if (!regionId || !unionId || !this.data.premiumAccess) return
    try {
      const result = await api.get(`/api/mini/data/cross/${regionId}/${unionId}/power-history?days=${days}`, { visit: this._pointsVisit })
      const comparisonHistory = await this.loadComparisonHistory(this.data.comparison, days)
      this.setData({ historyDays: days, history: normalizeHistory(result.rows || []), comparisonHistory }, () => this.drawCharts())
    } catch {
      this.setData({ historyDays: days, history: [], comparisonHistory: [] }, () => this.drawCharts())
    }
  },

  async loadComparisonHistory(comparison, days) {
    const regionId = Number(comparison?.historyRegionId)
    const unionId = String(comparison?.historyUnionId || '')
    if (!Number.isInteger(regionId) || regionId < 1 || !validRouteId(unionId)) return []
    try {
      const result = await api.get(`/api/mini/data/cross/${regionId}/${unionId}/power-history?days=${days}`, { visit: this._comparisonVisit })
      return normalizeHistory(result.rows || [])
    } catch {
      return []
    }
  },

  selectHistoryRange(event) {
    const days = Number(event.currentTarget.dataset.days)
    if (!GUILD_HISTORY_RANGES.includes(days) || days === this.data.historyDays) return
    this.loadHistory(days)
  },

  selectMemberTab(event) {
    const requested = event.currentTarget.dataset.tab
    const tab = ['departed', 'joined'].includes(requested) ? requested : 'active'
    this.setData({ activeTab: tab })
  },

  applyMemberFilters() {
    const query = String(this.data.memberQuery || '').trim().toLowerCase()
    const sortField = MEMBER_SORT_FIELDS.has(this.data.memberSortField)
      ? this.data.memberSortField
      : 'latest_power'
    const sortDirection = this.data.memberSortDirection === 'asc' ? 'asc' : 'desc'
    const multiplier = sortDirection === 'asc' ? 1 : -1
    const visibleMembers = [...(this.data.members || [])]
      .filter((member) => !query || String(member.role_name || '').toLowerCase().includes(query))
      .sort((left, right) => {
        if (sortField === 'role_name') {
          return String(left.role_name || '').localeCompare(String(right.role_name || ''), 'zh') * multiplier
        }
        if (sortField === 'rate') {
          const leftRate = normalizedRate(left.rate)
          const rightRate = normalizedRate(right.rate)
          if (leftRate === null || rightRate === null) {
            if (leftRate === rightRate) return 0
            return leftRate === null ? 1 : -1
          }
          return (leftRate - rightRate) * multiplier
        }
        return (numeric(left[sortField]) - numeric(right[sortField])) * multiplier
      })
    this.setData({ visibleMembers })
  },

  onMemberQuery(event) {
    this.setData({ memberQuery: String(event.detail.value || '') }, () => this.applyMemberFilters())
  },

  toggleMemberSort(event) {
    const sortField = String(event.currentTarget.dataset.sortKey || '')
    if (!MEMBER_SORT_FIELDS.has(sortField)) return
    const memberSortDirection = this.data.memberSortField === sortField
      ? (this.data.memberSortDirection === 'asc' ? 'desc' : 'asc')
      : (sortField === 'role_name' ? 'asc' : 'desc')
    this.setData({ memberSortField: sortField, memberSortDirection }, () => this.applyMemberFilters())
  },

  openMember(event) {
    if (!this.data.premiumAccess) return
    const member = event.currentTarget.dataset.member || {}
    const regionId = this._regionId
    const unionId = this._unionId
    if (!regionId || !unionId || !validRouteId(member.id)) return
    wx.navigateTo({ url: `/pages/member-detail/index?regionId=${encodeURIComponent(regionId)}&unionId=${encodeURIComponent(unionId)}&memberId=${encodeURIComponent(member.id)}${this._pointsVisit ? `&visit=${this._pointsVisit}` : ''}` })
  },

  openGuildTrends() {
    const regionId = this._regionId
    const unionId = this._unionId
    if (this.data.loading || !this.data.guild || !Number.isSafeInteger(regionId) || regionId < 1 || !validRouteId(unionId)) return
    wx.navigateTo({ url: `/pages/guild-trends/index?fromDetail=1&regionId=${encodeURIComponent(regionId)}&unionId=${encodeURIComponent(unionId)}` })
  },

  openRatingAccount() {
    if (!this.data.canConfigureRatingAccount) return
    this.setData({ ratingDialogOpen: true, ratingAccount: '', ratingPassword: '', chartDetail: null })
  },

  closeRatingAccount() {
    if (this.data.ratingSubmitting) return
    this.setData({ ratingDialogOpen: false, ratingAccount: '', ratingPassword: '', chartDetail: null }, () => this.drawCharts())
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
      this.setData({ ratingDialogOpen: false, ratingAccount: '', ratingPassword: '', ratingSubmitting: false, chartDetail: null }, () => this.drawCharts())
      wx.showToast({ title: result.message || '已加入采集账号池', icon: 'none' })
      this.load()
    } catch {
      this.setData({ ratingSubmitting: false, ratingPassword: '' })
      wx.showToast({ title: '提交未完成，请稍后重试', icon: 'none' })
    }
  },

  async openComparison() {
    if (!this.data.premiumAccess) return
    this.setData({
      comparisonOpen: true,
      comparisonLoading: true,
      comparisonQuery: '',
      comparisonAlliance: ALL_COMPARISON_ALLIANCES,
      comparisonAllianceLabel: '全部',
      comparisonAllianceFilterOpen: false,
      comparisonCandidates: [],
      comparisonVisible: [],
      comparisonVisibleLimit: COMPARISON_VISIBLE_LIMIT,
      comparisonTotal: 0,
    })
    try {
      const result = await api.get('/api/mini/data/cross/regions?all=1')
      const candidates = (result.rows || []).flatMap((region) => (region.alliances || [])
        .filter((alliance) => Number(region.id) !== this._regionId || String(alliance.unionId) !== this._unionId)
        .map((alliance) => ({
          regionId: Number(region.id),
          regionName: region.label || region.name || `跨服 ${region.id}`,
          minSid: region.minSid == null ? null : Number(region.minSid),
          maxSid: region.maxSid == null ? null : Number(region.maxSid),
          unionId: String(alliance.unionId),
          name: alliance.name,
          totalPower: String(alliance.totalPower || '0'),
          powerText: formatPower(alliance.totalPower),
          memberCount: Number(alliance.memberCount || 0),
          allianceTag: alliance.allianceTag || null,
          allianceKey: allianceTagKey(alliance.allianceTag),
          tagStyle: allianceTagStyle(alliance.allianceTag),
          searchText: `${alliance.name || ''} ${region.label || ''} ${alliance.unionId || ''}`.toLowerCase(),
        })))
        .sort((left, right) => -comparePowerValues(left.totalPower, right.totalPower) || String(left.name || '').localeCompare(String(right.name || ''), 'zh-CN'))
      this.setData({
        comparisonLoading: false,
        comparisonCandidates: candidates,
        ...buildComparisonAllianceOptions(candidates, ALL_COMPARISON_ALLIANCES),
      }, () => this.applyComparisonFilters())
    } catch {
      this.setData({ comparisonLoading: false, comparisonVisible: [] })
    }
  },

  closeComparison() {
    this.setData({ comparisonOpen: false, comparisonAllianceFilterOpen: false, chartDetail: null }, () => this.drawCharts())
  },

  toggleComparisonAllianceFilter() {
    this.setData({ comparisonAllianceFilterOpen: !this.data.comparisonAllianceFilterOpen })
  },

  onComparisonInput(event) {
    this.setData({ comparisonQuery: String(event.detail.value || ''), comparisonVisibleLimit: COMPARISON_VISIBLE_LIMIT }, () => this.applyComparisonFilters())
  },

  selectComparisonAlliance(event) {
    const comparisonAlliance = String(event.currentTarget.dataset.alliance || ALL_COMPARISON_ALLIANCES)
    const validAlliance = comparisonAlliance === ALL_COMPARISON_ALLIANCES
      || comparisonAlliance === NO_COMPARISON_ALLIANCE
      || (this.data.comparisonCandidates || []).some((candidate) => candidate.allianceKey === comparisonAlliance)
    if (!validAlliance) return
    this.setData({
      comparisonAlliance,
      comparisonAllianceFilterOpen: false,
      comparisonVisibleLimit: COMPARISON_VISIBLE_LIMIT,
      ...buildComparisonAllianceOptions(this.data.comparisonCandidates, comparisonAlliance),
    }, () => this.applyComparisonFilters())
  },

  applyComparisonFilters() {
    const keyword = String(this.data.comparisonQuery || '').trim().toLowerCase()
    const alliance = this.data.comparisonAlliance || ALL_COMPARISON_ALLIANCES
    const rows = (this.data.comparisonCandidates || [])
      .filter((row) => {
        const keywordMatches = !keyword || String(row.searchText || '').includes(keyword)
        const allianceMatches = alliance === ALL_COMPARISON_ALLIANCES
          || (alliance === NO_COMPARISON_ALLIANCE ? row.allianceKey === NO_COMPARISON_ALLIANCE : row.allianceKey === alliance)
        return keywordMatches && allianceMatches
      })
      .sort((left, right) => -comparePowerValues(left.totalPower, right.totalPower) || String(left.name || '').localeCompare(String(right.name || ''), 'zh-CN'))
    const comparisonVisibleLimit = Math.max(COMPARISON_VISIBLE_LIMIT, Number(this.data.comparisonVisibleLimit) || COMPARISON_VISIBLE_LIMIT)
    const comparisonVisible = rows.slice(0, comparisonVisibleLimit).map((row, index) => ({
      ...row,
      rankLabel: index + 1,
      rankClass: index < 3 ? 'comparison-row__rank--top' : '',
      subline: `${row.regionName || '—'} · ${formatNumber(row.memberCount || 0)} 人`,
    }))
    this.setData({
      comparisonVisible,
      comparisonTotal: rows.length,
      comparisonVisibleLimit,
    })
  },

  showMoreComparisons() {
    this.setData({ comparisonVisibleLimit: (Number(this.data.comparisonVisibleLimit) || COMPARISON_VISIBLE_LIMIT) + COMPARISON_VISIBLE_LIMIT }, () => this.applyComparisonFilters())
  },

  async selectComparison(event) {
    const candidate = event.currentTarget.dataset.candidate || {}
    if (!Number.isInteger(Number(candidate.regionId)) || !validRouteId(candidate.unionId)) return
    this._comparisonVisit = api.newVisit?.()
    this.setData({ comparisonOpen: false, comparisonAllianceFilterOpen: false, comparisonLoading: true, chartDetail: null }, () => this.drawCharts())
    try {
      const result = await api.get(`/api/mini/data/cross/${candidate.regionId}/union/${candidate.unionId}`, { visit: this._comparisonVisit })
      const comparison = {
        ...normalizeGuildPayload(result),
        historyRegionId: Number(candidate.regionId),
        historyUnionId: String(candidate.unionId),
      }
      const comparisonHistory = await this.loadComparisonHistory(comparison, this.data.historyDays)
      this.setData({ comparison, comparisonHistory, comparisonLoading: false }, () => this.drawCharts())
    } catch (error) {
      this.setData({ comparisonHistory: [], comparisonLoading: false }, () => this.drawCharts())
      wx.showToast({ title: api.pointsError?.(error) || '对比妖盟暂不可用', icon: 'none' })
    }
  },

  drawCharts() {
    const comparisonMembers = this.data.comparison?.members || []
    this._chartHitTargets = { history: [], power: [], bonus: [] }
    this._chartRects = { history: null, power: null, bonus: null }
    this.setData({ chartDetail: null })
    const primaryGuildName = this.data.guild?.name || '当前妖盟'
    const comparisonGuildName = this.data.comparison?.guild?.name || '对比妖盟'
    drawGuildPowerHistory(this.data.history, this.data.comparisonHistory, primaryGuildName, comparisonGuildName, (targets) => {
      this._chartHitTargets.history = targets
      this._chartRects.history = targets[0] ? { left: targets[0].left, top: targets[0].top } : null
    })
    drawMemberPowerDistribution(this.data.members, comparisonMembers, primaryGuildName, comparisonGuildName, (targets) => {
      this._chartHitTargets.power = targets
      this._chartRects.power = targets[0] ? { left: targets[0].left, top: targets[0].top } : null
    })
    drawMemberBonusDistribution(this.data.members, comparisonMembers, primaryGuildName, comparisonGuildName, (targets) => {
      this._chartHitTargets.bonus = targets
      this._chartRects.bonus = targets[0] ? { left: targets[0].left, top: targets[0].top } : null
    })
  },

  onChartTouch(event) {
    const chart = String(event?.currentTarget?.dataset?.chart || '')
    if (!['history', 'power', 'bonus'].includes(chart)) return
    const touch = event?.touches?.[0] || event?.changedTouches?.[0]
    if (!touch) return
    const xValue = Number(touch.x)
    const yValue = Number(touch.y)
    const rect = this._chartRects?.[chart]
    const x = Number.isFinite(xValue) ? xValue : Number(touch.clientX ?? touch.pageX) - Number(rect?.left || 0)
    const y = Number.isFinite(yValue) ? yValue : Number(touch.clientY ?? touch.pageY) - Number(rect?.top || 0)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    const targets = this._chartHitTargets?.[chart] || []
    if (!targets.length) {
      this.setData({ chartDetail: null })
      return
    }
    let nearest = targets[0]
    let distance = chart === 'history' ? Math.abs(x - nearest.x) : Math.hypot(x - nearest.x, y - nearest.y)
    for (const target of targets.slice(1)) {
      const nextDistance = chart === 'history' ? Math.abs(x - target.x) : Math.hypot(x - target.x, y - target.y)
      if (nextDistance < distance) {
        nearest = target
        distance = nextDistance
      }
    }
    if (chart !== 'history' && distance > 24) {
      this.setData({ chartDetail: null })
      return
    }
    this.setData({ chartDetail: chart === 'history' ? historyChartDetail(nearest) : memberChartDetail(nearest, chart) })
  },

  noop() {},

  goProfile() {
    wx.switchTab({ url: '/pages/profile/index' })
  },
})
