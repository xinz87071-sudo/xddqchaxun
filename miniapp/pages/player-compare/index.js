const api = require('../../services/api')
const auth = require('../../services/auth')
const theme = require('../../services/theme')
const { formatPower } = require('../../services/format')
const exporter = require('../../services/mobileExport')
const { normalizeCrossRegion, buildAllianceTagFilterOptions, matchesAllianceTag, NO_ALLIANCE_TAG } = require('../../services/crossRegionCards')
const { compareDecimalValues, historyDeltaText } = require('../../services/playerCompareChart')
const { EXTRA_ATTRIBUTES } = require('../../services/extraAttributes')

const MODES = [
  { key: 'player', label: '搜玩家', hint: '输入玩家昵称' },
  { key: 'guild', label: '搜妖盟', hint: '输入妖盟名称' },
  { key: 'region', label: '按联盟选人', hint: '' },
  { key: 'mine', label: '我的妖盟', hint: '' },
]
const BASE_ATTRS = [
  ['damage_buff', 'damageBuff', '增伤', 'damage', 'percent'], ['damage_reduction', 'damageReduction', '减伤', 'damage', 'percent'],
  ['strong_spirit', 'strongSpirit', '强灵', 'spirit', 'percent'], ['weak_spirit', 'weakSpirit', '弱灵', 'spirit', 'percent'],
  ['strong_heal', 'strongHeal', '强疗', 'heal', 'percent'], ['weak_heal', 'weakHeal', '弱疗', 'heal', 'percent'],
  ['parry', 'parry', '格挡', 'parry', 'integer'], ['reduce_parry', 'reduceParry', '抗格挡', 'parry', 'integer'],
  ['breaking_armor', 'breakingArmor', '破甲', 'armor', 'integer'], ['reduce_breaking_armor', 'reduceBreakingArmor', '抗破甲', 'armor', 'integer'],
]
// 44 项适合横向比较的扩展属性（不含攻击/生命/防御/敏捷四个超大整数基础值）
const EXTRA_ATTRS = EXTRA_ATTRIBUTES
  .filter(attr => attr.group !== 'basic')
  .map(attr => [attr.key, attr.key, attr.label, attr.group, attr.format === 'percent' ? 'percent' : 'integer'])
const ATTRS = [...BASE_ATTRS, ...EXTRA_ATTRS]
const GROUPS = [
  ['common','常用属性'],['all','全部属性'],['damage','增伤 / 减伤'],['spirit','强灵 / 弱灵'],['heal','强疗 / 弱疗'],['parry','格挡'],['armor','破甲'],
  ['combat','核心增减'],['battle','战斗属性'],['resist','战斗抗性'],['ignore','无视'],['dao','道法'],['shield','护盾'],['beast','灵兽内丹'],['gameplay','玩法专属'],
  ['focus','我的关注'],
].map(([key,label]) => ({ key,label }))
const CUSTOM_GROUPS = GROUPS.filter(group => ATTRS.some(attr => attr[3] === group.key))
const COLORS = ['#155e63','#ad4537','#4c5c75','#7a6248']
const REGION_GUILD_PAGE_SIZE = 50
const REGION_MEMBER_PAGE_SIZE = 100

