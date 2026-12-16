const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatAttrPercent, formatRawAttributeValue, formatNumber, formatPower } = require('../../services/format')
const theme = require('../../services/theme')
const share = require('../../services/share')
const {
  buildMountainRangePresentation,
  clampMountainRange,
  commitMountainRangeDraft,
  normalizeMountainCatalog,
  updateMountainRange,
} = require('../../services/mountainRange')

const BOARDS = [
  { key: 'alliance_power', label: '妖盟战力榜' },
  { key: 'alliance_avg_bonus', label: '妖盟平均属性榜' },
  { key: 'alliance_avg_bonus_growth', label: '妖盟平均属性增幅榜' },
  { key: 'alliance_avg_level', label: '妖盟平均等级榜' },
  { key: 'leader_power', label: '成员战力榜' },
  { key: 'leader_bonus', label: '成员属性榜' },
]
const SORTS = [
  { key: 'sum', label: '增减和' },
  { key: 'buff', label: '平均增' },
  { key: 'reduction', label: '平均减' },
]
const GROWTH_DAY_OPTIONS = [1, 7, 14, 30, 60]
const DEFAULT_GROWTH_DAYS = 30
const PAIRED_ATTRIBUTE_MODES = [
  { key: 'damage', kind: 'paired', label: '增减', first: '增伤', second: '减伤', sum: '增减合计', unit: '%' },
  { key: 'heal', kind: 'paired', label: '强弱疗', first: '强疗', second: '弱疗', sum: '强弱疗合计', unit: '%' },
  { key: 'spirit', kind: 'paired', label: '强弱灵', first: '强灵', second: '弱灵', sum: '强弱灵合计', unit: '%' },
  { key: 'parry', kind: 'paired', label: '格挡/抗格挡', first: '格挡', second: '抗格挡', sum: '格挡抗格挡合计', unit: '' },
  { key: 'armor', kind: 'paired', label: '破甲/抗破甲', first: '破甲', second: '抗破甲', sum: '破甲抗破甲合计', unit: '' },
]
const { EXTRA_ATTRIBUTES: EXTRA_ATTRIBUTE_DEFS, EXTRA_ATTRIBUTE_GROUPS } = require('../../services/extraAttributes')
const EXTRA_ATTRIBUTE_MODES = EXTRA_ATTRIBUTE_DEFS.map(attr => ({
  ...attr, kind: 'extra', unit: attr.format === 'percent' ? '%' : '',
}))
const ATTRIBUTE_MODES = [
  ...PAIRED_ATTRIBUTE_MODES,
  { key: 'universe', kind: 'scalar', label: '小世界', unit: '级' },
  { key: 'spinal', kind: 'scalar', label: '神脊', unit: '阶' },
  ...EXTRA_ATTRIBUTE_MODES,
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
  { key: 'immortal-venerable', label: '仙尊', min: 2100, max: 2550 },
  { key: 'half-god', label: '半神', min: 2551, max: 3000 },
  { key: 'divine-lord', label: '神君', min: 3001, max: 3500 },
  { key: 'divine-venerable', label: '神尊', min: 3501, max: Infinity },
]

function realmRangeText(realm) {
  return realm.max === Infinity ? `Lv.${realm.min}+` : `Lv.${realm.min}-${realm.max}`
}

function normalizeSelectedRealmKey(value) {
  return value === 'all' || REALMS.some((realm) => realm.key === value) ? value : 'all'
}

function tagStyle(tag) {
  if (!tag || !tag.color) return ''
  const color = String(tag.color)
  return `--tag-color:${color};border-color:${color};background-color:${color}1c;`
}

function normalizeAlliances(values) {
  const keys = [...new Set(values.filter(value => value.length > 0))].sort()
  return !keys.length || keys.includes('all') ? ['all'] : keys
}

function primaryAttributeValue(first, second, sum, sort) {
  if (sort === 'buff') return first
  if (sort === 'reduction') return second
  return sum
}

function attributeModesForBoard(board) {
  if (board === 'leader_bonus' || board === 'alliance_avg_bonus_growth') return ATTRIBUTE_MODES
  if (board === 'alliance_avg_bonus') return [...PAIRED_ATTRIBUTE_MODES, ...EXTRA_ATTRIBUTE_MODES]
  return PAIRED_ATTRIBUTE_MODES
}

