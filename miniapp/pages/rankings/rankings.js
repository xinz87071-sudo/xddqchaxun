const api = require('../../services/api')
const auth = require('../../services/auth')
const theme = require('../../services/theme')

const BOARDS = [
  { key: 'alliance_power', label: '妖盟战力榜' },
  { key: 'alliance_avg_bonus', label: '妖盟平均增减和榜' },
  { key: 'alliance_avg_level', label: '妖盟平均等级榜' },
  { key: 'leader_power', label: '成员战力榜' },
  { key: 'leader_bonus', label: '成员增减榜' },
]
const SORTS = [
  { key: 'sum', label: '增减和' },
  { key: 'buff', label: '平均增' },
  { key: 'reduction', label: '平均减' },
]
const TRIMS = [0, 1, 2, 5]
const REALMS = [
  { key: 'void-refining', label: '炼虚', min: 156, max: 235 },
  { key: 'body-integration', label: '合体', min: 236, max: 335 },
  { key: 'mahayana', label: '大乘', min: 336, max: 455 },
  { key: 'true-immortal', label: '真仙', min: 456, max: 595 },
  { key: 'heaven-immortal', label: '天仙', min: 596, max: 755 },
  { key: 'mystic-immortal', label: '玄仙', min: 756, max: 935 },
  { key: 'golden-immortal', label: '金仙', min: 936, max: 1200 },
  { key: 'immortal-lord', label: '仙君', min: 1201, max: 1500 },
  { key: 'immortal-king', label: '仙王', min: 1501, max: 1800 },
  { key: 'immortal-emperor', label: '仙帝', min: 1801, max: 2099 },
]

function formatPower(value) {
  if (value == null || value === '') return '—'
  const original = String(value)
  const numeric = original.replace(/,/g, '')
  if (!/^\d+$/.test(numeric)) return original.replace(/兆/g, '万亿')
  try {
    const number = BigInt(numeric)
    const units = [[10000000000000000n, '京'], [1000000000000n, '万亿'], [100000000n, '亿'], [10000n, '万']]
    for (const [divisor, unit] of units) {
      if (number >= divisor) {
        const whole = number / divisor
        const fraction = Number((number % divisor) * 100n / divisor)
        const fractionText = String(fraction).padStart(2, '0').replace(/0+$/, '')
        return `${whole}${fractionText ? `.${fractionText}` : ''}${unit}`
      }
    }
    return String(number)
  } catch {
    return original.replace(/兆/g, '万亿')
  }
}

function formatPercent(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return '—'
  return `${(number / 10).toLocaleString('zh-CN', { maximumFractionDigits: 1 })}%`
}

function formatDate(value) {
  if (!value) return '—'
  const text = String(value).replace('T', ' ')
  return text.length >= 16 ? text.slice(0, 16) : text
}

function tagStyle(tag) {
  if (!tag || !tag.color) return ''
  const color = String(tag.color)
  return `color:${color};border-color:${color};background-color:${color}1c;`
}

function normalizeRow(row, index) {
  const tag = row.allianceTag || null
  const isMemberBoard = row.board === 'leader_power' || row.board === 'leader_bonus'
  return {
    ...row,
    rowKey: `${row.board || 'ranking'}-${row.regionId}-${row.unionId}-${row.playerId || index}`,
    rankLabel: index + 1,
    isMemberBoard,
    displayName: isMemberBoard ? row.playerName : row.allianceName,
    subline: isMemberBoard
      ? `${row.allianceName || '—'} · ${row.regionName || '—'}${row.roleLevel ? ` · Lv.${row.roleLevel}` : ''}`
      : `${row.regionName || '—'} · ${row.memberCount || 0} 人`,
    recordedAtText: formatDate(row.recordedAt),
    powerText: formatPower(row.totalPower || row.power),
    tagName: tag?.name || '',
    tagStyle: tagStyle(tag),
    hasTag: Boolean(tag?.name),
    avgBonusSumText: formatPercent(row.avgBonusSum),
    avgDamageBuffText: formatPercent(row.avgDamageBuff),
    avgDamageReductionText: formatPercent(row.avgDamageReduction),
    avgLevelText: Number.isFinite(Number(row.avgLevel)) ? Number(row.avgLevel).toFixed(1) : '—',
    maxLevelText: Number.isFinite(Number(row.maxLevel)) ? String(Math.round(Number(row.maxLevel))) : '—',
    damageBuffText: formatPercent(row.damageBuff),
    damageReductionText: formatPercent(row.damageReduction),
    bonusSumText: formatPercent(row.bonusSum),
    showAvgBonus: row.board === 'alliance_avg_bonus',
    showAvgLevel: row.board === 'alliance_avg_level',
    showLeaderBonus: row.board === 'leader_bonus',
    primaryMetric: row.board === 'alliance_power' || row.board === 'leader_power'
      ? formatPower(row.totalPower || row.power)
      : row.board === 'alliance_avg_bonus'
        ? formatPercent(row.avgBonusSum)
        : row.board === 'alliance_avg_level'
          ? `Lv.${Number(row.avgLevel).toFixed(1)}`
          : formatPercent(row.bonusSum),
  }
}