function safeId(value) { return /^[A-Za-z0-9._~-]{1,128}$/.test(String(value || '')) }
function guildPowerValue(value) {
  const raw = String(value ?? '').replace(/,/g, '').trim()
  return /^\d+$/.test(raw) ? BigInt(raw) : null
}
function target(regionId, unionId, memberId) {
  if (!Number.isSafeInteger(Number(regionId)) || Number(regionId) < 1 || !safeId(unionId) || (memberId != null && !safeId(memberId))) return null
  return { regionId: Number(regionId), unionId: String(unionId), memberId: memberId == null ? '' : String(memberId) }
}
function normalizePlayer(row, guild = {}) {
  const route = target(guild.regionId ?? row.regionId, guild.unionId ?? row.unionId, row.playerId ?? row.id ?? '')
  if (!route) return null
  return { ...route, key: `${route.regionId}/${route.unionId}/${route.memberId}`, name: row.name || row.role_name || '未知成员', guild: guild.name || row.unionName || '—', server: row.serverLabel || row.server_label || guild.regionName || row.regionName || '—', power: formatPower(row.latest_power ?? row.power), values: row }
}
function normalizeSnapshot(row) {
  if (row.source_kind === 'prior-day' || typeof row.recorded_at !== 'string') return null
  const date = row.recorded_at.slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  if (!ATTRS.some(attr => attributeValue(row, attr) != null)) return null
  return { date, stamp: row.recorded_at, values: row }
}
function readSnapshots(rows) {
  const distinct = new Map()
  ;(Array.isArray(rows) ? rows : []).map(normalizeSnapshot).filter(Boolean).sort((a,b) => a.stamp.localeCompare(b.stamp)).forEach(row => distinct.set(row.date,row))
  return [...distinct.values()]
}
function valueText(row, attr) {
  const text = attributeValue(row, attr)
  if (text == null) return '—'
  return attr[4] === 'percent' ? `${(Number(text) / 10).toFixed(1)}%` : text
}
function attributeValue(row, [raw, camel]) {
  let value = row?.[raw] ?? row?.[camel]
  if (value == null) {
    const extra = row?.extra_attributes ?? row?.extraAttributes
    if (extra && typeof extra === 'object') value = extra[raw]
  }
  const text = value == null ? '' : String(value).trim().replace(/,/g, '')
  return /^\d+(?:\.\d+)?$/.test(text) ? text : null
}
function getGuild(route, selection = false) { return api.get(`/api/mini/data/cross/${route.regionId}/union/${route.unionId}${selection ? '?selection=1' : ''}`) }
function forbidden(error) { return [401,403].includes(error?.response?.status) }