function formatExtraRankingValue(value, format) {
  if (value == null || value === '') return '—'
  return format === 'percent' ? formatAttrPercent(value) : formatRawAttributeValue(value)
}

function formatGrowthPercent(value) {
  // Raw percentages are x10. Shift the decimal point without rounding the signed mean.
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(String(value ?? '').trim())
  if (!match) return '—'
  const digits = match[2].replace(/^0+(?=\d)/, '')
  const whole = (digits.slice(0, -1) || '0')
  const fraction = (digits.slice(-1) + (match[3] || '')).replace(/0+$/, '')
  const sign = match[1] === '-' && (whole !== '0' || fraction) ? '-' : ''
  return sign + whole + (fraction ? '.' + fraction : '') + '%'
}

function hasNonZeroMagnitude(value) {
  const text = String(value == null ? '' : value).trim()
  return text !== '' && !/^[+-]?0+(?:\.0+)?$/.test(text)
}

function withGrowthSign(formatted, value) {
  if (formatted === '—') return formatted
  const text = String(value == null ? '' : value).trim()
  return hasNonZeroMagnitude(value) && !text.startsWith('-') ? `+${formatted}` : formatted
}

function formatGrowthPaired(value, unit) {
  const formatted = unit === '%' ? formatGrowthPercent(value) : formatRawAttributeValue(value)
  return withGrowthSign(formatted, value)
}

function formatGrowthExtra(value, format) {
  const formatted = format === 'percent' ? formatGrowthPercent(value) : formatRawAttributeValue(value)
  return withGrowthSign(formatted, value)
}

function formatGrowthScalar(value, unit) {
  if (value == null || value === '') return '—'
  return withGrowthSign(`${formatRawAttributeValue(value)}${unit}`, value)
}

function growthDayOptions(days) {
  return GROWTH_DAY_OPTIONS.map((value, index) => ({
    value,
    label: `近${value}日`,
    optionClass: optionClass(days === value, GROWTH_DAY_OPTIONS.length % 2 === 1 && index === GROWTH_DAY_OPTIONS.length - 1),
  }))
}

