const api = require('../../services/api')
const auth = require('../../services/auth')
const theme = require('../../services/theme')
const { formatPower, formatNumber } = require('../../services/format')

// The mobile view follows the released website's column order and default selection.
const LIMITS = [{ value: 0, label: '全部' }, { value: 5, label: '前五' }, { value: 10, label: '前十' }, { value: 20, label: '前二十' }, { value: 30, label: '前三十' }]
const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']
const POWER = [['name','成员'],['maxPower','最高战力'],['minPower','最低战力'],['powerDelta','战力提升'],['maxLevel','最高等级'],['minLevel','最低等级'],['levelDelta','等级提升']]
const powerKeys = new Set(['minPower', 'maxPower', 'powerDelta'])
const attribute = (key, label, percent, legacy, tone) => ({ key, label, percent, legacy, tone, defaultVisible: Boolean(legacy) })
const BASE_ATTRIBUTES = [
  attribute('damage_buff.current', '当前增伤', true, 'currentDamageBuff'),
  attribute('damage_reduction.current', '当前减伤', true, 'currentDamageReduction'),
  attribute('damage_buff.delta', '增伤提升', true, 'damageBuffDelta', 'buff'),
  attribute('damage_reduction.delta', '减伤提升', true, 'damageReductionDelta', 'reduction'),
  attribute('bonusDelta', '增减和提升', true, 'bonusDelta'),
  attribute('strong_spirit.current', '强灵', true, 'currentStrongSpirit'),
  attribute('weak_spirit.current', '弱灵', true, 'currentWeakSpirit'),
  attribute('strong_heal.current', '强疗', true, 'currentStrongHeal'),
  attribute('weak_heal.current', '弱疗', true, 'currentWeakHeal'),
  ...[['strong_spirit','强灵'],['weak_spirit','弱灵'],['strong_heal','强疗'],['weak_heal','弱疗']].map(([key, label]) => attribute(`${key}.delta`, `${label}提升`, true)),
  ...[['parry','格挡'],['reduce_parry','抗格挡'],['breaking_armor','破甲'],['reduce_breaking_armor','抗破甲']].flatMap(([key, label]) => [attribute(`${key}.current`, `当前${label}`, false), attribute(`${key}.delta`, `${label}提升`, false)]),
  { key: 'healDelta', label: '强弱疗和提升', percent: true, pair: ['strong_heal', 'weak_heal'] },
  { key: 'spiritDelta', label: '强弱灵和提升', percent: true, pair: ['strong_spirit', 'weak_spirit'] },
  { key: 'resistanceDelta', label: '抗破甲＋抗格挡提升', percent: false, pair: ['reduce_breaking_armor', 'reduce_parry'] },
  { key: 'offenseDelta', label: '破甲＋格挡提升', percent: false, pair: ['breaking_armor', 'parry'] },
]
const { EXTRA_ATTRIBUTES: EXTRA_ATTRIBUTE_DEFS, EXTRA_ATTRIBUTE_GROUPS } = require('../../services/extraAttributes')
const EXTRA_ATTRIBUTES = EXTRA_ATTRIBUTE_DEFS.flatMap(({ key, label, format, group }) => [
  { ...attribute(`${key}.current`, `当前${label}`, format === 'percent'), group },
  { ...attribute(`${key}.delta`, `${label}提升`, format === 'percent'), group },
])
const ATTRIBUTES = [...BASE_ATTRIBUTES, ...EXTRA_ATTRIBUTES]
const ATTRIBUTE_GROUPS = [
  { id: 'base', name: '基础属性', columns: BASE_ATTRIBUTES },
  ...EXTRA_ATTRIBUTE_GROUPS.map(group => ({ ...group, columns: EXTRA_ATTRIBUTES.filter(column => column.group === group.id) })),
]
const ATTRIBUTES_BY_KEY = new Map(ATTRIBUTES.map(column => [column.key, column]))
const DEFAULT_KEYS = ATTRIBUTES.filter(column => column.defaultVisible).map(column => column.key)
const isDelta = key => key === 'bonusDelta' || key.endsWith('.delta') || Boolean(ATTRIBUTES_BY_KEY.get(key)?.pair)
const isDecimal = value => value != null && /^[+-]?\d+(?:\.\d+)?$/.test(String(value))
const deltaTone = value => value == null || Number(value) === 0 ? '' : Number(value) < 0 ? 'down' : 'up'