Page({
  data: {
    theme:'light', modes:MODES, attributeCount:ATTRS.length, customGroups:CUSTOM_GROUPS, customGroupIndex:0, mode:'player', placeholder:MODES[0].hint, query:'', filter:'',
    busy:false, searched:false, ready:false, accessDenied:false, canExport:false, exporting:false, error:'', message:'',
    pointsAccess:false, comparisonPlayers:[], comparisonBusy:false,
    players:[], emptySlots:[0,1,2,3], candidates:[], visibleCandidates:[], alliances:[], chooser:'',
    chartPlayers:[], focusPlayerKey:'',
    regionPickerOpen:false, regionLoading:false, regionError:'', regionGuildError:'', regionStep:'alliances',
    selectedAllianceKeys:[], regionAlliances:[], hasUntaggedGuild:false,
    selectedNoAlliance:false, allRegionAlliancesSelected:false,
    selectedGuildKeys:[], regionGuilds:[], regionGuildsMore:false,
    regionMemberGroups:[], regionMemberError:'', regionMembersMore:false, regionMemberLimit:REGION_MEMBER_PAGE_SIZE,
    allianceTags:[],
    compareMode:'players', group:'common', selectedGroupLabel:'更多分组', favorites:[], favoritesOpen:false, favoriteSections:[], favoriteSection:'', history:[], dates:[], focusIndex:0,
    baseIndex:0, endIndex:0, baseDate:'', endDate:'', historyBusy:false, columns:[], rows:[],
  },
  async onLoad(options = {}) {
    theme.syncPage(this)
    try {
      const identity = await auth.ensureLogin()
      if (this._disposed) return
      this._identity = identity
      const premium = Boolean(identity?.bound && ['member','admin'].includes(identity.siteUser?.role))
      const ready = Boolean(identity)
      this.setData({ ready, accessDenied: !ready, pointsAccess: ready && !premium, canExport: premium && !identity.reviewAccess })
      if (ready) {
        this.present()
        const route = target(options.regionId, options.unionId, options.memberId || '')
        if (route?.memberId) await this.loadPlayers(route, true)
      }
    } catch { if (!this._disposed) this.setData({ error: '请重新登录后重试', accessDenied: true }) }
  },
  onUnload() { this._disposed = true; this.readId(); this.historyId() },
  readId() { return this._readId = (this._readId || 0) + 1 },
  historyId() { return this._historyId = (this._historyId || 0) + 1 },
  chooseMode(event) {
    const mode = MODES.find(mode => mode.key === event.currentTarget.dataset.key)
    if (!mode || !this.data.ready) return
    if (mode.key === 'region' && this.data.mode === 'region') return this.openAlliancePicker()
    this.readId()
    this.setData({ mode: mode.key, placeholder: mode.hint, busy:false, error:'', message:'', query:'', filter:'', searched:false, searchFocus:false, candidates:[], visibleCandidates:[], alliances:[], chooser:'', regionPickerOpen:false, regionLoading:false })
    if (mode.key === 'region') return this.openAlliancePicker()
    if (mode.key === 'mine') return this.loadMine()
  },
  onQuery(event) { this.setData({ query: String(event.detail.value || '').slice(0,100) }) },
  onFilter(event) { this.setData({ filter: String(event.detail.value || '').slice(0,100) }, () => this.present()) },
  async openAlliancePicker() {
    if (!this.data.ready || this.data.mode !== 'region' || this.data.regionLoading || this.data.busy) return
    this.setData({ regionPickerOpen:true, regionStep:'alliances', regionError:'', regionMemberError:'', chooser:'' })
    if (this._crossRegions) return

    const id = this.readId()
    this.setData({ regionLoading:true })
    const regions = []
    let offset = 0
    try {
      do {
        const result = await api.get(`/api/mini/data/cross/regions?limit=100${offset ? `&offset=${offset}` : ''}`)
        if (id !== this._readId) return
        const rows = Array.isArray(result.rows) ? result.rows : []
        if (!rows.length) break
        regions.push(...rows.map(normalizeCrossRegion))
        offset += rows.length
        if (offset >= (Number(result.total) || 0)) break
      } while (id === this._readId)
      this._crossRegions = regions
      const { allianceTags } = buildAllianceTagFilterOptions(regions)
      const hasUntaggedGuild = regions.some(region => (region.alliances || []).some(guild => !guild.allianceTag?.name))
      this.setData({ regionLoading:false, allianceTags, hasUntaggedGuild })
      this.updateRegionAllianceSelection(this.data.selectedAllianceKeys)
    } catch (error) {
      if (id !== this._readId) return
      this.setData({ regionLoading:false, regionError:forbidden(error) ? '会员可查看跨服联盟' : '联盟列表读取失败，请重试' })
    }
  },
  closeRegionPicker() {
    if (!this.data.regionPickerOpen) return
    this.readId()
    this._regionMemberGroups = []
    this.setData({ regionPickerOpen:false, regionLoading:false, regionMemberGroups:[], regionMembersMore:false, candidates:[], visibleCandidates:[], filter:'' })
  },
  toggleRegionAlliance(event) {
    if (!this.data.regionPickerOpen || this.data.regionStep !== 'alliances' || !this._crossRegions) return
    const key = event.currentTarget.dataset.key
    const valid = key === NO_ALLIANCE_TAG
      ? this.data.hasUntaggedGuild
      : this.data.allianceTags.some(tag => tag.key === key)
    if (!valid) return
    const current = this.data.selectedAllianceKeys
    this.updateRegionAllianceSelection(current.includes(key) ? current.filter(item => item !== key) : [...current,key])
  },
  selectAllRegionAlliances() {
    if (!this.data.regionPickerOpen || this.data.regionStep !== 'alliances') return
    this.updateRegionAllianceSelection([
      ...this.data.allianceTags.map(tag => tag.key),
      ...(this.data.hasUntaggedGuild ? [NO_ALLIANCE_TAG] : []),
    ])
  },
  clearRegionAlliances() {
    this.updateRegionAllianceSelection([])
  },
  updateRegionAllianceSelection(keys) {
    const selected = new Set(keys)
    const regionAlliances = this.data.allianceTags.map(tag => ({ ...tag, selected:selected.has(tag.key) }))
    const selectedNoAlliance = selected.has(NO_ALLIANCE_TAG)
    this.setData({
      selectedAllianceKeys:keys, regionAlliances, selectedNoAlliance,
      allRegionAlliancesSelected:keys.length > 0 && regionAlliances.every(tag => tag.selected)
        && (!this.data.hasUntaggedGuild || selectedNoAlliance),
    })
  },
  continueToRegionGuilds() {
    if (!this.data.regionPickerOpen || this.data.regionStep !== 'alliances' || !this._crossRegions) return
    if (!this.data.selectedAllianceKeys.length) return
    const guilds = new Map()
    for (const region of this._crossRegions) {
      for (const guild of region.alliances) {
        if (!this.data.selectedAllianceKeys.some(key => matchesAllianceTag(guild.allianceTag, key))) continue
        const route = target(guild.regionId, guild.unionId)
        if (!route) continue
        const rowKey = `${route.regionId}/${route.unionId}`
        if (!guilds.has(rowKey)) {
          guilds.set(rowKey, {
            power: guildPowerValue(guild.totalPower),
            option: { ...route, key:rowKey, name:guild.name, regionName:region.label, powerText:guild.powerText },
          })
        }
      }
    }
    this._matchingRegionGuilds = [...guilds.values()]
      .sort((a, b) => a.power === b.power ? 0 : a.power == null ? 1 : b.power == null || a.power > b.power ? -1 : 1)
      .map(item => item.option)
    const guildKeys = new Set(this.data.selectedGuildKeys)
    this.setData({
      regionStep:'guilds', regionError:'', regionGuildError:'',
      selectedGuildKeys:this._matchingRegionGuilds.filter(row => guildKeys.has(row.key)).map(row => row.key),
      regionGuilds:[], regionGuildsMore:false,
    })
    this.moreRegionGuilds()
  },
  moreRegionGuilds() {
    if (!this.data.regionPickerOpen || this.data.regionStep !== 'guilds') return
    const limit = this.data.regionGuilds.length + REGION_GUILD_PAGE_SIZE
    const selected = new Set(this.data.selectedGuildKeys)
    this.setData({
      regionGuilds:this._matchingRegionGuilds.slice(0, limit).map(row => ({ ...row, selected:selected.has(row.key) })),
      regionGuildsMore:limit < this._matchingRegionGuilds.length,
    })
  },
  backToRegionAlliances() {
    if (this.data.regionStep !== 'guilds') return
    this.setData({ regionStep:'alliances' })
  },
  toggleRegionGuild(event) {
    if (!this.data.regionPickerOpen || this.data.regionStep !== 'guilds') return
    const key = event.currentTarget.dataset.key
    if (!this._matchingRegionGuilds?.some(guild => guild.key === key)) return
    const current = this.data.selectedGuildKeys
    if (current.includes(key)) {
      const selectedGuildKeys = current.filter(item => item !== key)
      return this.setData({
        selectedGuildKeys,
        regionGuilds:this.data.regionGuilds.map(row => ({ ...row, selected:selectedGuildKeys.includes(row.key) })),
      })
    }
    const selectedGuildKeys = [...current,key]
    this.setData({
      selectedGuildKeys, regionGuildError:'',
      regionGuilds:this.data.regionGuilds.map(row => ({ ...row, selected:selectedGuildKeys.includes(row.key) })),
    })
  },
  clearRegionGuilds() {
    this.setData({
      selectedGuildKeys:[], regionGuildError:'',
      regionGuilds:this.data.regionGuilds.map(row => ({ ...row, selected:false })),
    })
  },
  async continueToRegionMembers() {
    if (!this.data.regionPickerOpen || this.data.regionStep !== 'guilds' || this.data.regionLoading) return
    const selected = (this._matchingRegionGuilds || []).filter(guild => this.data.selectedGuildKeys.includes(guild.key))
    if (!selected.length) return this.setData({ regionGuildError:'请至少选择一个妖盟' })
    const id = this.readId()
    this._regionMemberGroups = []
    this.setData({
      regionLoading:true, regionGuildError:'', regionMemberError:'', regionStep:'members', regionMemberGroups:[],
      regionMembersMore:false, regionMemberLimit:REGION_MEMBER_PAGE_SIZE, candidates:[], filter:'',
    })
    const groups = []
    const failures = []
    for (const guild of selected) {
      try {
        const result = await getGuild(guild, this.data.pointsAccess)
        if (id !== this._readId) return
        if (!this.data.pointsAccess && !result?.access?.premium) throw new Error('membership_required')
        const name = result.guild?.name || guild.name || '妖盟成员'
        const members = (result.members || []).map(row => normalizePlayer(row,{ ...guild,name })).filter(Boolean)
        groups.push({ key:guild.key, guild:{ ...guild,name }, members })
      } catch {
        if (id !== this._readId) return
        failures.push(guild.name)
      }
    }
    const error = failures.length
      ? (failures.length === selected.length ? '妖盟成员读取失败，请返回重试' : `部分妖盟成员未读取成功：${failures.join('、')}`)
      : ''
    this._regionMemberGroups = groups
    this.setData({
      regionLoading:false,
      regionMemberError:error,
      searched:true,
    }, () => this.present())
  },
  backToRegionGuilds() {
    if (!this.data.regionPickerOpen || this.data.regionStep !== 'members') return
    this.readId()
    this._regionMemberGroups = []
    this.setData({ regionStep:'guilds', regionLoading:false, regionMemberError:'', regionMemberGroups:[], regionMembersMore:false, candidates:[], visibleCandidates:[], filter:'' })
  },
  doneRegionMemberSelection() {
    if (this.data.regionStep !== 'members') return
    this.closeRegionPicker()
  },
  async search() {
    if (!this.data.ready) return
    if (this.data.mode === 'mine') return this.loadMine()
    if (this.data.mode === 'region') return this.openAlliancePicker()
    const q = this.data.query.trim()
    if (!q) return
    const id = this.readId()
    const mode = this.data.mode
    const scope = mode === 'player' ? 'members' : 'alliances'
    this.setData({ busy:true, searched:true, error:'', message:'', filter:'', candidates:[], visibleCandidates:[], alliances:[], chooser:'' })
    try {
      const result = await api.get(`/api/mini/data/search?q=${encodeURIComponent(q)}&scope=${scope}&limit=50${this.data.pointsAccess ? '&selection=1' : ''}`)
      if (id !== this._readId) return
      const alliances = (result.alliances || []).filter(row => target(row.regionId,row.unionId)).map(row => ({ ...row,key:`${row.regionId}/${row.unionId}` }))
      const candidates = (result.members || []).map(row => normalizePlayer(row)).filter(Boolean)
      this.setData({ busy:false, alliances, candidates }, () => this.present())
    } catch (error) { if (id === this._readId) this.setData({ busy:false, error:forbidden(error) ? '会员可使用玩家属性对比' : '搜索失败，请稍后重试' }) }
  },
  loadMine() {
    const user = this._identity?.siteUser
    const route = target(user?.region_id,user?.union_id)
    if (!route) return this.setData({ error: '请先到个人中心绑定妖盟' })
    return this.loadPlayers(route, false)
  },
  selectSearchGuild(event) {
    const row = this.data.alliances.find(row => row.key === event.currentTarget.dataset.key)
    const route = row && target(row.regionId,row.unionId)
    if (route) return this.loadPlayers(route, false)
  },
  async loadPlayers(route, preselect) {
    const id = this.readId()
    this.setData({ busy:true, error:'', message:'', filter:'' })
    try {
      const result = await getGuild(route, this.data.pointsAccess)
      if (id !== this._readId) return
      if (!this.data.pointsAccess && !result?.access?.premium) return this.setData({ busy:false, error:'会员可读取妖盟成员' })
      const name = result?.guild?.name || '妖盟成员'
      const candidates = (result.members || []).map(row => normalizePlayer(row, { ...route,name })).filter(Boolean)
      if (preselect) {
        const member = candidates.find(item => item.memberId === route.memberId)
        this.setData({ busy:false })
        if (member) this.addPlayer(member)
        else this.setData({ error:'未找到该玩家的最新成员快照' })
      } else this.setData({ busy:false, searched:true, candidates, chooser:name }, () => this.present())
    } catch (error) { if (id === this._readId) this.setData({ busy:false, error:forbidden(error) ? '会员可读取妖盟成员' : '妖盟成员读取失败' }) }
  },
  addCandidate(event) {
    const { key } = event.currentTarget.dataset
    const item = this.data.mode === 'region'
      ? this.data.regionPickerOpen && this.data.regionStep === 'members'
        && (this._regionMemberGroups || []).map(group => group.members.find(row => row.key === key)).find(Boolean)
      : this.data.candidates.find(row => row.key === key)
    if (item) this.addPlayer(item)
  },
  addPlayer(player) {
    if (!this.data.ready || this.data.players.length >= 4 || this.data.players.some(row => row.key === player.key)) return
    const color = COLORS.find(color => !this.data.players.some(row => row.color === color))
    this.setData({ players:[...this.data.players,{...player,color}], comparisonPlayers: [], message:`已加入 ${player.name}` }, () => this.present())
  },
  keepChooserOpen() {},
  closeChooser() { this.setData({ chooser:'', candidates:[], visibleCandidates:[], filter:'' }) },
  removePlayer(event) { this.replaceLineup(this.data.players.filter(row => row.key !== event.currentTarget.dataset.key)) },
  clearPlayers() { this.readId(); this.setData({ busy:false }); this.replaceLineup([]) },
  replaceLineup(players) {
    this.historyId()
    this.setData({ players, comparisonPlayers: [], focusIndex:0, history:[], dates:[], baseDate:'', endDate:'', historyBusy:false, error:'', message:'' }, () => {
      this.present()
      if (!this.data.pointsAccess && this.data.compareMode === 'history' && players.length) this.loadHistory(0)
    })
  },
  async generateComparison() {
    const { players, compareMode, comparisonBusy } = this.data
    if (comparisonBusy) return
    if (compareMode === 'history') return this.loadHistory(this.data.focusIndex)
    if (players.length < 2) return
    const key = players.map(player => player.key).join('|')
    const params = players.map(player => `player=${encodeURIComponent(player.key)}`).join('&')
    this.setData({ comparisonBusy: true, comparisonPlayers: [], error: '', message: '' }, () => this.present())
    try {
      const result = await api.get(`/api/mini/data/compare?${params}`, { visit: api.newVisit?.() })
      if (!this._disposed && this.data.players.map(player => player.key).join('|') === key) {
        const comparisonPlayers = players.map((player, index) => ({ ...player, values: result.rows[index].member }))
        this.setData({ comparisonPlayers }, () => this.present())
      }
    } catch (error) {
      if (!this._disposed) this.setData({ error: api.pointsError?.(error) || error?.response?.data?.message || '对比读取失败，请重试' })
    } finally { if (!this._disposed) this.setData({ comparisonBusy: false }) }
  },
  async refreshPlayers() {
    if (this.data.pointsAccess) return this.generateComparison()
    if (!this.data.players.length || this.data.busy) return
    const id = this.readId()
    this.setData({ busy:true,error:'' })
    try {
      const cache = new Map()
      const updated = await Promise.all(this.data.players.map(async (player) => {
        const key = `${player.regionId}/${player.unionId}`
        if (!cache.has(key)) cache.set(key,getGuild(player))
        const result = await cache.get(key)
        if (!result?.access?.premium) throw new Error('access')
        const match = (result.members || []).find(row => String(row.id) === player.memberId)
        const next = match && normalizePlayer(match,{ ...player,name: result.guild?.name })
        return next ? { ...next,color:player.color } : null
      }))
      if (id !== this._readId) return
      this.replaceLineup(updated.filter(Boolean))
      this.setData({ busy:false,message:updated.every(Boolean) ? '阵容已刷新' : '已移除不在当前成员列表中的玩家' })
    } catch { if (id === this._readId) this.setData({ busy:false,error:'刷新失败，请稍后重试' }) }
  },
  switchComparison(event) {
    const mode = event.currentTarget.dataset.key
    if (!['players','history'].includes(mode) || mode === this.data.compareMode) return
    this.historyId()
    this.setData({ compareMode:mode, historyBusy:false, error:'' }, () => {
      this.present()
      if (mode === 'history' && this.data.players.length && !this.data.pointsAccess) this.loadHistory(0)
    })
  },
  selectPlayer(event) {
    const focusIndex = Number(event.detail.value)
    if (!this.data.pointsAccess) return this.loadHistory(focusIndex)
    this.historyId()
    this.setData({ focusIndex, history: [], dates: [], baseDate: '', endDate: '', historyBusy: false }, () => this.present())
  },
  async loadHistory(index) {
    const player = this.data.players[index]
    if (!player || this.data.compareMode !== 'history') return
    const id = this.historyId()
    this.setData({ focusIndex:index, history:[], dates:[], historyBusy:true, error:'', baseDate:'', endDate:'' }, () => this.present())
    try {
      const { regionId,unionId,memberId } = player
      const path = `/api/mini/data/cross/${regionId}/${unionId}/member/${memberId}/history?all=1&days=3650`
      const result = await (this.data.pointsAccess ? api.get(`${path}&comparison=1`, { visit: api.newVisit?.() }) : api.get(path))
      if (id !== this._historyId) return
      const history = readSnapshots(result.rows)
      const dates = history.map(row => row.date)
      this.setData({ history, dates, baseIndex:0, endIndex:Math.max(0, dates.length-1), baseDate:dates[0] || '', endDate:dates[dates.length-1] || '', historyBusy:false }, () => this.present())
    } catch (error) { if (id === this._historyId) this.setData({ historyBusy:false,error:api.pointsError?.(error) || (forbidden(error) ? '会员可查看成员历史' : '历史记录读取失败') }) }
  },
  chooseDate(event) {
    const index = Number(event.detail.value)
    const date = this.data.dates[index]
    if (!date) return
    const base = event.currentTarget.dataset.key === 'base'
    if (base ? index >= this.data.endIndex : index <= this.data.baseIndex) return wx.showToast({ title:'请选择两个不同日期，且起始日期早于结束日期', icon:'none' })
    this.setData(base ? { baseIndex:index,baseDate:date } : { endIndex:index,endDate:date }, () => this.present())
  },
  chooseGroup(event) { this.setGroup(event.currentTarget.dataset.key) },
  pickGroup(event) { this.setGroup(CUSTOM_GROUPS[Number(event.detail.value)]?.key) },
  setGroup(group) {
    if (!GROUPS.some(item => item.key === group)) return
    const index = CUSTOM_GROUPS.findIndex(item => item.key === group)
    const selectedGroupLabel = CUSTOM_GROUPS[index]?.label || '更多分组'
    this.setData({ group, selectedGroupLabel, customGroupIndex:Math.max(0, index) }, () => this.present())
  },
  toggleFavoriteSection(event) {
    const key = event.currentTarget.dataset.key
    this.setData({ favoriteSection: this.data.favoriteSection === key ? '' : key })
  },
  focusChartPlayer(event) {
    const key = event.detail?.key
    if (key && this.data.chartPlayers.some(player => player.key === key)) {
      this.setData({ focusPlayerKey:key }, () => this.present())
    }
  },
  toggleFavorites() { this.setData({ favoritesOpen: !this.data.favoritesOpen }) },
  toggleFavorite(event) {
    const key = event.currentTarget.dataset.key
    if (!ATTRS.some(item => item[0] === key)) return
    const favorites = this.data.favorites.includes(key) ? this.data.favorites.filter(item => item !== key) : [...this.data.favorites,key]
    this.setData({ favorites }, () => this.present())
  },
  present() {
    const { players, candidates, filter, compareMode, history, baseIndex, endIndex, group, favorites } = this.data
    const selected = new Set(players.map(row => row.key))
    const search = filter.trim().toLowerCase()
    const visibleCandidates = this.data.mode === 'region' ? [] : candidates.filter(row => !search || row.name.toLowerCase().includes(search)).map(row => ({ ...row,selected:selected.has(row.key) }))
    const regionMemberGroups = []
    let matchingMembers = 0
    const { regionMemberLimit } = this.data
    if (this.data.regionPickerOpen && this.data.regionStep === 'members' && !this.data.regionLoading) {
      for (const group of this._regionMemberGroups || []) {
        const matching = group.members.filter(row => !search || row.name.toLowerCase().includes(search))
        const visible = matching.slice(0, Math.max(0, regionMemberLimit - matchingMembers))
        matchingMembers += matching.length
        if (visible.length) regionMemberGroups.push({
          key:group.key, guild:group.guild,
          members:visible.map(row => ({ key:row.key,name:row.name,server:row.server,power:row.power,selected:selected.has(row.key) })),
        })
      }
    }
    const snapshots = compareMode === 'history'
      ? history.length > 1 && baseIndex < endIndex ? [history[baseIndex],history[endIndex]].map((row,i) => ({ key:row.date, name:`${i ? 'B' : 'A'} · ${row.date}`,color:COLORS[i],values:row.values })) : []
      : players.length >= 2 ? (this.data.pointsAccess ? this.data.comparisonPlayers : players) : []
    const attrs = group === 'common' ? BASE_ATTRS : ATTRS.filter(([key,,,type]) => group === 'all' || group === type || (group === 'focus' && favorites.includes(key)))
    const columns = snapshots.map(row => ({ key:row.key, name:row.name }))
    const rows = snapshots.length ? attrs.map(attr => {
      const values = snapshots.map(row => ({
        key:row.key, raw:attributeValue(row.values,attr), text:valueText(row.values,attr), color:row.color,
      }))
      const available = values.filter(value => value.raw != null)
      const maximum = available.reduce((best,value) => best == null || compareDecimalValues(value.raw,best) > 0 ? value.raw : best,null)
      return {
        key:attr[0],label:attr[2],
        delta:compareMode === 'history' ? historyDeltaText(values[0].raw, values[1].raw, attr[4] === 'percent') : '',
        values:values.map(value => ({
          ...value, leader:compareMode !== 'history' && available.length >= 2 && compareDecimalValues(value.raw,maximum) === 0,
        })),
      }
    }) : []
    const focusPlayerKey = snapshots.some(row => row.key === this.data.focusPlayerKey)
      ? this.data.focusPlayerKey : snapshots[0]?.key || ''
    const leaders = new Map(snapshots.map(row => [row.key,0]))
    rows.forEach(row => row.values.forEach(value => { if (value.leader) leaders.set(value.key,leaders.get(value.key)+1) }))
    const chartPlayers = snapshots.map(row => ({
      key:row.key,name:row.name,color:row.color,focused:row.key === focusPlayerKey,leading:leaders.get(row.key),
    }))
    this.setData({
      columns,rows,visibleCandidates,regionMemberGroups,regionMembersMore:matchingMembers > regionMemberLimit,
      chartPlayers,focusPlayerKey,
      emptySlots:Array.from({length:4-players.length},(_,i)=>i),
      playerNames:players.map(row=>`${row.name} / ${row.server}`),
      favoriteSections:CUSTOM_GROUPS.map(section => {
        const options = ATTRS.filter(attr => attr[3] === section.key)
          .map(([key,,label]) => ({ key, label, active: favorites.includes(key) }))
        return { ...section, options, count: options.filter(item => item.active).length }
      }),
    })
  },
  moreRegionMembers() {
    if (!this.data.regionPickerOpen || this.data.regionStep !== 'members' || !this.data.regionMembersMore) return
    this.setData({ regionMemberLimit:this.data.regionMemberLimit + REGION_MEMBER_PAGE_SIZE }, () => this.present())
  },
  focusSearch() {
    if (this.data.mode === 'region') return this.openAlliancePicker()
    if (this.data.mode === 'mine') this.chooseMode({ currentTarget:{ dataset:{ key:'player' } } })
    this.setData({ searchFocus:true })
  },
  blurSearch() { this.setData({ searchFocus:false }) },
  goProfile() { wx.switchTab({ url:'/pages/profile/index' }) },
  async exportResult(event) {
    if (!this.data.canExport || this.data.exporting || !this.data.rows.length) return
    const headers = ['属性', ...this.data.columns.map(column=>column.name)]
    const history = this.data.compareMode === 'history'
    if (history) headers.push('变化 B − A')
    const rows = this.data.rows.map(row => [row.label, ...row.values.map(value => value.text), ...(history ? [row.delta] : [])])
    this.setData({ exporting:true })
    try {
      if (event.currentTarget.dataset.kind === 'image') await exporter.shareComparisonImage('玩家属性对比',headers,rows,this)
      else await exporter.shareCsv('玩家属性对比.csv',[headers,...rows])
    } catch (error) { if (!/cancel/i.test(error?.errMsg || '')) wx.showToast({title:error?.message || '导出失败，请稍后重试',icon:'none'}) }
    finally { if (!this._disposed) this.setData({ exporting:false }) }
  },
})