function normalizeRow(row, index, sort = 'sum') {
  const tag = row.allianceTag || null
  const isMemberBoard = row.board === 'leader_power' || row.board === 'leader_bonus'
  const labels = ATTRIBUTE_MODES.find(mode => mode.key === row.attributeMode) || ATTRIBUTE_MODES[0]
  const isGrowthBoard = row.board === 'alliance_avg_bonus_growth'
  const isExtra = labels.kind === 'extra'
  const isScalar = labels.kind === 'scalar' || isExtra
  const isGrowthPaired = isGrowthBoard && labels.kind === 'paired'
  const isGrowthScalar = isGrowthBoard && isScalar
  const useLegacyDamageValues = labels.key === 'damage'
  const first = row.attributeFirst ?? (useLegacyDamageValues ? (isMemberBoard ? row.damageBuff : row.avgDamageBuff) : null)
  const second = row.attributeSecond ?? (useLegacyDamageValues ? (isMemberBoard ? row.damageReduction : row.avgDamageReduction) : null)
  const sum = row.attributeSum ?? (useLegacyDamageValues ? (isMemberBoard ? row.bonusSum : row.avgBonusSum) : null)
  const formatAttributeValue = labels.unit === '%' ? formatAttrPercent : formatRawAttributeValue
  const scalarText = row.attributeValue == null
    ? '—'
    : isExtra
      ? formatExtraRankingValue(row.attributeValue, labels.format)
      : `${formatNumber(row.attributeValue)}${labels.unit || ''}`
  const growthDays = Number(row.growthDays) > 0 ? Number(row.growthDays) : DEFAULT_GROWTH_DAYS
  const growthSelected = row.attributeValue != null
    ? row.attributeValue
    : primaryAttributeValue(first, second, sum, sort)
  const growthPrimaryText = isGrowthPaired
    ? formatGrowthPaired(growthSelected, labels.unit)
    : isExtra
      ? formatGrowthExtra(growthSelected, labels.format)
      : formatGrowthScalar(growthSelected, labels.unit)
  return {
    ...row,
    rowKey: `${row.board || 'ranking'}-${row.regionId}-${row.unionId}-${row.playerId || index}`,
    rankLabel: index + 1,
    rankClass: index < 3 ? 'ranking-row__rank--top' : '',
    isMemberBoard,
    isScalar,
    scalarLabel: isScalar ? labels.label : '',
    scalarText,
    firstLabel: isScalar ? '' : `${isMemberBoard ? '' : '平均'}${labels.first}`,
    secondLabel: isScalar ? '' : `${isMemberBoard ? '' : '平均'}${labels.second}`,
    firstText: isScalar ? '—' : formatAttributeValue(first),
    secondText: isScalar ? '—' : formatAttributeValue(second),
    nameClass: isMemberBoard ? 'ranking-row__name--member' : 'ranking-row__name--guild',
    displayName: isMemberBoard ? row.playerName : row.allianceName,
    subline: isMemberBoard
      ? `${row.allianceName || '—'} · ${row.regionName || '—'}${row.roleLevel ? ` · Lv.${row.roleLevel}` : ''}`
      : `${row.regionName || '—'} · ${formatNumber(row.memberCount || 0)} 人`,
    powerText: formatPower(row.totalPower || row.power),
    tagName: tag?.name || '',
    tagStyle: tagStyle(tag),
    hasTag: Boolean(tag?.name),
    avgBonusSumText: formatAttrPercent(row.avgBonusSum),
    avgDamageBuffText: formatAttrPercent(row.avgDamageBuff),
    avgDamageReductionText: formatAttrPercent(row.avgDamageReduction),
    avgLevelText: Number.isFinite(Number(row.avgLevel)) ? Number(row.avgLevel).toFixed(1) : '—',
    maxLevelText: Number.isFinite(Number(row.maxLevel)) ? String(Math.round(Number(row.maxLevel))) : '—',
    damageBuffText: formatAttrPercent(row.damageBuff),
    damageReductionText: formatAttrPercent(row.damageReduction),
    bonusSumText: formatAttrPercent(row.bonusSum),
    showAvgBonus: row.board === 'alliance_avg_bonus' && labels.kind === 'paired',
    showAvgExtra: row.board === 'alliance_avg_bonus' && isExtra,
    showAvgLevel: row.board === 'alliance_avg_level',
    showLeaderBonus: row.board === 'leader_bonus' && labels.kind === 'paired',
    showLeaderScalar: row.board === 'leader_bonus' && isScalar,
    showGrowthPaired: isGrowthPaired,
    showGrowthScalar: isGrowthScalar,
    growthFirstLabel: `近${growthDays}日 平均${labels.first}增幅`,
    growthFirstText: formatGrowthPaired(first, labels.unit),
    growthSecondLabel: `平均${labels.second}增幅`,
    growthSecondText: formatGrowthPaired(second, labels.unit),
    growthScalarLabel: `近${growthDays}日 平均${labels.label}增幅`,
    primaryMetric: isGrowthPaired || isGrowthScalar
      ? growthPrimaryText
      : isScalar
      ? scalarText
      : row.board === 'alliance_power' || row.board === 'leader_power'
      ? formatPower(row.totalPower || row.power)
      : row.board === 'alliance_avg_bonus'
        ? formatAttributeValue(primaryAttributeValue(first, second, sum, sort))
        : row.board === 'alliance_avg_level'
          ? `Lv.${Number(row.avgLevel).toFixed(1)}`
          : formatAttributeValue(primaryAttributeValue(first, second, sum, sort)),
  }
}

function boardLabel(key) {
  return BOARDS.find((board) => board.key === key)?.label || BOARDS[0].label
}

function optionClass(active, wide) {
  return `ranking-option${active ? ' ranking-option--active' : ''}${wide ? ' ranking-option--wide' : ''}`
}

function filterOptionClass(active, wide) {
  return `ranking-filter-option${active ? ' ranking-filter-option--active' : ''}${wide ? ' ranking-filter-option--wide' : ''}`
}