function decimalParts(value) {
  const raw = String(value)
  const [integer, fraction = ''] = raw.replace(/^[+-]/, '').split('.')
  return { integer: integer.replace(/^0+/, '') || '0', fraction, negative: raw.startsWith('-') }
}
function compareDecimals(left, right) {
  const a = decimalParts(left), b = decimalParts(right)
  if (a.negative !== b.negative) return a.negative ? -1 : 1
  const scale = Math.max(a.fraction.length, b.fraction.length)
  const af = a.fraction.padEnd(scale, '0'), bf = b.fraction.padEnd(scale, '0')
  const magnitude = a.integer.length - b.integer.length || (a.integer > b.integer ? 1 : a.integer < b.integer ? -1 : 0) || (af > bf ? 1 : af < bf ? -1 : 0)
  return a.negative ? -magnitude : magnitude
}
function sumAttributes(left, right) {
  const a = decimalParts(left), b = decimalParts(right)
  const scale = Math.max(a.fraction.length, b.fraction.length)
  const sum = BigInt(a.integer + a.fraction.padEnd(scale, '0')) + BigInt(b.integer + b.fraction.padEnd(scale, '0'))
  if (!scale) return String(sum)
  const digits = String(sum).padStart(scale + 1, '0')
  const fraction = digits.slice(-scale).replace(/0+$/, '')
  return `${digits.slice(0, -scale)}${fraction ? `.${fraction}` : ''}`
}
function readAttribute(row, key) {
  if (key === 'bonusDelta') {
    const buff = readAttribute(row, 'damage_buff.delta'), reduction = readAttribute(row, 'damage_reduction.delta')
    if (buff != null && reduction != null) return sumAttributes(buff, reduction)
    if (row.attributes?.damage_buff || row.attributes?.damage_reduction || !isDecimal(row.bonusDelta)) return null
    return deltaTone(row.bonusDelta) === 'down' ? '0' : String(row.bonusDelta)
  }
  const pair = ATTRIBUTES_BY_KEY.get(key)?.pair
  if (pair) {
    const [left, right] = pair.map(name => readAttribute(row, `${name}.delta`))
    return left == null || right == null ? null : sumAttributes(left, right)
  }
  const [name, metric] = key.split('.')
  const entry = row.attributes?.[name]
  const value = entry ? entry[metric] : row[ATTRIBUTES_BY_KEY.get(key)?.legacy]
  return !isDecimal(value) ? null : isDelta(key) && deltaTone(value) === 'down' ? '0' : String(value)
}
function formatAttribute(raw, percent, delta) {
  if (raw == null) return '—'
  if (delta && compareDecimals(raw, '0') <= 0) return '0'
  if (!percent) return delta ? `+${raw}` : raw
  const { negative, integer, fraction } = decimalParts(raw)
  const hundredths = BigInt(integer + (fraction[0] || '0')) + ((fraction[1] || '0') >= '5' ? 1n : 0n)
  if (hundredths === 0n) return delta ? '0' : '0%'
  const rounded = String(hundredths).padStart(3, '0')
  const whole = rounded.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const digits = rounded.slice(-2).replace(/0+$/, '')
  return `${negative ? '-' : delta ? '+' : ''}${whole}${digits ? `.${digits}` : ''}%`
}
function powerPercent(value) {
  if (value == null || !Number.isFinite(Number(value))) return null
  const number = Number(value)
  return `${number > 0 ? '+' : ''}${number.toLocaleString('zh-CN', { maximumFractionDigits: 1 })}%`
}
const signedPower = value => `${deltaTone(value) === 'up' ? '+' : ''}${formatPower(value)}`
const modeKey = mode => mode === 'percent' ? 'powerDeltaPercent' : 'powerDelta'
const actualDates = values => [...new Set((Array.isArray(values) ? values : []).filter(value => /^\d{4}-\d{2}-\d{2}$/.test(value)))].sort()

