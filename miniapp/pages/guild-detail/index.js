const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatAttrPercent, formatNumber, formatPower, formatTrillionPower } = require('../../services/format')
const theme = require('../../services/theme')
const share = require('../../services/share')
const mobileExport = require('../../services/mobileExport')
const memberAttributes = require('../../services/memberAttributes')

const GUILD_HISTORY_RANGES = [7, 15, 30, 60, 90]
const RANK_LIMITS = [0, 5, 10, 20, 30]
const NO_COMPARISON_ALLIANCE = 'none'
const COMPARISON_VISIBLE_LIMIT = 120
const MEMBER_VIEW_KEY = 'guild.memberView'
const BASE_MEMBER_SORT_OPTIONS = [
  { key: 'role_name', label: '角色' },
  { key: 'rate', label: '评级' },
  { key: 'role_level', label: '等级' },
  { key: 'latest_power', label: '战力' },
]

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

function comparisonAllianceLabel(rows, selected) {
  if (!selected.length) return '全部'
  if (selected.length > 1) return '已选 ' + selected.length + ' 项'
  if (selected[0] === NO_COMPARISON_ALLIANCE) return '无联盟'
  return rows.find(row => row.allianceKey === selected[0])?.allianceTag?.name || '全部'
}

function buildComparisonAllianceOptions(rows, selected, search) {
  const options = new Map()
  const keyword = search.trim().toLowerCase()
  const sid = /^\d+$/.test(keyword) ? Number(keyword) : null
  for (const row of rows) {
    const key = row.allianceKey
    const entry = options.get(key) || {
      key, name: row.allianceTag?.name || '无联盟', count: 0, minSid: Infinity, maxSid: 0, matches: false,
    }
    entry.count++
    if (row.minSid > 0 && row.maxSid >= row.minSid) {
      entry.minSid = Math.min(entry.minSid, row.minSid)
      entry.maxSid = Math.max(entry.maxSid, row.maxSid)
      if (sid !== null && sid >= row.minSid && sid <= row.maxSid) entry.matches = true
    }
    if (entry.name.toLowerCase().includes(keyword) || String(row.regionName || '').toLowerCase().includes(keyword)) entry.matches = true
    options.set(key, entry)
  }
  return [...options.values()].filter(option => option.matches)
    .sort((a, b) => a.minSid - b.minSid || a.name.localeCompare(b.name, 'zh-CN'))
    .map(({ key, name, minSid, maxSid, count }) => ({
      key, name, active: selected.includes(key),
      summary: (Number.isFinite(minSid) ? minSid + '-' + maxSid + '山头 · ' : '') + count + '盟',
    }))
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

function memberPower(value) {
  const powerText = formatPower(value)
  const unit = String(powerText).match(/万亿$|[万亿京]$/)
  return { powerText, powerValue: unit ? powerText.slice(0, -unit[0].length) : powerText, powerUnit: unit ? unit[0] : '' }
}

function normalizeMember(member) {
  const rate = normalizedRate(member.rate)
  const bonusSum = numeric(member.damage_buff) + numeric(member.damage_reduction)
  return {
    ...member,
    rate,
    bonus_sum: bonusSum,
    ...memberPower(member.latest_power),
    levelText: formatNumber(member.role_level),
    rateText: rateLabel(rate),
    hasRate: rate !== null,
    rateClass: rate === null ? 'member-rate' : `member-rate player-rating--${rate}`,
    attributes: memberAttributes.buildMemberAttributes(member),
  }
}

function normalizeDeparted(member) {
  return {
    ...member,
    ...memberPower(member.last_power),
    levelText: formatNumber(member.role_level),
    departedAtText: displayDate(member.departed_at),
  }
}

function normalizeJoined(member) {
  return {
    ...member,
    ...memberPower(member.joined_power),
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
        { label: '至尊', rate: 4, value: `${guild.grades?.S?.current ?? guild.grade_s_num ?? 0}${guild.rating_has_quota === false ? '' : `/${guild.grades?.S?.max ?? guild.grade_s_max ?? 0}`}` },
        { label: '巅峰', rate: 3, value: `${guild.grades?.A?.current ?? guild.grade_a_num ?? 0}${guild.rating_has_quota === false ? '' : `/${guild.grades?.A?.max ?? guild.grade_a_max ?? 0}`}` },
        { label: '精锐', rate: 2, value: `${guild.grades?.B?.current ?? guild.grade_b_num ?? 0}${guild.rating_has_quota === false ? '' : `/${guild.grades?.B?.max ?? guild.grade_b_max ?? 0}`}` },
        { label: '逍遥', rate: 1, value: `${guild.grades?.C?.current ?? guild.grade_c_num ?? 0}${guild.rating_has_quota === false ? '' : `/${guild.grades?.C?.max ?? guild.grade_c_max ?? 0}`}` },
      ],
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
    .map((member, index) => ({ ...member, member, guildName, rank: index + 1, x: index + 1, y: numeric(member.latest_power) / 1000000000000 }))
}

function buildBonusDistributionSeries(members, guildName) {
  return (members || [])
    .filter((member) => numeric(member.damage_buff) > 0 && numeric(member.damage_reduction) > 0)
    .map((member, index) => ({ ...member, member, guildName, x: numeric(member.damage_buff), y: numeric(member.damage_reduction), rank: index + 1 }))
}

// Each side takes its own top N first. Incomplete bonus pairs leave a hole at that rank.
function buildRankChart(data) {
  const { members, guild, comparison, chartMode, rankLimit } = data
  const bonus = chartMode === 'bonus'
  const sides = [{ name: guild.name, members, colors: ['#178b73', '#66caae'] }]
  if (comparison) sides.push({ name: comparison.guild.name, members: comparison.members, colors: ['#d78414', '#f2bb56'] })
  const ranked = sides.map(side => buildPowerDistributionSeries(side.members, side.name).slice(0, rankLimit))
  const count = Math.max(...ranked.map(list => list.length))
  const legend = sides.flatMap(({ name, colors }) => bonus
    ? [{ label: name + ' · 增伤', color: colors[0] }, { label: name + ' · 减伤', color: colors[1] }]
    : [{ label: name, color: colors[0] }])
  let max = 0
  const rows = Array.from({ length: count }, (_, index) => {
    const bars = []
    const details = sides.map(({ name, colors }, side) => {
      const member = ranked[side][index]?.member
      const valid = member && (!bonus || (numeric(member.damage_buff) > 0 && numeric(member.damage_reduction) > 0))
      const metrics = bonus ? ['damage_buff', 'damage_reduction'] : ['latest_power']
      const values = metrics.map((field, i) => {
        const value = valid ? numeric(member[field]) : 0
        max = Math.max(max, value)
        bars.push({ value, color: colors[i] })
        return valid ? (bonus ? formatAttrPercent(member[field]) : formatPower(member[field])) : '—'
      })
      return { side, guild: name, role: member?.role_name || '—', value: values.join(' / ') }
    })
    return { rank: index + 1, details, bars }
  })
  if (!max) return null
  for (const row of rows) {
    for (const bar of row.bars) bar.height = bar.value ? Math.max(1, Math.round(bar.value / max * 1000) / 10) : 0
  }
  return { rows, legend, width: Math.max(600, count * (bonus && comparison ? 126 : 90)) }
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
    rate: normalizedRate(member.rate),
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
    memberTarget: null,
    loading: true,
    error: '',
    accessDenied: false,
    premiumAccess: false,
    guild: null,
    members: [],
    visibleMembers: [],
    memberView: 'list',
    memberSortOptions: [],
    memberSortLabel: '战力',
    memberQuery: '',
    memberSortField: 'latest_power',
    memberSortDirection: 'desc',
    memberAttributesOpen: false,
    memberSortOpen: false,
    memberAttributeGroups: [],
    memberAttributeCount: 0,
    memberVisibleAttributes: [],
    memberTableWidth: 944,
    departed: [],
    joined: [],
    changes: { days: 30, joined: 0, left: 0 },
    history: [],
    historyDays: 30,
    historyLoading: false,
    chartMode: 'history',
    rankLimits: RANK_LIMITS,
    rankLimit: 0,
    rankChart: null,
    rankIndex: 0,
    distributionEmpty: false,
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
    comparisonAlliances: [],
    comparisonDraft: [],
    comparisonAllianceQuery: '',
    comparisonAllianceLabel: '全部',
    comparisonAllianceFilterOpen: false,
    comparisonAllianceOptions: [],
    comparisonError: '',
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

  closeMember() {
    this.setData({ memberTarget: null }, () => this.drawCharts())
  },

  onShareAppMessage() {
    return share.createShareMessage()
  },

  onLoad(options) {
    try {
      if (wx.getStorageSync(MEMBER_VIEW_KEY) === 'table') this.setData({ memberView: 'table' })
    } catch { /* Storage is optional; use the compact view. */ }
    this.ensureMemberAttributeSelections()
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

  onUnload() {
    this._supremeRequest = (this._supremeRequest || 0) + 1
    this._comparisonRequest = this._listRequest = this._historyRequest = this._chartRequest = -1
  },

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
    this._comparisonRequest = (this._comparisonRequest || 0) + 1
    this._historyRequest = (this._historyRequest || 0) + 1
    this.setData({ loading: true, error: '', accessDenied: false, comparison: null, comparisonHistory: [], comparisonLoading: false, exportOptions: [], supremeLines: null })
    try {
      const identity = await auth.ensureLogin()
      const result = await api.get(`/api/mini/data/cross/${regionId}/union/${unionId}`, { visit: this._pointsVisit })
      const view = normalizeGuildPayload(result)
      this.setData({
        loading: false,
        ...view,
        canPlan: !!(identity?.bound && !identity.reviewAccess && ['admin','member'].includes(identity.siteUser?.role) && result.access?.premium && view.guild?.has_rating),
        memberQuery: '',
        memberSortField: 'latest_power',
        memberSortDirection: 'desc',
        memberAttributesOpen: false,
        memberSortOpen: false,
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
    const request = this._historyRequest = (this._historyRequest || 0) + 1
    this.setData({ historyDays: days, history: [], comparisonHistory: [], chartDetail: null, historyLoading: true })
    const comparison = this.data.comparison
    const secondary = this.loadComparisonHistory(comparison, days)
    let history = []
    try {
      const result = await api.get(`/api/mini/data/cross/${regionId}/${unionId}/power-history?days=${days}`, { visit: this._pointsVisit })
      history = normalizeHistory(result.rows || [])
    } catch { /* Show the empty state for unavailable history. */ }
    const comparisonHistory = await secondary
    if (request !== this._historyRequest) return
    const patch = { history, historyLoading: false }
    if (comparison === this.data.comparison) patch.comparisonHistory = comparisonHistory
    this.setData(patch, () => { if (this.data.chartMode === 'history') this.drawCharts() })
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

  selectMemberView(event) {
    const view = event.currentTarget.dataset.view
    if ((view !== 'list' && view !== 'table') || view === this.data.memberView) return
    this.setData({ memberView: view, memberAttributesOpen: false, memberSortOpen: false }, () => this.applyMemberFilters())
    try { wx.setStorageSync(MEMBER_VIEW_KEY, view) } catch { /* Keep the choice for this page. */ }
  },

  selectMemberTab(event) {
    const requested = event.currentTarget.dataset.tab
    const tab = ['departed', 'joined'].includes(requested) ? requested : 'active'
    this.setData({ activeTab: tab })
  },

  ensureMemberAttributeSelections() {
    if (this._memberAttributeSelections) return this._memberAttributeSelections
    const readStorage = (key) => {
      try {
        return typeof wx !== 'undefined' && typeof wx.getStorageSync === 'function' ? wx.getStorageSync(key) : undefined
      } catch {
        return undefined
      }
    }
    this._memberAttributeSelections = {
      table: memberAttributes.loadSelection('table', readStorage),
      list: memberAttributes.loadSelection('list', readStorage),
    }
    return this._memberAttributeSelections
  },

  memberAttributeState() {
    const selections = this.ensureMemberAttributeSelections()
    const view = this.data.memberView === 'table' ? 'table' : 'list'
    const selected = selections[view]
    const visibleAttributes = memberAttributes.MEMBER_ATTRIBUTE_DEFINITIONS
      .filter((definition) => selected.has(definition.key))
      .map(({ key, label }) => ({ key, label }))
    const sortOptions = [...BASE_MEMBER_SORT_OPTIONS, ...visibleAttributes]
    const requestedField = String(this.data.memberSortField || 'latest_power')
    const requestedDirection = this.data.memberSortDirection === 'asc' ? 'asc' : 'desc'
    const activeSort = sortOptions.find((option) => option.key === requestedField)
    const sortField = activeSort ? activeSort.key : 'latest_power'
    const sortDirection = activeSort ? requestedDirection : 'desc'
    const sortLabel = (activeSort || BASE_MEMBER_SORT_OPTIONS.find(option => option.key === 'latest_power')).label
    return {
      view, selected, visibleAttributes, sortOptions, sortField, sortDirection, sortLabel,
      groups: memberAttributes.MEMBER_ATTRIBUTE_GROUPS.map((group) => ({
        id: group.id,
        name: group.name,
        options: group.options.map(({ key, label }) => ({ key, label, checked: selected.has(key) })),
      })),
      count: selected.size,
      tableWidth: 664 + visibleAttributes.length * 140,
    }
  },

  applyMemberFilters() {
    const query = String(this.data.memberQuery || '').trim().toLowerCase()
    const state = this.memberAttributeState()
    const sortField = state.sortField
    const sortDirection = state.sortDirection
    const multiplier = sortDirection === 'asc' ? 1 : -1
    const visibleMembers = [...(this.data.members || [])]
      .filter((member) => !query || String(member.role_name || '').toLowerCase().includes(query))
      .sort((left, right) => {
        if (sortField === 'role_name') {
          return String(left.role_name || '').localeCompare(String(right.role_name || ''), 'zh') * multiplier
        }
        if (sortField === 'latest_power') return comparePowerValues(left.latest_power, right.latest_power) * multiplier
        if (sortField === 'rate') {
          const leftRate = normalizedRate(left.rate)
          const rightRate = normalizedRate(right.rate)
          if (leftRate === null || rightRate === null) {
            if (leftRate === rightRate) return 0
            return leftRate === null ? 1 : -1
          }
          return (leftRate - rightRate) * multiplier
        }
        if (sortField === 'role_level') return (numeric(left.role_level) - numeric(right.role_level)) * multiplier
        if (memberAttributes.isMemberAttributeKey(sortField)) {
          const leftValue = memberAttributes.attributeSortValue(left, sortField)
          const rightValue = memberAttributes.attributeSortValue(right, sortField)
          if (leftValue == null || rightValue == null) {
            if (leftValue === rightValue) return 0
            return leftValue == null ? 1 : -1
          }
          return memberAttributes.compareAttributeValues(leftValue, rightValue) * multiplier
        }
        return 0
      })
      .map((member) => ({
        ...member,
        visibleAttributes: (member.attributes || []).filter((attribute) => state.selected.has(attribute.key)),
      }))
    this.setData({
      visibleMembers,
      memberAttributeGroups: state.groups,
      memberAttributeCount: state.count,
      memberVisibleAttributes: state.visibleAttributes,
      memberSortOptions: state.sortOptions,
      memberSortField: state.sortField,
      memberSortDirection: state.sortDirection,
      memberSortLabel: state.sortLabel,
      memberTableWidth: state.tableWidth,
    })
  },

  onMemberQuery(event) {
    this.setData({ memberQuery: String(event.detail.value || '') }, () => this.applyMemberFilters())
  },

  toggleMemberAttributePicker() {
    this.setData({ memberAttributesOpen: !this.data.memberAttributesOpen, memberSortOpen: false })
  },

  toggleMemberSortMenu() {
    if (this.data.memberView !== 'list') return
    this.setData({ memberSortOpen: !this.data.memberSortOpen, memberAttributesOpen: false })
  },

  closeMemberPopovers() {
    if (!this.data.memberAttributesOpen && !this.data.memberSortOpen) return
    this.setData({ memberAttributesOpen: false, memberSortOpen: false })
  },

  keepPopoverOpen() {},

  toggleMemberAttribute(event) {
    const key = event.currentTarget.dataset.key
    if (!memberAttributes.isMemberAttributeKey(key)) return
    const selections = this.ensureMemberAttributeSelections()
    const view = this.data.memberView === 'table' ? 'table' : 'list'
    const selected = selections[view]
    const next = new Set(selected)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    selections[view] = next
    if (typeof wx !== 'undefined' && typeof wx.setStorageSync === 'function') {
      memberAttributes.saveSelection(view, next, (storageKey, keys) => wx.setStorageSync(storageKey, keys))
    }
    this.applyMemberFilters()
  },

  selectMemberSortOption(event) {
    const key = event.currentTarget.dataset.key
    if (!this.data.memberSortOptions.some((option) => option.key === key)) return
    this.setData({ memberSortOpen: false })
    if (key !== this.data.memberSortField) this.setMemberSort(key)
  },

  toggleMemberSort(event) {
    this.setMemberSort(event.currentTarget.dataset.sortKey)
  },

  setMemberSort(sortField) {
    if (!this.memberAttributeState().sortOptions.some(option => option.key === sortField)) return
    const memberSortDirection = this.data.memberSortField === sortField
      ? (this.data.memberSortDirection === 'asc' ? 'desc' : 'asc')
      : (sortField === 'role_name' ? 'asc' : 'desc')
    this.setData({ memberSortField: sortField, memberSortDirection, memberSortOpen: false }, () => this.applyMemberFilters())
  },

  openMember(event) {
    if (!this.data.premiumAccess) return
    const member = event.currentTarget.dataset.member || {}
    const regionId = this._regionId
    const unionId = this._unionId
    if (!regionId || !unionId || !validRouteId(member.id)) return
    const row = this.data.members.find((entry) => String(entry.id) === String(member.id))
    if (!row) return
    this.setData({ memberTarget: { regionId, unionId, memberId: String(row.id), visit: this._pointsVisit || '', member: row }, chartDetail: null })
  },

  openPlanner() {
    if (this.data.canPlan && !this.data.loading) wx.navigateTo({
      url:'/pages/alliance-planner/index?regionId='+this._regionId+'&unionId='+encodeURIComponent(this._unionId),
    })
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
    if (!this.data.canConfigureRatingAccount) return
    if (!account || !password) {
      wx.showToast({ title: '请填写游戏账号和密码', icon: 'none' })
      return
    }
    this.setData({ ratingSubmitting: true })
    try {
      const result = await api.post(`/api/mini/data/cross/${this._regionId}/union/${this._unionId}/rating-account`, { account, password })
      this.setData({ ratingDialogOpen: false, ratingAccount: '', ratingPassword: '', ratingSubmitting: false, chartDetail: null }, () => this.drawCharts())
      wx.showToast({ title: result.message || '已加入采集账号池', icon: 'none' })
      this.load()
    } catch (reason) {
      const detail = reason && reason.response && reason.response.data && reason.response.data.message
      this.setData({ ratingSubmitting: false, ratingPassword: '' })
      wx.showToast({ title: typeof detail === 'string' && detail ? detail.slice(0, 60) : '提交未完成，请稍后重试', icon: 'none' })
    }
  },

  async openComparison() {
    if (!this.data.premiumAccess || this.data.comparisonLoading) return
    const request = this._listRequest = (this._listRequest || 0) + 1
    this._comparisonCandidates = []
    this.setData({
      comparisonOpen: true, comparisonLoading: true, comparisonError: '', chartDetail: null,
      comparisonQuery: '', comparisonAllianceFilterOpen: false, comparisonVisible: [],
      comparisonVisibleLimit: COMPARISON_VISIBLE_LIMIT, comparisonTotal: 0,
    })
    try {
      const result = await api.get('/api/mini/data/cross/regions?all=1')
      if (request !== this._listRequest) return
      const candidates = (result.rows || []).flatMap((region) => (region.alliances || [])
        .filter((alliance) => Number(region.id) !== this._regionId || String(alliance.unionId) !== this._unionId)
        .map((alliance) => ({
          key: String(region.id) + ':' + String(alliance.unionId),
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
          searchText: [alliance.name, region.label, region.name, region.id, alliance.unionId].join(' ').toLowerCase(),
        })))
        .sort((left, right) => -comparePowerValues(left.totalPower, right.totalPower) || String(left.name || '').localeCompare(String(right.name || ''), 'zh-CN'))
      this._comparisonCandidates = candidates
      const selected = this.data.comparisonAlliances.filter(key => candidates.some(row => row.allianceKey === key))
      this.setData({
        comparisonLoading: false, comparisonAlliances: selected, comparisonAllianceLabel: comparisonAllianceLabel(candidates, selected),
      }, () => this.applyComparisonFilters())
    } catch {
      if (request !== this._listRequest) return
      this.setData({ comparisonLoading: false, comparisonError: '妖盟列表加载失败，请重试' })
    }
  },

  closeComparison() {
    this._listRequest = (this._listRequest || 0) + 1
    this._comparisonCandidates = []
    this.setData({ comparisonOpen: false, comparisonLoading: false, comparisonAllianceFilterOpen: false, comparisonVisible: [], chartDetail: null }, () => this.drawCharts())
  },

  toggleComparisonAllianceFilter() {
    const open = !this.data.comparisonAllianceFilterOpen
    const draft = this.data.comparisonAlliances.slice()
    this.setData({
      comparisonAllianceFilterOpen: open, comparisonAllianceQuery: '', comparisonDraft: draft,
      comparisonAllianceOptions: open ? buildComparisonAllianceOptions(this._comparisonCandidates, draft, '') : [],
    })
  },

  onComparisonInput(event) {
    const value = String(event.detail.value || '')
    if (this.data.comparisonAllianceFilterOpen) {
      this.setData({ comparisonAllianceQuery: value,
        comparisonAllianceOptions: buildComparisonAllianceOptions(this._comparisonCandidates, this.data.comparisonDraft, value) })
      return
    }
    this.setData({ comparisonQuery: value, comparisonVisibleLimit: COMPARISON_VISIBLE_LIMIT }, () => this.applyComparisonFilters())
  },

  selectComparisonAlliance(event) {
    const key = event.currentTarget.dataset.alliance
    const selected = new Set(this.data.comparisonDraft)
    if (!key) selected.clear()
    else if (selected.has(key)) selected.delete(key)
    else if (this._comparisonCandidates.some(row => row.allianceKey === key)) selected.add(key)
    const draft = [...selected]
    this.setData({ comparisonDraft: draft,
      comparisonAllianceOptions: buildComparisonAllianceOptions(this._comparisonCandidates, draft, this.data.comparisonAllianceQuery) })
  },

  confirmComparisonAlliances() {
    const selected = this.data.comparisonDraft
    this.setData({
      comparisonAlliances: selected, comparisonAllianceLabel: comparisonAllianceLabel(this._comparisonCandidates, selected),
      comparisonAllianceFilterOpen: false, comparisonVisibleLimit: COMPARISON_VISIBLE_LIMIT,
    }, () => this.applyComparisonFilters())
  },

  applyComparisonFilters() {
    const keyword = String(this.data.comparisonQuery || '').trim().toLowerCase()
    const selected = new Set(this.data.comparisonAlliances)
    const rows = this._comparisonCandidates.filter(row =>
      (!keyword || row.searchText.includes(keyword)) && (!selected.size || selected.has(row.allianceKey)))
    const comparisonVisibleLimit = Math.max(COMPARISON_VISIBLE_LIMIT, Number(this.data.comparisonVisibleLimit) || COMPARISON_VISIBLE_LIMIT)
    const comparisonVisible = rows.slice(0, comparisonVisibleLimit).map((row, index) => ({
      key: row.key, unionId: row.unionId, name: row.name, powerText: row.powerText,
      allianceTag: row.allianceTag, tagStyle: row.tagStyle,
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
    if (this.data.comparisonVisibleLimit >= this.data.comparisonTotal) return
    this.setData({ comparisonVisibleLimit: (Number(this.data.comparisonVisibleLimit) || COMPARISON_VISIBLE_LIMIT) + COMPARISON_VISIBLE_LIMIT }, () => this.applyComparisonFilters())
  },

  async selectComparison(event) {
    if (!this.data.comparisonOpen || this.data.comparisonLoading) return
    const candidate = this._comparisonCandidates.find(row => row.key === event.currentTarget.dataset.key)
    if (!candidate || !Number.isInteger(candidate.regionId) || !validRouteId(candidate.unionId)) return
    if (this.data.comparison?.historyRegionId === candidate.regionId && this.data.comparison.historyUnionId === candidate.unionId) {
      this.closeComparison()
      return
    }
    const request = this._comparisonRequest = (this._comparisonRequest || 0) + 1
    this._comparisonCandidates = []
    this.setData({ comparisonOpen: false, comparisonVisible: [], comparisonAllianceFilterOpen: false, comparisonLoading: true, chartDetail: null }, () => this.drawCharts())
    try {
      const visit = api.newVisit?.()
      const result = await api.get(`/api/mini/data/cross/${candidate.regionId}/union/${candidate.unionId}`, { visit })
      if (request !== this._comparisonRequest) return
      const view = normalizeGuildPayload(result)
      if (!view.premiumAccess) throw new Error('comparison unavailable')
      this._comparisonVisit = visit
      const comparison = {
        guild: view.guild, members: view.members,
        historyRegionId: candidate.regionId, historyUnionId: candidate.unionId,
      }
      const days = this.data.historyDays
      this.setData({ comparison, comparisonHistory: [], comparisonLoading: false }, () => this.drawCharts())
      const comparisonHistory = await this.loadComparisonHistory(comparison, days)
      if (request !== this._comparisonRequest || days !== this.data.historyDays) return
      this.setData({ comparisonHistory }, () => { if (this.data.chartMode === 'history') this.drawCharts() })
    } catch (error) {
      if (request !== this._comparisonRequest) return
      this.setData({ comparisonLoading: false })
      wx.showToast({ title: api.pointsError?.(error) || '对比妖盟暂不可用', icon: 'none' })
    }
  },

  clearComparison() {
    this._comparisonRequest = (this._comparisonRequest || 0) + 1
    this._comparisonVisit = null
    this.setData({ comparison: null, comparisonHistory: [], comparisonLoading: false }, () => this.drawCharts())
  },

  switchChart(event) {
    const mode = event.currentTarget.dataset.mode
    if (!['history', 'power', 'bonus'].includes(mode) || mode === this.data.chartMode) return
    this.setData({ chartMode: mode, chartDetail: null, rankIndex: 0 }, () => this.drawCharts())
  },

  selectRankLimit(event) {
    const limit = Number(event.currentTarget.dataset.limit)
    if (!RANK_LIMITS.includes(limit) || limit === this.data.rankLimit) return
    this.setData({ rankLimit: limit, rankIndex: 0, chartDetail: null }, () => this.drawCharts())
  },

  selectRank(event) {
    const index = Number(event.currentTarget.dataset.index)
    if (this.data.rankChart?.rows[index]) this.setData({ rankIndex: index })
  },

  drawCharts() {
    const request = this._chartRequest = (this._chartRequest || 0) + 1
    const { chartMode: mode, memberTarget, comparisonOpen, ratingDialogOpen, rankLimit, premiumAccess } = this.data
    if (!premiumAccess || memberTarget || comparisonOpen || ratingDialogOpen) return
    this._chartHitTargets = {}
    this._chartRects = {}
    if (mode !== 'history' && rankLimit) {
      const rankChart = buildRankChart(this.data)
      const rankIndex = rankChart?.rows[this.data.rankIndex] ? this.data.rankIndex : 0
      this.setData({ rankChart, rankIndex, chartDetail: null })
      return
    }
    const comparisonMembers = this.data.comparison?.members || []
    const complete = (member) => mode === 'bonus'
      ? numeric(member.damage_buff) > 0 && numeric(member.damage_reduction) > 0
      : numeric(member.latest_power) > 0
    const distributionEmpty = mode !== 'history' && !this.data.members.some(complete) && !comparisonMembers.some(complete)
    this.setData({ chartDetail: null, distributionEmpty, rankChart: null })
    const primaryGuildName = this.data.guild?.name || '当前妖盟'
    const comparisonGuildName = this.data.comparison?.guild?.name || '对比妖盟'
    const record = (targets) => {
      if (this._chartRequest !== request) return
      this._chartHitTargets[mode] = targets
      this._chartRects[mode] = targets[0] ? { left: targets[0].left, top: targets[0].top } : null
    }
    if (mode === 'history') {
      if (this.data.historyLoading || this.data.history.length < 2) return
      drawGuildPowerHistory(this.data.history, this.data.comparisonHistory, primaryGuildName, comparisonGuildName, record)
    } else {
      const draw = mode === 'bonus' ? drawMemberBonusDistribution : drawMemberPowerDistribution
      draw(this.data.members, comparisonMembers, primaryGuildName, comparisonGuildName, record)
    }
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