function visibleBoardTabs(hasMemberAccess, selectedBoard) {
  const boards = hasMemberAccess ? BOARDS : [BOARDS[0]]
  return boards.map((item, index) => ({
    ...item,
    tabClass: `ranking-tab${item.key === selectedBoard ? ' ranking-tab--active' : ''}${boards.length % 2 === 1 && index === boards.length - 1 ? ' ranking-tab--wide' : ''}`,
  }))
}

Page({
  data: {
    loading: true,
    rows: [],
    error: '',
    board: 'alliance_power',
    boardLabel: boardLabel('alliance_power'),
    boards: BOARDS,
    visibleBoards: visibleBoardTabs(false, 'alliance_power'),
    memberAccess: false,
    limited: true,
    mountains: null,
    rangeMin: 1,
    rangeMax: 1,
    rangeMinDraft: '1',
    rangeMaxDraft: '1',
    rangeMinName: '',
    rangeMaxName: '',
    rangeFillStyle: '',
    rangeMinThumbStyle: '',
    rangeMaxThumbStyle: '',
    allianceTags: [],
    selectedAlliance: 'all',
    selectedAlliances: ['all'],
    draftAlliances: ['all'],
    selectedAllianceLabel: '全部',
    allianceFilterOpen: false,
    realms: REALMS.map((realm) => ({ ...realm, rangeText: realmRangeText(realm) })),
    selectedRealm: 'all',
    selectedRealmLabel: '全部',
    realmFilterOpen: false,
    sorts: SORTS,
    sort: 'sum',
    direction: 'desc',
    attributeMode: 'damage',
    attributeModes: ATTRIBUTE_MODES,
    visibleAttributeModes: PAIRED_ATTRIBUTE_MODES,
    showPairedSort: false,
    trim: 0,
    trims: TRIMS,
    growthDays: DEFAULT_GROWTH_DAYS,
    growthDayOptions: growthDayOptions(DEFAULT_GROWTH_DAYS),
    theme: 'light',
  },

  onShareAppMessage() {
    return share.createShareMessage()
  },

  onShow() {
    this._pointsVisit = api.newVisit?.()
    theme.syncPage(this)
    this.load()
  },

  async load() {
    const { board, selectedAlliances, selectedRealm, sort, trim, mountains, rangeMin, rangeMax, growthDays: rawGrowthDays } = this.data
    const growthDays = GROWTH_DAY_OPTIONS.includes(Number(rawGrowthDays)) ? Number(rawGrowthDays) : DEFAULT_GROWTH_DAYS
    const isGrowthBoard = board === 'alliance_avg_bonus_growth'
    const memberAccessForRequest = this.data.memberAccess === true
    const requestedAttributeMode = this.data.attributeMode
    const allowedAttributeModes = attributeModesForBoard(board)
    const attributeMode = allowedAttributeModes.some(item => item.key === requestedAttributeMode)
      ? requestedAttributeMode
      : 'damage'
    const direction = 'desc'
    const version = this.loadVersion = (this.loadVersion || 0) + 1
    this.setData({ loading: true, error: '', direction: 'desc' })
    try {
      await auth.ensureLogin().catch(() => null)
      const params = [`board=${encodeURIComponent(board)}`, `sort=${encodeURIComponent(sort)}`, `trim=${encodeURIComponent(trim)}`]
      params.push(`attribute=${encodeURIComponent(attributeMode)}`, `direction=${encodeURIComponent(direction)}`)
      if (isGrowthBoard) params.push(`days=${encodeURIComponent(growthDays)}`)
      for (const key of normalizeAlliances(selectedAlliances)) params.push(`alliance=${encodeURIComponent(key)}`)
      if ((board === 'leader_power' || board === 'leader_bonus') && selectedRealm !== 'all') params.push(`realm=${encodeURIComponent(selectedRealm)}`)
      // Keep the miniapp's existing membership boundary: anonymous/limited
      // ranking requests never opt into a larger result set through range args.
      if (memberAccessForRequest && mountains) {
        params.push(`min_sid=${encodeURIComponent(rangeMin)}`, `max_sid=${encodeURIComponent(rangeMax)}`)
      }
      const path = `/api/mini/data/rankings?${params.join('&')}`
      const result = await (this._pointsVisit ? api.get(path, { visit: this._pointsVisit }) : api.get(path))
      if (version !== this.loadVersion) return
      const labels = ATTRIBUTE_MODES.find(mode => mode.key === attributeMode) || ATTRIBUTE_MODES[0]
      const average = board === 'alliance_avg_bonus' || isGrowthBoard
      const resolvedSort = SORTS.some(item => item.key === result.sort) ? result.sort : sort
      const pairedLabels = labels.kind === 'paired' ? labels : PAIRED_ATTRIBUTE_MODES[0]
      const growthSuffix = isGrowthBoard ? '增幅' : ''
      const sortLabels = [
        `${pairedLabels.sum}${growthSuffix}`,
        `${average ? '平均' : ''}${pairedLabels.first}${growthSuffix}`,
        `${average ? '平均' : ''}${pairedLabels.second}${growthSuffix}`,
      ]
      const tags = Array.isArray(result.allianceTags) ? result.allianceTags : []
      const selectedTags = result.limited === true ? ['all'] : normalizeAlliances(result.selectedAllianceTags || (result.selectedAllianceTag ? [result.selectedAllianceTag] : selectedAlliances))
      const selectedTag = selectedTags[0]
      // Keep the user's request as the UI source of truth. Older API responses
      // may echo `all` even when a valid realm query was applied, which used to
      // make the picker jump back to 全部 after every reload.
      const selectedRealmKey = normalizeSelectedRealmKey(selectedRealm)
      const hasMemberAccess = result.limited === false
      const mountainCatalog = result.mountains
        ? normalizeMountainCatalog(result.mountains)
        : mountains
      let mountainRange = mountainCatalog
        ? { minSid: mountainCatalog.minSid, maxSid: mountainCatalog.maxSid }
        : { minSid: 1, maxSid: 1 }
      if (hasMemberAccess && mountainCatalog) {
        if (memberAccessForRequest && mountains) {
          const previousWasFull = rangeMin === mountains.minSid && rangeMax === mountains.maxSid
          mountainRange = previousWasFull
            ? { minSid: mountainCatalog.minSid, maxSid: mountainCatalog.maxSid }
            : clampMountainRange({ minSid: rangeMin, maxSid: rangeMax }, mountainCatalog)
        } else if (result.selectedMountainRange) {
          mountainRange = clampMountainRange(result.selectedMountainRange, mountainCatalog)
        }
      }
      const fullRangeExpandedSinceRequest = hasMemberAccess
        && memberAccessForRequest
        && mountains
        && rangeMin === mountains.minSid
        && rangeMax === mountains.maxSid
        && (mountainCatalog.minSid < rangeMin || mountainCatalog.maxSid > rangeMax)
      const allianceOptionCount = tags.length + 2
      const realmOptionCount = REALMS.length + 1
      const selectedAllianceName = selectedTags.length > 1
        ? `已选 ${selectedTags.length} ${selectedTags.includes('none') ? '项' : '个联盟'}`
        : selectedTag === 'all'
        ? '全部'
        : selectedTag === 'none'
          ? '无联盟'
          : tags.find((tag) => tag.key === selectedTag)?.name || '全部'
      this.setData({
        loading: false,
        attributeMode,
        direction: 'desc',
        sort: resolvedSort,
        rows: (result.rows || []).map((row, index) => normalizeRow({ ...row, attributeMode: row.attributeMode || result.attributeMode || attributeMode }, index, resolvedSort)),
        limited: result.limited !== false,
        memberAccess: hasMemberAccess,
        mountains: mountainCatalog,
        ...(mountainCatalog ? buildMountainRangePresentation(mountainRange, mountainCatalog) : {}),
        allianceTags: tags.map((tag, index) => ({
          ...tag,
          tagStyle: tagStyle(tag),
          optionClass: filterOptionClass(
            selectedTag === tag.key,
            allianceOptionCount % 2 === 1 && index === tags.length - 1,
          ),
          summary: tag.minSid != null && tag.maxSid != null ? `${tag.minSid}-${tag.maxSid}山头 · ${tag.count}盟` : `${tag.count}盟`,
        })),
        selectedAlliance: selectedTag,
        selectedAlliances: selectedTags,
        selectedAllianceLabel: selectedAllianceName,
        allAllianceClass: filterOptionClass(selectedTag === 'all', false),
        noneAllianceClass: filterOptionClass(selectedTag === 'none', false),
        selectedRealm: selectedRealmKey,
        selectedRealmLabel: selectedRealmKey === 'all' ? '全部' : REALMS.find((realm) => realm.key === selectedRealmKey)?.label || '全部',
        realms: REALMS.map((realm, index) => ({
          ...realm,
          rangeText: realmRangeText(realm),
          optionClass: filterOptionClass(
            selectedRealmKey === realm.key,
            realmOptionCount % 2 === 1 && index === REALMS.length - 1,
          ),
        })),
        allRealmClass: filterOptionClass(selectedRealmKey === 'all', false),
        showRealmFilter: hasMemberAccess && (board === 'leader_power' || board === 'leader_bonus'),
        showBonusSort: hasMemberAccess && (board === 'alliance_avg_bonus' || board === 'leader_bonus' || isGrowthBoard),
        showPairedSort: hasMemberAccess && (board === 'alliance_avg_bonus' || board === 'leader_bonus' || isGrowthBoard) && labels.kind === 'paired',
        showGrowthControls: hasMemberAccess && isGrowthBoard,
        growthDays,
        growthDayOptions: growthDayOptions(growthDays),
        attributeModes: ATTRIBUTE_MODES.map(mode => ({ ...mode, optionClass: optionClass(mode.key === attributeMode, false) })),
        visibleAttributeModes: allowedAttributeModes.map(mode => ({ ...mode, optionClass: optionClass(mode.key === attributeMode, false) })),
        primaryAttributeModes: allowedAttributeModes.filter(mode => mode.kind !== 'extra').map(mode => ({ ...mode, optionClass: optionClass(mode.key === attributeMode, false) })),
        extraAttributeGroups: EXTRA_ATTRIBUTE_GROUPS.map(group => ({
          ...group,
          optionClass: optionClass((labels.kind === 'extra' ? labels.group : EXTRA_ATTRIBUTE_GROUPS[0].id) === group.id, false),
        })),
        visibleExtraAttributeModes: EXTRA_ATTRIBUTE_MODES
          .filter(mode => mode.group === (labels.kind === 'extra' ? labels.group : EXTRA_ATTRIBUTE_GROUPS[0].id))
          .map(mode => ({ ...mode, optionClass: optionClass(mode.key === attributeMode, false) })),
        showTrimControls: hasMemberAccess && (board === 'alliance_avg_bonus' || board === 'alliance_avg_level' || isGrowthBoard),
        sorts: SORTS.map((item, index) => ({
          ...item,
          label: sortLabels[index] + (resolvedSort === item.key ? ' ↓' : ''),
          optionClass: optionClass(resolvedSort === item.key, SORTS.length % 2 === 1 && index === SORTS.length - 1),
        })),
        trims: TRIMS.map((value, index) => ({
          value,
          label: value === 0 ? '完整' : `去±${value}`,
          optionClass: optionClass(trim === value, TRIMS.length % 2 === 1 && index === TRIMS.length - 1),
        })),
        boardLabel: boardLabel(result.board || board),
        boards: BOARDS.map((item) => ({ ...item, tabClass: `${item.key === board ? 'ranking-tab ranking-tab--active' : 'ranking-tab'}${!hasMemberAccess && item.key !== 'alliance_power' ? ' ranking-tab--locked' : ''}` })),
        visibleBoards: visibleBoardTabs(hasMemberAccess, board),
      }, () => {
        if (fullRangeExpandedSinceRequest) {
          this.load()
          return
        }
        this.updateAllianceDraft(this.data.allianceFilterOpen ? this.data.draftAlliances : selectedTags)
        this.measureRangeTrack()
      })
    } catch (error) {
      if (version !== this.loadVersion) return
      this.setData({ loading: false, error: api.pointsError?.(error) || '暂无可展示内容', rows: [] })
    }
  },

  onUnload() { this.loadVersion = (this.loadVersion || 0) + 1 },

  onRangeInput(event) {
    const source = event.currentTarget.dataset.rangeHandle === 'max' ? 'max' : 'min'
    const key = source === 'min' ? 'rangeMinDraft' : 'rangeMaxDraft'
    this.setData({ [key]: String(event.detail.value ?? '') })
  },

  onRangeInputBlur(event) {
    this.commitRangeDraft(event.currentTarget.dataset.rangeHandle, event.detail.value)
  },

  onRangeInputConfirm(event) {
    this.commitRangeDraft(event.currentTarget.dataset.rangeHandle, event.detail.value)
  },

  commitRangeDraft(sourceValue, draftValue) {
    if (!this.data.memberAccess || !this.data.mountains) return
    const source = sourceValue === 'max' ? 'max' : 'min'
    const range = { minSid: this.data.rangeMin, maxSid: this.data.rangeMax }
    const draft = draftValue == null
      ? (source === 'min' ? this.data.rangeMinDraft : this.data.rangeMaxDraft)
      : String(draftValue)
    const result = commitMountainRangeDraft(range, this.data.mountains, source, draft)
    if (!result.changed) {
      this.setData({ [source === 'min' ? 'rangeMinDraft' : 'rangeMaxDraft']: result.draft })
      return
    }
    this.setData(buildMountainRangePresentation(result.value, this.data.mountains), () => this.load())
  },

  onRangeSliderTouch(event) {
    const touch = event.touches?.[0]
    const rect = this._rangeTrackRect
    if (!touch || !rect?.width) return
    const x = Number(touch.pageX ?? touch.clientX)
    if (!Number.isFinite(x) || !this.data.mountains) return
    const span = Math.max(1, this.data.mountains.maxSid - this.data.mountains.minSid)
    const percent = Math.min(1, Math.max(0, (x - rect.left) / rect.width))
    const minPercent = (this.data.rangeMin - this.data.mountains.minSid) / span
    const maxPercent = (this.data.rangeMax - this.data.mountains.minSid) / span
    this._rangeHandle = Math.abs(percent - minPercent) <= Math.abs(percent - maxPercent) ? 'min' : 'max'
  },

  onRangeSliderChanging(event) {
    this.setMountainRange(this._rangeHandle || 'min', event.detail.value)
  },

  onRangeSliderChanged(event) {
    this.setMountainRange(this._rangeHandle || 'min', event.detail.value, true)
  },

  setMountainRange(source, rawValue, reload = false) {
    if (!this.data.memberAccess || !this.data.mountains) return
    const current = { minSid: this.data.rangeMin, maxSid: this.data.rangeMax }
    const range = updateMountainRange(current, this.data.mountains, source === 'max' ? 'max' : 'min', rawValue)
    if (range.minSid === current.minSid && range.maxSid === current.maxSid) {
      if (reload) return this.load()
      return
    }
    this.setData(buildMountainRangePresentation(range, this.data.mountains), () => {
      if (reload) this.load()
    })
  },

  resetMountainRange() {
    if (!this.data.memberAccess || !this.data.mountains) return
    this.setData(buildMountainRangePresentation({
      minSid: this.data.mountains.minSid,
      maxSid: this.data.mountains.maxSid,
    }, this.data.mountains), () => this.load())
  },

  measureRangeTrack() {
    if (!this.data.memberAccess || !this.data.mountains || !wx.createSelectorQuery) return
    wx.createSelectorQuery().select('.ranking-range-track').boundingClientRect((rect) => {
      this._rangeTrackRect = rect || null
    }).exec()
  },

  selectAttributeMode(event) {
    const mode = event.currentTarget.dataset.mode
    if (!this.data.memberAccess || !attributeModesForBoard(this.data.board).some(item => item.key === mode)) return
    this.setData({ attributeMode: mode, sort: 'sum', direction: 'desc', rows: [] })
    return this.load()
  },

  selectExtraGroup(event) {
    if (!this.data.memberAccess) return
    const group = event.currentTarget.dataset.group
    const mode = EXTRA_ATTRIBUTE_MODES.find(item => item.group === group)
    if (!mode) return
    this.setData({ attributeMode: mode.key, sort: 'sum', direction: 'desc', rows: [] })
    return this.load()
  },

  selectBoard(event) {
    const board = event.currentTarget.dataset.board || 'alliance_power'
    if (!this.data.memberAccess && board !== 'alliance_power') return
    const attributeMode = attributeModesForBoard(board).some(item => item.key === this.data.attributeMode)
      ? this.data.attributeMode
      : 'damage'
    this.setData({ board, attributeMode, boardLabel: boardLabel(board), selectedRealm: 'all', selectedRealmLabel: '全部', allianceFilterOpen: false, realmFilterOpen: false }, () => this.load())
  },

  openLogin() {
    wx.switchTab({ url: '/pages/profile/index' })
  },

  openDetail(event) {
    const row = event.currentTarget.dataset.row || {}
    const regionId = Number(row.regionId)
    const unionId = String(row.unionId || '')
    if (!Number.isInteger(regionId) || regionId < 1 || !unionId) return
    if (row.isMemberBoard && row.playerId) {
      wx.navigateTo({ url: `/pages/member-detail/index?regionId=${encodeURIComponent(regionId)}&unionId=${encodeURIComponent(unionId)}&memberId=${encodeURIComponent(row.playerId)}` })
      return
    }
    wx.navigateTo({ url: `/pages/guild-detail/index?regionId=${encodeURIComponent(regionId)}&unionId=${encodeURIComponent(unionId)}` })
  },

  toggleAllianceFilter() {
    if (!this.data.memberAccess) return
    if (!this.data.allianceFilterOpen) this.updateAllianceDraft(this.data.selectedAlliances)
    this.setData({ allianceFilterOpen: !this.data.allianceFilterOpen, realmFilterOpen: false })
  },

  selectAlliance(event) {
    if (!this.data.memberAccess) return
    const alliance = event.currentTarget.dataset.alliance || 'all'
    const selected = this.data.draftAlliances.filter(key => key !== 'all')
    this.updateAllianceDraft(alliance === 'all' ? ['all'] : selected.includes(alliance) ? selected.filter(key => key !== alliance) : [...selected, alliance])
  },

  changeAllianceCheckboxes(event) {
    const values = event.detail.value
    const changed = values.find(key => !this.data.draftAlliances.includes(key)) || this.data.draftAlliances.find(key => !values.includes(key))
    if (changed) this.selectAlliance({ currentTarget: { dataset: { alliance: changed } } })
  },

  updateAllianceDraft(values) {
    const draft = normalizeAlliances(values)
    this.setData({
      draftAlliances: draft,
      allAllianceChecked: draft.includes('all'),
      noneAllianceChecked: draft.includes('none'),
      allAllianceClass: filterOptionClass(draft.includes('all'), false),
      noneAllianceClass: filterOptionClass(draft.includes('none'), false),
      allianceTags: this.data.allianceTags.map((tag, index) => ({ ...tag, checked: draft.includes(tag.key), optionClass: filterOptionClass(draft.includes(tag.key), this.data.allianceTags.length % 2 === 1 && index === this.data.allianceTags.length - 1) })),
    })
  },

  clearAlliances() { this.updateAllianceDraft(['all']) },

  cancelAlliances() { this.setData({ allianceFilterOpen: false }) },

  confirmAlliances() {
    if (!this.data.memberAccess) return
    this.setData({ selectedAlliances: normalizeAlliances(this.data.draftAlliances), allianceFilterOpen: false })
    return this.load()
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
    const sort = event.currentTarget.dataset.sort || 'sum'
    if (!this.data.memberAccess || !SORTS.some(item => item.key === sort)) return
    this.setData({ sort, direction: 'desc' })
    return this.load()
  },

  selectTrim(event) {
    this.setData({ trim: Number(event.currentTarget.dataset.trim || 0) }, () => this.load())
  },

  selectGrowthDays(event) {
    const days = Number(event.currentTarget.dataset.days || 0)
    if (!this.data.memberAccess || !GROWTH_DAY_OPTIONS.includes(days)) return
    this.setData({ growthDays: days, rows: [] })
    return this.load()
  },

  retry() {
    this.load()
  },
})