function sortRows(rows, view, { key, direction }) {
  if (!key || !direction) return rows
  const read = view === 'bonus' ? row => readAttribute(row, key) : row => row[key]
  return rows.map((row, i) => ({ row, i, value: read(row) })).sort((a,b) => {
    if (a.value == null || b.value == null) return (a.value == null ? (b.value == null ? 0 : 1) : -1) || a.i - b.i
    const exact = view === 'bonus' || powerKeys.has(key)
    const order = exact && isDecimal(a.value) && isDecimal(b.value) ? compareDecimals(a.value, b.value) : Number(a.value) - Number(b.value)
    return (direction === 'asc' ? order : -order) || a.i - b.i
  }).map(item => item.row)
}
function powerCell(row, key, mode) {
  const value = row[key]
  if (key === 'name') return { text: value || '未命名成员' }
  if (key === 'powerDelta') {
    const power = signedPower(value), percent = powerPercent(row.powerDeltaPercent)
    return value == null || percent == null ? { text: power, tone: deltaTone(value) }
      : { text: mode === 'percent' ? percent : power, secondary: `(${mode === 'percent' ? power : percent})`, tone: deltaTone(value) }
  }
  if (powerKeys.has(key)) return { text: formatPower(value), tone: key === 'minPower' ? 'muted' : '' }
  return { text: key === 'levelDelta' && Number(value) > 0 ? `+${formatNumber(value)}` : formatNumber(value), tone: key === 'minLevel' ? 'muted' : key === 'levelDelta' ? deltaTone(value) : '' }
}
function attributeCell(row, column) {
  if (column.key === 'name') return { text: row.name || '未命名成员' }
  const value = readAttribute(row, column.key), delta = isDelta(column.key)
  return { text: formatAttribute(value, column.percent, delta), tone: delta && deltaTone(value) === 'up' ? column.tone || 'up' : '' }
}
function powerCards(section, memberCount) {
  const record = (label, row, tone) => ({ label, value: row?.name || '—', tone,
    detail: row ? `${signedPower(row.powerDelta)}${row.powerDeltaPercent != null ? ` (${row.powerDeltaPercent}%)` : ''}` : '暂无提升样本' })
  return [
    { label: '有提升成员', value: `${formatNumber(section.improvedCount)} / ${formatNumber(memberCount)}`, tone: 'up' },
    { label: '总提升战力', value: signedPower(section.totalDelta), tone: deltaTone(section.totalDelta) === 'down' ? 'down' : 'up', detail: `妖盟整体提升 ${powerPercent(section.overallDeltaPercent) || '—'}` },
    record('提升最高', section.highest, 'up'), record('提升最低', section.lowest, 'down'),
  ]
}
function attributeCards(rows, memberCount) {
  const metrics = [{ key: 'damage_buff.delta', label: '增伤', tone: 'buff' }, { key: 'damage_reduction.delta', label: '减伤', tone: 'reduction' }]
    .map(metric => ({ ...metric, total: 0, samples: 0, highest: null }))
  let improved = 0
  for (const row of rows) {
    let positive = false
    for (const metric of metrics) {
      const raw = readAttribute(row, metric.key)
      if (raw == null || !Number.isFinite(Number(raw))) continue
      metric.samples += 1
      metric.total += Number(raw)
      if (deltaTone(raw) !== 'up') continue
      positive = true
      if (!metric.highest || compareDecimals(raw, metric.highest.raw) > 0) metric.highest = { name: row.name, raw }
    }
    if (positive) improved += 1
  }
  return [
    { label: '有提升', value: `${formatNumber(improved)} / ${formatNumber(memberCount)} 人`, tone: 'up' },
    ...metrics.map(metric => ({ label: `人均${metric.label}提升`, tone: metric.tone, value: formatAttribute(metric.samples ? String(Math.round(metric.total / metric.samples)) : null, true, true) })),
    { label: '个人最高', leaders: metrics.map(({ label, highest }) => ({ label, name: highest?.name || '', value: formatAttribute(highest?.raw ?? null, true, true) })) },
  ]
}
function calendarModel(dates, selected, other, endpoint, month) {
  const selectable = new Set(dates.filter(day => endpoint === 'start' ? day < other : day > other))
  const months = [...new Set([...selectable].map(day => day.slice(0, 7)))]
  if (!months.length) return null
  const visible = months.includes(month) ? month : months.includes(selected.slice(0, 7)) ? selected.slice(0, 7) : months[0]
  const [year, monthNumber] = visible.split('-').map(Number)
  const first = new Date(Date.UTC(year, monthNumber - 1, 1))
  const start = first.getTime() - ((first.getUTCDay() + 6) % 7) * 86400000
  return { endpoint, month: visible, label: `${year}年${monthNumber}月`, previous: months[months.indexOf(visible) - 1] || '', next: months[months.indexOf(visible) + 1] || '',
    days: Array.from({ length: 42 }, (_, index) => {
      const date = new Date(start + index * 86400000).toISOString().slice(0, 10)
      const outside = !date.startsWith(`${visible}-`)
      return { date, day: Number(date.slice(-2)), selectable: !outside && selectable.has(date), selected: date === selected, outside }
    }) }
}
const dataset = event => event.currentTarget.dataset
const EMPTY_SORT = { key: '', direction: '' }
const PREFERENCES = '/api/mini/preferences/attribute-trend'
// Keep outstanding writes across page instances, not a device-wide copy of the selection.
const pendingSaves = new Map()
const ownerKey = owner => `${owner.identityId}:${owner.accountId ?? 'guest'}`
function preferenceOwner(identity) {
  if (!identity?.identityId || identity.reviewAccess || (identity.bound && !identity.siteUser?.id)) return null
  return { identityId: identity.identityId, accountId: identity.siteUser?.id ?? null }
}
const sameOwner = (a, b) => Boolean(a && b && a.identityId === b.identityId && a.accountId === b.accountId)