function boardLabel(key) {
  return BOARDS.find((board) => board.key === key)?.label || BOARDS[0].label
}

Page({
  data: {
    loading: true,
    rows: [],
    error: '',
    board: 'alliance_power',
    boardLabel: boardLabel('alliance_power'),
    boards: BOARDS,
    visibleBoards: [BOARDS[0]],
    memberAccess: false,
    limited: true,
    subtitleText: '游客可查看妖盟战力榜前十。',
    hasRecordedAt: false,
    recordedAtText: '',
    allianceTags: [],
    selectedAlliance: 'all',
    selectedAllianceLabel: '全部',
    allianceFilterOpen: false,
    realms: REALMS,
    selectedRealm: 'all',
    selectedRealmLabel: '全部',
    realmFilterOpen: false,
    sorts: SORTS,
    sort: 'sum',
    trim: 0,
    trims: TRIMS,
    theme: 'light',
  },

  onShow() {
    theme.syncPage(this)
    this.load()
  },

  async load() {
    const { board, selectedAlliance, selectedRealm, sort, trim } = this.data
    this.setData({ loading: true, error: '' })
    try {
      await auth.ensureLogin().catch(() => null)
      const params = [`board=${encodeURIComponent(board)}`, `sort=${encodeURIComponent(sort)}`, `trim=${encodeURIComponent(trim)}`]
      if (selectedAlliance !== 'all') params.push(`alliance=${encodeURIComponent(selectedAlliance)}`)
      if ((board === 'leader_power' || board === 'leader_bonus') && selectedRealm !== 'all') params.push(`realm=${encodeURIComponent(selectedRealm)}`)
      const result = await api.get(`/api/mini/data/rankings?${params.join('&')}`)
      const tags = Array.isArray(result.allianceTags) ? result.allianceTags : []
      const selectedTag = result.selectedAllianceTag || selectedAlliance || 'all'
      const selectedRealmKey = result.selectedRealm || selectedRealm || 'all'
      const hasMemberAccess = result.limited === false
      const selectedAllianceName = selectedTag === 'all'
        ? '全部'
        : selectedTag === 'none'
          ? '无联盟'
          : tags.find((tag) => tag.key === selectedTag)?.name || '全部'
      this.setData({
        loading: false,
        rows: (result.rows || []).map(normalizeRow),
        limited: result.limited !== false,
        memberAccess: hasMemberAccess,
        subtitleText: result.limited === false ? '完整榜单、联盟标签和成员筛选。' : '游客可查看妖盟战力榜前十。',
        allianceTags: tags.map((tag) => ({ ...tag, tagStyle: tagStyle(tag), optionClass: selectedTag === tag.key ? 'ranking-filter-option ranking-filter-option--active' : 'ranking-filter-option', summary: tag.minSid != null && tag.maxSid != null ? `${tag.minSid}-${tag.maxSid}山头 · ${tag.count}盟` : `${tag.count}盟` })),
        selectedAlliance: selectedTag,
        selectedAllianceLabel: selectedAllianceName,
        allAllianceClass: selectedTag === 'all' ? 'ranking-filter-option ranking-filter-option--active' : 'ranking-filter-option',
        noneAllianceClass: selectedTag === 'none' ? 'ranking-filter-option ranking-filter-option--active' : 'ranking-filter-option',
        selectedRealm: selectedRealmKey,
        selectedRealmLabel: selectedRealmKey === 'all' ? '全部' : REALMS.find((realm) => realm.key === selectedRealmKey)?.label || '全部',
        realms: REALMS.map((realm) => ({ ...realm, optionClass: selectedRealmKey === realm.key ? 'ranking-filter-option ranking-filter-option--active' : 'ranking-filter-option' })),
        allRealmClass: selectedRealmKey === 'all' ? 'ranking-filter-option ranking-filter-option--active' : 'ranking-filter-option',
        showRealmFilter: hasMemberAccess && (board === 'leader_power' || board === 'leader_bonus'),
        showBonusSort: hasMemberAccess && board === 'alliance_avg_bonus',
        showTrimControls: hasMemberAccess && (board === 'alliance_avg_bonus' || board === 'alliance_avg_level'),
        sorts: SORTS.map((item) => ({ ...item, optionClass: sort === item.key ? 'ranking-option ranking-option--active' : 'ranking-option' })),
        trims: TRIMS.map((value) => ({ value, label: value === 0 ? '完整' : `去±${value}`, optionClass: trim === value ? 'ranking-option ranking-option--active' : 'ranking-option' })),
        boardLabel: boardLabel(result.board || board),
        recordedAtText: formatDate(result.rows?.[0]?.recordedAt),
        hasRecordedAt: Boolean(result.rows?.[0]?.recordedAt),
        boards: BOARDS.map((item) => ({ ...item, tabClass: `${item.key === board ? 'ranking-tab ranking-tab--active' : 'ranking-tab'}${!hasMemberAccess && item.key !== 'alliance_power' ? ' ranking-tab--locked' : ''}` })),
        visibleBoards: (hasMemberAccess ? BOARDS : [BOARDS[0]]).map((item) => ({ ...item, tabClass: item.key === board ? 'ranking-tab ranking-tab--active' : 'ranking-tab' })),
      })
    } catch (error) {
      this.setData({ loading: false, error: '暂无可展示内容', rows: [] })
    }
  },

  selectBoard(event) {
    const board = event.currentTarget.dataset.board || 'alliance_power'
    if (!this.data.memberAccess && board !== 'alliance_power') return
    this.setData({ board, boardLabel: boardLabel(board), selectedRealm: 'all', selectedRealmLabel: '全部', allianceFilterOpen: false, realmFilterOpen: false }, () => this.load())
  },

  toggleAllianceFilter() {
    if (!this.data.memberAccess) return
    this.setData({ allianceFilterOpen: !this.data.allianceFilterOpen, realmFilterOpen: false })
  },

  selectAlliance(event) {
    const alliance = event.currentTarget.dataset.alliance || 'all'
    this.setData({ selectedAlliance: alliance, selectedAllianceLabel: this.labelForAlliance(alliance), allianceFilterOpen: false }, () => this.load())
  },

  labelForAlliance(key) {
    if (key === 'all') return '全部'
    if (key === 'none') return '无联盟'
    return this.data.allianceTags.find((tag) => tag.key === key)?.name || '全部'
  },

  toggleRealmFilter() {
    if (!this.data.memberAccess) return
    this.setData({ realmFilterOpen: !this.data.realmFilterOpen, allianceFilterOpen: false })
  },

  selectRealm(event) {
    const realm = event.currentTarget.dataset.realm || 'all'
    this.setData({ selectedRealm: realm, selectedRealmLabel: realm === 'all' ? '全部' : (REALMS.find((item) => item.key === realm)?.label || '全部'), realmFilterOpen: false }, () => this.load())
  },

  selectSort(event) {
    this.setData({ sort: event.currentTarget.dataset.sort || 'sum' }, () => this.load())
  },

  selectTrim(event) {
    this.setData({ trim: Number(event.currentTarget.dataset.trim || 0) }, () => this.load())
  },

  retry() {
    this.load()
  },
})
