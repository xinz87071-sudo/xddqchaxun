const api = require('../../services/api')
const auth = require('../../services/auth')
const { formatNumber, formatPower } = require('../../services/format')
const theme = require('../../services/theme')
const share = require('../../services/share')

const SCOPES = [
  { value: 'all', label: '全部' },
  { value: 'regions', label: '跨服' },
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

function resultCountFor(page, overrides = {}) {
  const alliances = overrides.alliances || page.data.alliances || []
  const members = overrides.members || page.data.members || []
  const memberTotalReady = overrides.memberTotalReady == null ? page.data.memberTotalReady : overrides.memberTotalReady
  const memberTotal = overrides.memberTotal == null ? page.data.memberTotal : overrides.memberTotal
  const crossTotal = overrides.crossTotal == null ? page.data.crossTotal : overrides.crossTotal
  return alliances.length + (memberTotalReady ? memberTotal : members.length) + (Number(crossTotal) || 0)
}

function applySearchChunk(page, chunk) {
  if (!chunk || !chunk.type) return
  if (chunk.type === 'meta') {
    const offset = Number.isInteger(chunk.offset) ? chunk.offset : 0
    page.setData({
      query: chunk.q || page.data.query,
      scope: chunk.scope || page.data.scope,
      alliances: [], members: [], resultCount: resultCountFor(page, { alliances: [], members: [], memberTotal: 0, memberTotalReady: false }),
      resultCountText: formatNumber(resultCountFor(page, { alliances: [], members: [], memberTotal: 0, memberTotalReady: false })),
      memberTotal: 0, memberTotalReady: false, resultReady: false, searchDone: false,
      offset, page: Math.floor(offset / 50) + 1, pages: 1,
    })
    return
  }
  if (chunk.type === 'done') {
    const members = page.data.members || []
    const memberTotal = page.data.memberTotalReady ? page.data.memberTotal : members.length
    const resultCount = resultCountFor(page, { memberTotal, memberTotalReady: true })
    page.setData({ loading: false, resultReady: true, searchDone: true, memberTotal,
      page: Math.floor((page.data.offset || 0) / 50) + 1, pages: Math.max(1, Math.ceil(memberTotal / 50)),
      resultCount, resultCountText: formatNumber(resultCount) })
    return
  }
  const patch = {}
  if (chunk.type === 'alliances') patch.alliances = (chunk.rows || []).map(normalizeAlliance)
  else if (chunk.type === 'members') patch.members = [...(page.data.members || []), ...(chunk.rows || []).map(normalizeMember)]
  // /search's regions event is a lightweight summary, not the full cross-region card.
  // Cross cards come only from /cross/regions and are counted by crossTotal.
  else if (chunk.type === 'regions') return
  else if (chunk.type === 'member-total') { patch.memberTotal = chunk.total; patch.memberTotalReady = true }
  else return
  const count = resultCountFor(page, patch)
  Object.assign(patch, { resultCount: count, resultCountText: formatNumber(count), resultReady: true })
  if (patch.memberTotalReady || page.data.memberTotalReady) patch.pages = Math.max(1, Math.ceil((patch.memberTotal == null ? page.data.memberTotal : patch.memberTotal) / 50))
  page.setData(patch)
}

function fallbackChunks(result, meta) {
  const response = result || {}
  return [
    { type: 'meta', q: typeof response.q === 'string' ? response.q : meta.q, scope: response.scope || meta.scope,
      offset: Number.isInteger(response.offset) ? response.offset : meta.offset, limit: Number.isInteger(response.limit) ? response.limit : meta.limit },
    ...['alliances', 'members'].filter(type => Array.isArray(response[type])).map(type => ({ type, rows: response[type] })),
    { type: 'member-total', total: Number.isInteger(response.memberTotal) ? response.memberTotal : ((response.members || []).length) },
    { type: 'done' },
  ]
}

Page({
  data: {
    input: '',
    query: '',
    scope: 'all',
    scopes: SCOPES,
    loading: false,
    searched: false,
    resultReady: false,
    searchDone: false,
    memberTotalReady: false,
    accessDenied: false,
    error: '',
    alliances: [],
    members: [],
    resultCount: 0,
    resultCountText: '0',
    crossRows: [], crossTotal: 0, crossOffset: 0, crossPage: 1, crossPages: 1,
    crossLoading: false, crossDone: false, crossError: '', crossSearchEnabled: false,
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

  onLoad(options = {}) {
    if (typeof options.q !== 'string' || options.q.length > 1300) return
    let query
    try { query = decodeURIComponent(options.q).trim().slice(0, 100) } catch { return }
    if (query) this._homeSearchQuery = query
  },

  onShow() {
    this.searchHidden = false
    theme.syncPage(this)
    if (this._homeSearchQuery) {
      const input = this._homeSearchQuery
      this._homeSearchQuery = ''
      this.setData({ input }, () => this.search())
    }
  },

  cancelSearchRequest() {
    const request = this.searchRequest
    this.searchRequest = null
    if (request && typeof request.abort === 'function') request.abort()
  },

  cancelCrossSearchRequest() {
    const request = this.crossSearchRequest
    this.crossSearchRequest = null
    if (request && typeof request.abort === 'function') request.abort()
  },

  invalidateSearchRequests() {
    this.searchVersion = (this.searchVersion || 0) + 1
    this.memberVersion = (this.memberVersion || 0) + 1
    this.crossVersion = (this.crossVersion || 0) + 1
    this.cancelSearchRequest()
    this.cancelCrossSearchRequest()
  },

  onInput(event) {
    this.setData({ input: String(event.detail.value || '') })
  },

  selectScope(event) {
    const scope = event.currentTarget.dataset.scope || 'all'
    this.setData({ scope }, () => {
      this.search()
    })
  },

  onHide() {
    this.searchHidden = true
    clearTimeout(this.serverTimer); clearTimeout(this.guildTimer)
    this.invalidateSearchRequests()
    this.setData({ loading: false, crossLoading: false })
  },

  onUnload() {
    clearTimeout(this.serverTimer); clearTimeout(this.guildTimer)
    this.invalidateSearchRequests()
    this.batchVersion = (this.batchVersion || 0) + 1
  },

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
        const result = await api.get(`/api/mini/data/search?q=${encodeURIComponent(query)}&scope=alliances&selection=1`)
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
  changeSort(event) {
    const key = event.currentTarget.dataset.key
    this.setData({ [key]: Number(event.detail.value) }, () => {
      // Sorting affects the member/alliance endpoint only; keep full cross results and
      // their independent page intact. Sorting is not a criterion on an empty page.
      if (this.lastSearch && this.lastSearch.memberEnabled) {
        this.lastSearch = { ...this.lastSearch, filters: {
          ...this.lastSearch.filters,
          sort: FIELDS[this.data.sortIndex].value,
          direction: this.data.directionIndex ? 'desc' : 'asc',
        } }
        this.performSearch(0)
      }
    })
  },
  resetFilters() {
    this.invalidateSearchRequests()
    this.lastSearch = null
    this.batchVersion = (this.batchVersion || 0) + 1
    this.setData({ batchOpen: false, batchText: '', batchPending: false, batchError: '', batchReport: null })
    this.setData({ input: '', query: '', serverInput: '', guildInput: '', selectedServers: [], selectedGuilds: [], serverOptions: [], guildOptions: [], conditions: [], sortIndex: 0, directionIndex: 1, searched: false, loading: false, crossLoading: false, filterError: '', error: '', crossError: '', accessDenied: false, resultReady: false, searchDone: false, memberTotalReady: false, members: [], alliances: [], resultCount: 0, resultCountText: '0', memberTotal: 0, offset: 0, page: 1, pages: 1, crossRows: [], crossTotal: 0, crossOffset: 0, crossPage: 1, crossPages: 1, crossDone: false, crossSearchEnabled: false })
  },
  previousPage() { if (this.data.offset > 0) return this.performSearch(Math.max(0, this.data.offset - 50)) },
  nextPage() { if (this.data.offset + 50 < this.data.memberTotal) return this.performSearch(this.data.offset + 50) },
  previousCrossPage() { if (this.data.crossOffset > 0) return this.performCrossSearch(Math.max(0, this.data.crossOffset - 50)) },
  nextCrossPage() { if (this.data.crossOffset + 50 < this.data.crossTotal) return this.performCrossSearch(this.data.crossOffset + 50) },

  search() {
    const query = String(this.data.input || '').trim()
    const requestedScope = SCOPES.some(item => item.value === this.data.scope) ? this.data.scope : 'all'
    const explicitRegions = requestedScope === 'regions'
    const conditions = []
    let conditionError = ''
    if (!explicitRegions) {
      for (const row of this.data.conditions || []) {
        const field = FIELDS[row.fieldIndex]?.value
        const op = OPS[row.opIndex]?.value
        const value = String(row.value == null ? '' : row.value)
        const max = String(row.max == null ? '' : row.max)
        if (!field || !op || !/^\d{1,18}(?:\.\d{1,12})?$/.test(value)
          || (op === 'between' && (!/^\d{1,18}(?:\.\d{1,12})?$/.test(max) || exactDecimalKey(max) < exactDecimalKey(value)))) {
          conditionError = '请填写有效数值，区间上限不能小于下限'
          break
        }
        conditions.push({ field, op, value, max })
      }
    }

    this.searchHidden = false
    this.invalidateSearchRequests()
    const searchVersion = this.searchVersion
    const memberVersion = this.memberVersion
    const crossVersion = this.crossVersion
    const filters = explicitRegions
      ? { servers: [], unions: [], conditions: [], sort: FIELDS[this.data.sortIndex]?.value || 'power', direction: this.data.directionIndex ? 'desc' : 'asc' }
      : { servers: (this.data.selectedServers || []).map(row => row.id), unions: (this.data.selectedGuilds || []).map(row => row.id), conditions,
        sort: FIELDS[this.data.sortIndex]?.value || 'power', direction: this.data.directionIndex ? 'desc' : 'asc' }
    const hasMemberFilters = Boolean(filters.servers.length || filters.unions.length || filters.conditions.length)
    const scope = explicitRegions ? 'regions' : (hasMemberFilters ? 'members' : requestedScope)
    const hasCriteria = Boolean(query) || (!explicitRegions && hasMemberFilters)
    const crossSearchEnabled = Boolean(query) && (explicitRegions || (requestedScope === 'all' && !hasMemberFilters))
    const memberEnabled = hasCriteria && scope !== 'regions'
    const active = { query, requestedScope, scope, filters, crossSearchEnabled, memberEnabled, visit: api.newVisit?.() }
    this.lastSearch = hasCriteria ? active : null
    this.memberOffsetRequested = 0
    this.setData({
      query, scope, searched: hasCriteria, loading: memberEnabled && !conditionError,
      crossLoading: crossSearchEnabled && !conditionError,
      error: '', crossError: '', filterError: conditionError, accessDenied: false,
      resultReady: false, searchDone: false, memberTotalReady: false,
      alliances: [], members: [], resultCount: 0, resultCountText: '0', memberTotal: 0,
      offset: 0, page: 1, pages: 1,
      crossRows: [], crossTotal: 0, crossOffset: 0, crossPage: 1, crossPages: 1,
      crossDone: false, crossSearchEnabled: crossSearchEnabled && !conditionError,
    })
    // Empty input plus no valid member filter is deliberately a local clear only:
    // a tab, sort, or offset must never turn into an unbounded search request.
    if (conditionError || !hasCriteria) {
      this.lastSearch = null
      this.setData({ loading: false, crossLoading: false, crossSearchEnabled: false })
      return Promise.resolve()
    }

    return (async () => {
      try {
        await auth.ensureLogin()
      } catch (error) {
        if (searchVersion !== this.searchVersion || this.searchHidden) return
        const status = error?.response?.status
        if (status === 403) { this.denySearch(); return }
        const message = status === 401 ? '登录已失效，请重新登录后重试' : '搜索暂时不可用，请重试'
        this.setData({ loading: false, crossLoading: false,
          error: memberEnabled ? message : '', crossError: crossSearchEnabled ? message : '' })
        return
      }
      if (searchVersion !== this.searchVersion || this.searchHidden) return
      const tasks = []
      if (memberEnabled) tasks.push(this.runMemberSearch(active, 0, memberVersion))
      if (crossSearchEnabled) tasks.push(this.runCrossSearch(query, 0, crossVersion))
      await Promise.allSettled(tasks)
    })()
  },

  async performSearch(offset) {
    const active = this.lastSearch
    if (!active || !active.memberEnabled) return
    const requestedOffset = Math.max(0, Math.floor(Number(offset) / 50) * 50)
    this.searchHidden = false
    this.memberVersion = (this.memberVersion || 0) + 1
    this.cancelSearchRequest()
    this.memberOffsetRequested = requestedOffset
    this.setData({ loading: true, error: '', accessDenied: false, searchDone: false })
    return this.runMemberSearch(active, requestedOffset, this.memberVersion)
  },

  async runMemberSearch(active, offset, version) {
    let request = null
    let receivedCurrentBatch = false
    let receivedCurrentRows = false
    const acceptChunk = chunk => {
      if (version !== this.memberVersion || this.searchHidden) return
      if (!chunk || !chunk.type) return
      receivedCurrentBatch = true
      if ((chunk.type === 'alliances' || chunk.type === 'members') && Array.isArray(chunk.rows) && chunk.rows.length) receivedCurrentRows = true
      applySearchChunk(this, chunk)
    }
    try {
      await auth.ensureLogin()
      if (version !== this.memberVersion || this.searchHidden) return
      const meta = { q: active.query, scope: active.scope, limit: 50, offset }
      const path = `/api/mini/data/search?q=${encodeURIComponent(active.query)}&scope=${active.scope}&limit=50&offset=${offset}&filters=${encodeURIComponent(JSON.stringify(active.filters))}`
      if (typeof api.getProgressiveSearch === 'function') {
        request = api.getProgressiveSearch(`${path}&stream=1`, { meta, onChunk: acceptChunk, visit: active.visit })
        this.searchRequest = request
        await request.promise
      } else {
        // Older, intentionally small test doubles can continue using ordinary JSON.
        const result = await (active.visit ? api.get(path, { visit: active.visit }) : api.get(path))
        if (version !== this.memberVersion || this.searchHidden) return
        fallbackChunks(result, meta).forEach(acceptChunk)
      }
    } catch (error) {
      if (version !== this.memberVersion || this.searchHidden || error?.canceled || error?.name === 'AbortError') return
      const status = error?.response?.status
      if (status === 403) { this.denySearch(); return }
      if (!receivedCurrentBatch) {
        const resultCount = resultCountFor(this, { alliances: [], members: [], memberTotal: 0, memberTotalReady: false })
        this.setData({ resultReady: false, searchDone: false, alliances: [], members: [],
          resultCount, resultCountText: formatNumber(resultCount), memberTotal: 0, memberTotalReady: false,
          offset: 0, page: 1, pages: 1 })
      }
      this.setData({ loading: false, accessDenied: false,
        error: api.pointsError?.(error) || (status === 401 ? '登录已失效，请重新登录后重试'
          : (receivedCurrentRows ? '搜索未完成，已收到的结果保留，请重试'
            : (receivedCurrentBatch ? '搜索未完成，请重试' : '暂无可展示内容'))) })
    } finally {
      if (version === this.memberVersion) {
        if (this.searchRequest === request) this.searchRequest = null
        if (this.data.loading) this.setData({ loading: false })
      }
    }
  },

  async performCrossSearch(offset) {
    const active = this.lastSearch
    if (!active || !active.crossSearchEnabled || !active.query) return
    const requestedOffset = Math.max(0, Math.floor(Number(offset) / 50) * 50)
    this.searchHidden = false
    const changedPage = requestedOffset !== this.data.crossOffset
    this.crossVersion = (this.crossVersion || 0) + 1
    this.cancelCrossSearchRequest()
    this.setData({ crossLoading: true, crossError: '', crossDone: false,
      crossRows: changedPage ? [] : this.data.crossRows, crossOffset: requestedOffset,
      crossPage: Math.floor(requestedOffset / 50) + 1 })
    return this.runCrossSearch(active.query, requestedOffset, this.crossVersion)
  },

  async runCrossSearch(query, offset, version) {
    let request = null
    try {
      await auth.ensureLogin()
      if (version !== this.crossVersion || this.searchHidden) return
      const visit = this.lastSearch?.visit
      const path = `/api/mini/data/cross/regions?q=${encodeURIComponent(query)}&limit=50&offset=${offset}${visit ? '&search=1' : ''}`
      if (typeof api.getCancelable === 'function') request = visit ? api.getCancelable(path, { visit }) : api.getCancelable(path)
      else request = { promise: visit ? api.get(path, { visit }) : api.get(path), abort: null }
      this.crossSearchRequest = request
      const result = await request.promise
      if (version !== this.crossVersion || this.searchHidden) return
      const rows = Array.isArray(result?.rows) ? result.rows : []
      const total = Number.isSafeInteger(Number(result?.total)) && Number(result.total) >= 0 ? Number(result.total) : rows.length
      const responseOffset = Number.isSafeInteger(Number(result?.offset)) && Number(result.offset) >= 0 ? Number(result.offset) : offset
      const count = resultCountFor(this, { crossTotal: total })
      this.setData({ crossRows: rows, crossTotal: total, crossOffset: responseOffset,
        crossPage: Math.floor(responseOffset / 50) + 1, crossPages: Math.max(1, Math.ceil(total / 50)),
        crossLoading: false, crossDone: true, crossError: '', resultReady: true,
        resultCount: count, resultCountText: formatNumber(count) })
    } catch (error) {
      if (version !== this.crossVersion || this.searchHidden || error?.canceled || error?.name === 'AbortError') return
      const status = error?.response?.status
      if (status === 403) { this.denySearch(); return }
      this.setData({ crossLoading: false, crossDone: true,
        crossError: api.pointsError?.(error) || (status === 401 ? '登录已失效，请重新登录后重试' : '跨服搜索失败，请重试') })
    } finally {
      if (version === this.crossVersion && this.crossSearchRequest === request) this.crossSearchRequest = null
      if (version === this.crossVersion && this.data.crossLoading) this.setData({ crossLoading: false })
    }
  },

  retryMemberSearch() { return this.performSearch(this.memberOffsetRequested || 0) },
  retryCrossSearch() { return this.performCrossSearch(this.data.crossOffset) },

  denySearch() {
    this.memberVersion = (this.memberVersion || 0) + 1
    this.crossVersion = (this.crossVersion || 0) + 1
    this.cancelSearchRequest()
    this.cancelCrossSearchRequest()
    const resultCount = 0
    this.setData({ accessDenied: true, loading: false, crossLoading: false,
      error: '', crossError: '', resultReady: false, searchDone: false, memberTotalReady: false,
      alliances: [], members: [], memberTotal: 0, resultCount, resultCountText: '0',
      crossRows: [], crossTotal: 0, crossDone: false, crossSearchEnabled: false })
  },

  openGuild(event) {
    const row = event.detail?.row || event.currentTarget?.dataset?.row || {}
    const regionId = Number(row.regionId == null ? row.sourceRegionId : row.regionId)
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

  compareMember(event) {
    const row = event.currentTarget.dataset.row || {}
    const { regionId, unionId, playerId } = row
    if (!Number.isSafeInteger(Number(regionId)) || Number(regionId) < 1 || !unionId || !playerId) return
    wx.navigateTo({ url: `/pages/player-compare/index?regionId=${encodeURIComponent(regionId)}&unionId=${encodeURIComponent(unionId)}&memberId=${encodeURIComponent(playerId)}` })
  },

  goProfile() {
    wx.switchTab({ url: '/pages/profile/index' })
  },
})