Page({
  data: { view: 'power', theme: 'light', loading: true, error: '', trend: null, powerMode: 'percent', limit: 0, limits: LIMITS,
    startDate: '', endDate: '', memberCountText: '', canStart: false, canEnd: false, calendar: null, weekdays: WEEKDAYS,
    attributesOpen: false, attributeOptions: [], attributeGroups: [], attributeCount: 0, preferenceStatus: 'idle',
    cards: [], columns: [], rows: [], tableWidth: 0, note: '', emptyTitle: '', emptyDetail: '', fromDetail: false },
  onLoad(options = {}) {
    theme.syncPage(this)
    this._section = { power: { sort: EMPTY_SORT, limit: 0 }, bonus: { sort: EMPTY_SORT, limit: 0 } }
    this._shown = new Set(DEFAULT_KEYS)
    this._preferenceRevision = 0
    this._range = null
    this._pointsVisit = api.newVisit?.()
    const regionId = String(options.regionId ?? '')
    const unionId = String(options.unionId ?? '')
    this._target = null
    this._invalidTarget = false
    if (regionId || unionId) {
      if (/^[1-9]\d*$/.test(regionId) && Number.isSafeInteger(Number(regionId)) && /^[A-Za-z0-9._~-]{1,128}$/.test(unionId)) {
        this._target = { regionId, unionId }
      } else {
        this._invalidTarget = true
      }
    }
    this.setData({ fromDetail: options.fromDetail === '1' })
    return this.load()
  },
  onShow() {
    if (this.data.view === 'bonus' && this.data.trend && !this.data.loading) return this.loadPreferences()
  },
  onUnload() {
    this._requestId = (this._requestId || 0) + 1
    this._preferenceRevision++
  },
  async load(refreshPreferences = false) {
    const requestId = this._requestId = (this._requestId || 0) + 1
    if (this._invalidTarget) {
      this.setData({ loading: false, error: '妖盟信息不完整，请返回详情重新进入。' })
      return
    }
    const params = []
    if (this._target) {
      params.push(`regionId=${encodeURIComponent(this._target.regionId)}`, `unionId=${encodeURIComponent(this._target.unionId)}`)
    }
    if (this._range) {
      params.push(`startDate=${encodeURIComponent(this._range.startDate)}`, `endDate=${encodeURIComponent(this._range.endDate)}`)
    } else if (this.data.view === 'bonus') {
      params.push('view=bonus')
    }
    this.setData({ loading: true, error: '', calendar: null })
    try {
      const identity = await auth.ensureLogin()
      if (requestId !== this._requestId) return
      const preferences = this.data.view === 'bonus' && (refreshPreferences || !sameOwner(this._owner, preferenceOwner(identity)))
        ? this.loadPreferences(identity) : null
      const path = `/api/mini/data/guild/trends${params.length ? `?${params.join('&')}` : ''}`
      const trend = await (this._pointsVisit ? api.get(path, { visit: this._pointsVisit }) : api.get(path))
      if (requestId !== this._requestId) return
      this.setData({ trend, loading: false }, () => this.present())
      await preferences
    } catch (error) {
      if (requestId !== this._requestId) return
      const status = error?.response?.status
      const reason = error?.response?.data?.error
      const message = api.pointsError?.(error) || (reason === 'mini_review_read_only' ? '当前账号暂不支持查看妖盟趋势。'
        : status === 401 || reason === 'membership_required' ? '绑定网站账号并开通会员后，可查看妖盟趋势。'
        : status === 403 ? '当前账号无权查看此妖盟的趋势。'
        : status === 404 ? '暂无此妖盟的趋势数据。'
        : '趋势数据加载失败，请稍后重试。')
      this.setData({ loading: false, trend: null, canStart: false, canEnd: false, rows: [], cards: [], error: message })
    }
  },
  reload() { return this.load() },
  present() {
    const { trend, view, powerMode } = this.data
    const { sort, limit } = this._section[view]
    const power = view === 'power'
    const startDate = this._range?.startDate ?? trend?.startDate ?? ''
    const endDate = this._range?.endDate ?? trend?.endDate ?? ''
    const dates = actualDates(power ? trend?.availableDates : trend?.bonusAvailableDates)
    const section = trend?.[view] || {}
    const source = Array.isArray(section.rows) ? section.rows : []
    const selected = ATTRIBUTES.filter(column => this._shown.has(column.key))
    const metrics = power ? POWER.map(([key, label]) => ({ key, label })) : [{ key: 'name', label: '成员' }, ...selected]
    // Match the width classes in WXSS so headers and data stay aligned when scrolling.
    const tableWidth = 58 + metrics.reduce((width, { key, pair }) => width + (key === 'name' ? 210 : key === 'powerDelta' ? 405 : pair ? 288 : 157), 0)
    const columns = metrics.map(column => {
      const key = column.key === 'powerDelta' ? modeKey(powerMode) : column.key
      return { ...column, sortKey: key, arrow: sort.key === key ? sort.direction === 'asc' ? '↑' : '↓' : '↕', sorted: sort.key === key }
    })
    const sorted = sortRows(source, view, sort)
    const rows = (limit ? sorted.slice(0, limit) : sorted).map((row, index) => ({ index: index + 1, cells: columns.map(column => ({ key: column.key, paired: Boolean(column.pair), ...(power ? powerCell(row, column.key, powerMode) : attributeCell(row, column)) })) }))
    const emptyTitle = !trend ? '暂无趋势数据' : !trend.startDate ? '暂无成员历史' : power ? '所选时间没有战力样本' : '所选时间没有成员属性记录'
    const emptyDetail = !trend ? '请稍后重试。' : !trend.startDate
      ? (trend.memberCount ? '尚未采集到可用于范围汇总的成员历史。' : '当前妖盟没有可用的在盟成员记录。')
      : power ? '调整统计区间或完成成员采集后，这里会显示当前在盟成员的变化。' : '调整统计区间或完成成员属性采集后，这里会显示成员属性的变化。'
    const note = !source.length ? '' : power ? (section.sampleCount === 0 ? '本月已有成员记录，但尚不能形成完整的变化区间。' : '')
      : selected.some(column => isDelta(column.key)) ? '每项属性用所选区间内最高值减去区间开始前的历史最高值。两边各有至少一条有效记录即可计算；未创新高显示 0，任一边没有有效记录显示 —。' : ''
    this._dates = dates
    this.setData({ startDate, endDate, memberCountText: formatNumber(trend?.memberCount), canStart: dates.some(day => day < endDate), canEnd: dates.some(day => day > startDate),
      limit, columns, rows, tableWidth, cards: power ? powerCards(section, trend?.memberCount) : attributeCards(source, trend?.memberCount),
      attributeCount: selected.length,
      attributeOptions: ATTRIBUTES.map(({ key, label }) => ({ key, label, checked: this._shown.has(key) })),
      attributeGroups: ATTRIBUTE_GROUPS.map(group => ({
        id: group.id, name: group.name,
        options: group.columns.map(({ key, label }) => ({ key, label, checked: this._shown.has(key) })),
      })),
      emptyTitle, emptyDetail, note })
  },
  openCalendar(event) {
    const { endpoint } = dataset(event)
    if (this.data.loading || !['start', 'end'].includes(endpoint)) return
    if (this.data.calendar?.endpoint === endpoint) return this.closeCalendar()
    const { startDate, endDate } = this.data
    this.setData({ attributesOpen: false, calendar: calendarModel(this._dates || [], endpoint === 'start' ? startDate : endDate, endpoint === 'start' ? endDate : startDate, endpoint) })
  },
  closeCalendar() { this.setData({ calendar: null }) },
  closePopovers() { this.setData({ calendar: null, attributesOpen: false }) },
  keepPopoverOpen() {},
  changeCalendarMonth(event) {
    const calendar = this.data.calendar, { month } = dataset(event)
    if (!calendar || !month || (month !== calendar.previous && month !== calendar.next)) return
    const { startDate, endDate } = this.data, start = calendar.endpoint === 'start'
    this.setData({ calendar: calendarModel(this._dates, start ? startDate : endDate, start ? endDate : startDate, calendar.endpoint, month) })
  },
  selectDate(event) {
    const calendar = this.data.calendar, { date } = dataset(event)
    if (!calendar?.days.some(day => day.date === date && day.selectable)) return
    const { startDate, endDate } = this.data
    this._range = calendar.endpoint === 'start' ? { startDate: date, endDate } : { startDate, endDate: date }
    this.setData({ ...this._range, calendar: null })
    return this.load()
  },
  changeView(event) {
    const { view } = dataset(event)
    if (!['power','bonus'].includes(view) || view === this.data.view) return
    this.setData({ view, calendar: null, attributesOpen: false })
    if (!this._range || this.data.error) return this.load(view === 'bonus')
    this.present()
    if (view === 'bonus') return this.loadPreferences()
  },
  changePowerMode(event) {
    const { mode } = dataset(event)
    if (!['percent','power'].includes(mode) || mode === this.data.powerMode) return
    const { sort } = this._section.power
    if (sort.key === 'powerDelta' || sort.key === 'powerDeltaPercent') this._section.power.sort = { ...sort, key: modeKey(mode) }
    this.setData({ powerMode: mode }, () => this.present())
  },
  changeSort(event) {
    const { key } = dataset(event), state = this._section[this.data.view]
    if (!this.data.columns.some(column => column.sortKey === key && column.key !== 'name')) return
    const current = state.sort
    state.sort = current.key !== key ? { key, direction: 'asc' } : current.direction === 'asc' ? { key, direction: 'desc' } : EMPTY_SORT
    this.present()
  },
  changeLimit(event) {
    const limit = Number(dataset(event).limit)
    if (!LIMITS.some(item => item.value === limit)) return
    this._section[this.data.view].limit = limit
    this.present()
  },
  async loadPreferences(identity) {
    const cached = preferenceOwner(identity || auth.readStoredIdentity())
    if (sameOwner(this._owner, cached) && ['saving', 'save-error'].includes(this.data.preferenceStatus)) return
    const revision = ++this._preferenceRevision
    this.setData({ preferenceStatus: 'loading' })
    if (!sameOwner(this._owner, cached)) this.resetPreferences()
    try {
      const owner = preferenceOwner(identity || await auth.ensureLogin())
      if (revision !== this._preferenceRevision) return
      if (!owner) throw new Error('登录账号不可用')
      await pendingSaves.get(ownerKey(owner))?.catch(() => {})
      if (revision !== this._preferenceRevision) return
      const response = await api.get(PREFERENCES)
      if (revision !== this._preferenceRevision) return
      if (!sameOwner(owner, response) || !sameOwner(owner, preferenceOwner(auth.readStoredIdentity()))) throw new Error('登录账号已变化')
      const keys = response.columns === null ? DEFAULT_KEYS : response.columns
      if (!Array.isArray(keys) || !keys.every(key => ATTRIBUTES_BY_KEY.has(key))) throw new Error('无效的属性设置')
      this._owner = owner
      this._shown = new Set(keys)
      if (!this._shown.has(this._section.bonus.sort.key)) this._section.bonus.sort = EMPTY_SORT
      this.setData({ preferenceStatus: 'ready' })
      if (!this.data.loading) this.present()
    } catch {
      if (revision !== this._preferenceRevision) return
      this.resetPreferences()
      this.setData({ preferenceStatus: 'load-error', attributesOpen: false })
    }
  },
  resetPreferences() {
    this._owner = null
    this._shown = new Set(DEFAULT_KEYS)
    this._section.bonus.sort = EMPTY_SORT
    if (!this.data.loading) this.present()
  },
  async savePreferences() {
    const owner = this._owner
    if (!owner || !sameOwner(owner, preferenceOwner(auth.readStoredIdentity()))) return this.loadPreferences()
    const revision = ++this._preferenceRevision
    const columns = ATTRIBUTES.filter(column => this._shown.has(column.key)).map(column => column.key)
    const key = ownerKey(owner)
    this.setData({ preferenceStatus: 'saving' })
    // Serialise per owner and coalesce intermediate clicks while an earlier write is in flight.
    const previous = pendingSaves.get(key) || Promise.resolve()
    const pending = previous.catch(() => {}).then(async () => {
      if (pendingSaves.get(key) !== pending) return
      if (!sameOwner(owner, preferenceOwner(auth.readStoredIdentity()))) throw new Error('登录账号已变化')
      const response = await api.post(PREFERENCES, { ...owner, columns })
      if (!sameOwner(owner, response)) throw new Error('登录账号已变化')
    })
    pendingSaves.set(key, pending)
    try {
      await pending
      if (revision === this._preferenceRevision) this.setData({ preferenceStatus: 'ready' })
    } catch (error) {
      if (revision !== this._preferenceRevision) return
      if ([401, 403, 409].includes(error?.response?.status) || !sameOwner(owner, preferenceOwner(auth.readStoredIdentity()))) {
        this.resetPreferences()
        this.setData({ preferenceStatus: 'load-error', attributesOpen: false })
      } else this.setData({ preferenceStatus: 'save-error', attributesOpen: false })
    } finally {
      if (pendingSaves.get(key) === pending) pendingSaves.delete(key)
    }
  },
  retryPreferences() {
    return this.data.preferenceStatus === 'save-error' ? this.savePreferences() : this.loadPreferences()
  },
  toggleAttributePicker() { this.setData({ attributesOpen: !this.data.attributesOpen, calendar: null }) },
  toggleAttribute(event) {
    const { key } = dataset(event)
    if (this.data.view !== 'bonus' || !this._owner || !ATTRIBUTES_BY_KEY.has(key) || this.data.preferenceStatus === 'loading') return
    if (this._shown.has(key)) {
      this._shown.delete(key)
      if (this._section.bonus.sort.key === key) this._section.bonus.sort = EMPTY_SORT
    } else this._shown.add(key)
    this.present()
    return this.savePreferences()
  },
  backToGuild() {
    if (this.data.fromDetail) {
      wx.navigateBack({ delta: 1 })
      return
    }
    const user = auth.readStoredIdentity()?.siteUser
    if (Number(user?.region_id) > 0 && user?.union_id) {
      wx.redirectTo({ url: `/pages/guild-detail/index?regionId=${encodeURIComponent(user.region_id)}&unionId=${encodeURIComponent(user.union_id)}` })
    } else wx.switchTab({ url: '/pages/profile/index' })
  },
})
