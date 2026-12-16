import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Download, RefreshCw, Search, X } from 'lucide-react'
import { Link, useSearchParams } from '../router'
import { useAuth } from '../auth/AuthContext'
import { hasPremiumAccess } from '../auth/access'
import type { MeUser } from '../api/types'
import { fetchPlayerComparison, newPointsVisit, fetchLocalCrossMemberHistory, fetchLocalSearch, fetchOwnedCrossGuild, fetchOwnedCrossRegions } from '../localData/client'
import type { LocalSearchAlliance } from '../localData/types'
import type { OwnedCrossAlliance, OwnedCrossRegion } from '../localData/ownedCrossRegions'
import {
  ALL_ALLIANCE_TAGS,
  buildAllianceTagFilterOptions,
  filterOwnedCrossRegions,
  NO_ALLIANCE_TAG,
} from './crossServersViewModel'
import { ComparisonPanel } from '../features/playerCompare/ComparisonPanel'
import { AvailableTrendDatePicker } from './AvailableTrendDatePicker'
import { downloadBlob, downloadComparisonPng, exportCsv } from '../features/playerCompare/export'
import {
  ATTRIBUTES, GROUPS, addPlayer, captureTime, createView, dateLabel, fromGuildMember, fromMemberHistory, fromSearchMember, historyRecords, normalizeValues,
  readCompareSeed, timeLabel, uiColor, visibleAttributes,
  type ComparePlayer, type CompareSnapshot, type GroupKey,
} from '../features/playerCompare/model'
import { emptyStore, readLineup, readStore, writeLineup, writeStore, type CompareStore } from '../features/playerCompare/storage'
import '../styles/playerCompare.css'

type SearchMode = 'player' | 'guild' | 'region' | 'mine'
const MODES: { key: SearchMode; label: string; placeholder: string }[] = [
  { key: 'player', label: '搜玩家', placeholder: '输入玩家昵称' },
  { key: 'guild', label: '搜妖盟', placeholder: '输入妖盟名称' },
  { key: 'region', label: '按联盟选人', placeholder: '输入联盟、妖盟或服号' },
  { key: 'mine', label: '我的妖盟', placeholder: '' },
]

type SelectedGuild = OwnedCrossAlliance & { regionLabel: string; displayName?: string; displayMeta?: string }

type FilterOption = {
  key: string
  name: string
  detail?: string
  count?: number
  color?: string
}

function toggleFilterKey(selected: string[], key: string) {
  if (key === ALL_ALLIANCE_TAGS) return selected.includes(key) ? [] : [key]
  const next = selected.filter((item) => item !== ALL_ALLIANCE_TAGS)
  return next.includes(key) ? next.filter((item) => item !== key) : [...next, key]
}

function FilterPopover({
  label,
  disabled,
  options,
  selectedKeys,
  onApply,
}: {
  label: string
  disabled?: boolean
  options: FilterOption[]
  selectedKeys: string[]
  onApply: (keys: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(selectedKeys)
  const panelRef = useRef<HTMLDivElement>(null)
  const selectedNames = options.filter((option) => selectedKeys.includes(option.key)).map((option) => option.name)
  const summary = selectedNames.length === 0 ? '请选择' : selectedNames.length === 1 ? selectedNames[0] : `已选 ${selectedNames.length} 项`

  useEffect(() => {
    if (!open) setDraft(selectedKeys)
  }, [open, selectedKeys])

  useEffect(() => {
    if (!open) return
    function closeOnOutside(event: MouseEvent) {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', closeOnOutside)
    return () => document.removeEventListener('mousedown', closeOnOutside)
  }, [open])

  return <div className="pc-filter-control" ref={panelRef}>
    <button type="button" className="pc-filter-trigger" aria-label={label} aria-expanded={open} disabled={disabled} onClick={() => setOpen(true)}>
      <span>{label}</span><strong>{summary}</strong>
    </button>
    {open && <div className="pc-filter-popover" role="dialog" aria-label={`${label}面板`}>
      <div className="pc-filter-popover-heading"><strong>{label}</strong><span>{selectedKeys.length ? `已选 ${selectedKeys.length} 项` : '全部'}</span></div>
      <div className="pc-filter-options" role="group" aria-label={`${label}选项`}>
        {options.map((option) => <label className="pc-filter-option" data-filter-option-key={option.key} key={option.key}>
          <input type="checkbox" checked={draft.includes(option.key)} onChange={() => setDraft((current) => toggleFilterKey(current, option.key))} />
          <span className="pc-filter-option-copy"><strong>{option.name}</strong>{option.detail && <small>{option.detail}</small>}</span>
        </label>)}
        {!options.length && <div className="pc-empty-mini">暂无可选项</div>}
      </div>
      <div className="pc-filter-actions"><button type="button" className="pc-filter-clear" onClick={() => setDraft([])}>清空</button><span /><button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>取消</button><button type="button" className="btn btn-sm" onClick={() => { onApply(draft); setOpen(false) }}>确定</button></div>
    </div>}
  </div>
}

function selectedGuildFromSearch(guild: LocalSearchAlliance): SelectedGuild {
  return {
    id: `${guild.regionId}/${guild.unionId}`,
    name: guild.name,
    unionId: guild.unionId,
    sourceRegionId: guild.regionId,
    totalPower: guild.totalPower,
    rank: guild.rank,
    memberCount: guild.memberCount,
    allianceTag: null,
    regionLabel: guild.regionName,
  }
}

function selectedGuildFromUser(user: MeUser): SelectedGuild {
  return {
    id: `${user.region_id}/${user.union_id}`,
    name: user.alliance_name || '我的妖盟',
    unionId: user.union_id,
    sourceRegionId: user.region_id,
    totalPower: user.total_power,
    rank: null,
    memberCount: 0,
    allianceTag: null,
    regionLabel: user.region_name,
  }
}

function guildOptionKey(guild: Pick<OwnedCrossAlliance, 'sourceRegionId' | 'unionId'>) {
  return `${guild.sourceRegionId}/${guild.unionId}`
}

function MemberDialog({
  guild,
  busy,
  candidates,
  memberFilter,
  players,
  onFilterChange,
  onClose,
  onAdd,
}: {
  guild: SelectedGuild
  busy: boolean
  candidates: ComparePlayer[]
  memberFilter: string
  players: ComparePlayer[]
  onFilterChange: (value: string) => void
  onClose: () => void
  onAdd: (player: ComparePlayer) => void
}) {
  const needle = memberFilter.trim().toLowerCase()
  const filtered = candidates.filter((player) => !needle || `${player.name} ${player.server} ${player.guild}`.toLowerCase().includes(needle))
  return <div className="pc-member-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <section className="pc-member-dialog" role="dialog" aria-modal="true" aria-labelledby="pc-member-dialog-title">
      <header className="pc-member-dialog-heading"><div><span className="pc-muted">妖盟成员</span><h2 id="pc-member-dialog-title">{guild.displayName || guild.name}</h2><p>{guild.displayMeta || `${guild.regionLabel} · #${guild.unionId}`}</p></div><button type="button" className="pc-member-dialog-close" aria-label="关闭妖盟成员名单" onClick={onClose}><X size={18} /></button></header>
      {busy && <p className="pc-muted" role="status">读取中…</p>}
      {!busy && <input aria-label="筛选妖盟成员" placeholder="筛选成员昵称" value={memberFilter} onChange={(event) => onFilterChange(event.target.value)} maxLength={100} />}
      {!busy && <div className="pc-member-grid" aria-label="妖盟内成员名单">{filtered.map((player) => {
        const selected = players.some((item) => item.id === player.id)
        return <button className="pc-member-card" type="button" key={player.id} disabled={selected || players.length >= 4} onClick={() => onAdd(player)}><span><strong>{player.name}</strong><small>{player.server} · {player.guild}</small></span><span>{player.power}<small>{selected ? '已加入' : '加入对比 ＋'}</small></span></button>
      })}{!filtered.length && <div className="pc-empty-mini">没有匹配成员</div>}</div>}
    </section>
  </div>
}

function initialStore(userId: number) {
  try { return readStore(window.localStorage, userId) }
  catch { return { ...emptyStore(), blocked: true, warning: '本地存储不可用，关注项仅本页有效' } }
}
function initialLineup(userId: number) {
  try { return readLineup(window.sessionStorage, userId) } catch { return [] }
}

export function PlayerComparePage() {
  const { user } = useAuth()
  // Keyed by account: never carry the previous account's in-memory records across a login switch.
  if (!user || (!hasPremiumAccess(user.role) && !user.personalPointsAvailable)) return null
  return <PlayerCompareWorkspace key={user.id} user={user} />
}

function PlayerCompareWorkspace({ user }: { user: MeUser }) {
  const pointsAccess = !hasPremiumAccess(user.role)
  const [params] = useSearchParams()
  const seedQuery = params.toString()
  const [store, setStore] = useState(() => initialStore(user.id))
  const storeRef = useRef(store)
  const [players, setPlayers] = useState(() => initialLineup(user.id))
  const playersRef = useRef(players)
  const [mode, setMode] = useState<SearchMode>('player')
  const [query, setQuery] = useState('')
  const [candidates, setCandidates] = useState<ComparePlayer[]>([])
  const [alliances, setAlliances] = useState<LocalSearchAlliance[]>([])
  const [regions, setRegions] = useState<OwnedCrossRegion[]>([])
  const [mountainRange, setMountainRange] = useState({ minSid: 1, maxSid: 1 })
  const [allianceTags, setAllianceTags] = useState<string[]>([])
  const [selectedGuildKeys, setSelectedGuildKeys] = useState<string[]>([])
  const [selectedGuild, setSelectedGuild] = useState<SelectedGuild | null>(null)
  const [memberDialogOpen, setMemberDialogOpen] = useState(false)
  const [memberFilter, setMemberFilter] = useState('')
  const [busy, setBusy] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [searched, setSearched] = useState(false)
  const [limited, setLimited] = useState(false)
  const [comparisonMode, setComparisonMode] = useState<'players' | 'history'>('players')
  const [group, setGroup] = useState<GroupKey>('common')
  const [focusId, setFocusId] = useState('')
  const [historyKey, setHistoryKey] = useState('')
  const [historyDatePicker, setHistoryDatePicker] = useState<'base' | 'target' | null>(null)
  const [baseId, setBaseId] = useState('')
  const [targetId, setTargetId] = useState('')
  const [historyFocus, setHistoryFocus] = useState('')
  const [databaseHistory, setDatabaseHistory] = useState<CompareSnapshot[]>([])
  const [comparison, setComparison] = useState<ComparePlayer[]>([])
  const searchRef = useRef<HTMLInputElement>(null)
  const requestRef = useRef<AbortController | null>(null)
  const exportRef = useRef<AbortController | null>(null)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    const title = document.title; document.title = '玩家属性对比 · 问鼎台'
    return () => {
      mounted.current = false; requestRef.current?.abort(); exportRef.current?.abort(); document.title = title
    }
  }, [])

  const changePlayers = useCallback((next: ComparePlayer[]) => {
    playersRef.current = next; setPlayers(next); setComparison([])
    try { return writeLineup(window.sessionStorage, user.id, next) }
    catch { return '阵容仅本页有效' }
  }, [user.id])

  const add = useCallback((player: ComparePlayer) => {
    const current = playersRef.current
    if (current.some((item) => item.id === player.id)) { setMessage('该玩家已在阵容中'); return }
    if (current.length >= 4) { setMessage('最多同时对比 4 位玩家'); return }
    const warning = changePlayers(addPlayer(current, player))
    setFocusId(player.id); setMessage(warning || `已加入 ${player.name}`)
  }, [changePlayers])

  const runRequest = useCallback(async (action: (signal: AbortSignal) => Promise<void>) => {
    requestRef.current?.abort()
    const controller = new AbortController(); requestRef.current = controller
    setBusy(true); setError('')
    try { await action(controller.signal) }
    catch (reason) {
      if (!controller.signal.aborted && mounted.current) setError(reason instanceof Error ? reason.message : '读取玩家数据失败')
    } finally {
      if (mounted.current && requestRef.current === controller) setBusy(false)
    }
  }, [])

  useEffect(() => {
    let seed: ReturnType<typeof readCompareSeed>
    try { seed = readCompareSeed(new URLSearchParams(seedQuery)) }
    catch (reason) { setError((reason as Error).message); return }
    if (!seed) return
    const selected = seed
    void runRequest(async (signal) => {
      const data = await fetchOwnedCrossGuild(selected.regionId, selected.unionId, { signal, selection: pointsAccess })
      if (signal.aborted || !mounted.current) return
      const member = data.members.find((item) => String(item.id) === selected.memberId)
      if (!member) throw new Error('该玩家不在当前妖盟记录中，请重新搜索')
      add(fromGuildMember(member, data))
    })
    return () => requestRef.current?.abort()
  }, [seedQuery, runRequest, add, pointsAccess])

  function generateComparison() {
    if (comparisonMode === 'history') return loadDatabaseHistory(actualHistoryKey)
    const current = playersRef.current
    if (current.length < 2) return
    setComparison([])
    void runRequest(async signal => {
      const { rows } = await fetchPlayerComparison(current.map(player => `${player.regionId}/${player.unionId}/${player.playerId}`), { signal, visit: newPointsVisit() })
      if (signal.aborted || playersRef.current !== current) return
      setComparison(current.map((player, index) => ({ ...player,
        capturedAt: captureTime(rows[index].capturedAt), values: normalizeValues(rows[index].member, true),
      })))
    })
  }

  function commit(next: CompareStore) {
    let warning: string
    try { warning = writeStore(window.localStorage, user.id, next) }
    catch { warning = '本地写入失败，修改仅本页有效' }
    const updated = { ...next, warning }; storeRef.current = updated; setStore(updated)
    return !warning
  }

  function clearResults() {
    requestRef.current?.abort()
    setCandidates([]); setAlliances([]); setRegions([]); setSearched(false); setLimited(false)
    setMemberFilter(''); setAllianceTags([]); setSelectedGuildKeys([])
    setSelectedGuild(null); setMemberDialogOpen(false)
    setHistoryKey(''); setBaseId(''); setTargetId(''); setDatabaseHistory([])
  }
  function closeMemberDialog() {
    requestRef.current?.abort(); setBusy(false); setCandidates([]); setMemberFilter(''); setSelectedGuildKeys([])
    setSelectedGuild(null); setMemberDialogOpen(false)
  }
  function loadGuild(region: number, union: string, dialogGuild?: SelectedGuild) {
    if (dialogGuild) {
      setCandidates([]); setMemberFilter(''); setSelectedGuildKeys([guildOptionKey(dialogGuild)]); setSelectedGuild(dialogGuild); setMemberDialogOpen(true)
    }
    return runRequest(async (signal) => {
      const data = await fetchOwnedCrossGuild(region, union, { signal, selection: pointsAccess })
      if (signal.aborted || !mounted.current) return
      setCandidates(data.members.map((member) => fromGuildMember(member, data))); setSearched(true); setLimited(false)
    })
  }
  function loadGuilds(guilds: SelectedGuild[]) {
    if (!guilds.length) {
      setCandidates([]); setSelectedGuild(null); setMemberDialogOpen(false); return
    }
    const first = guilds[0]
    const dialogGuild: SelectedGuild = guilds.length === 1 ? first : {
      ...first,
      displayName: `已选 ${guilds.length} 个妖盟`,
      displayMeta: guilds.map((guild) => `${guild.name} · ${guild.regionLabel}`).join('、'),
    }
    setCandidates([]); setMemberFilter(''); setSelectedGuild(dialogGuild); setMemberDialogOpen(true)
    void runRequest(async (signal) => {
      const results = await Promise.all(guilds.map(async (guild) => ({
        guild,
        data: await fetchOwnedCrossGuild(guild.sourceRegionId, guild.unionId, { signal, selection: pointsAccess }),
      })))
      if (signal.aborted || !mounted.current) return
      const merged = new Map<string, ComparePlayer>()
      for (const result of results) {
        for (const member of result.data.members) {
          const player = fromGuildMember(member, result.data)
          if (!merged.has(player.id)) merged.set(player.id, player)
        }
      }
      setCandidates([...merged.values()]); setSearched(true); setLimited(false)
    })
  }
  function chooseMode(next: SearchMode) {
    requestRef.current?.abort(); setBusy(false); setMode(next); setQuery(''); clearResults(); setError('')
    if (next === 'mine' && user.region_id > 0 && user.union_id) {
      void loadGuild(user.region_id, user.union_id, selectedGuildFromUser(user))
    }
    if (next === 'region') void runRequest(async (signal) => {
      const data = await fetchOwnedCrossRegions({ all: true }, { signal })
      if (!signal.aborted && mounted.current) {
        setRegions(data.rows)
        setMountainRange({ minSid: data.mountains?.minSid ?? 1, maxSid: data.mountains?.maxSid ?? 1 })
        setSearched(true); setLimited(false)
      }
    })
  }
  function search(event: FormEvent) {
    event.preventDefault()
    const text = query.trim()
    if (!text) { setError('请输入搜索关键词'); return }
    if (mode === 'region') { setError(''); setSearched(true); return }
    clearResults()
    void runRequest(async (signal) => {
      const data = await fetchLocalSearch(text, mode === 'guild' ? 'alliances' : 'members', 20, undefined, 0, { signal, selection: pointsAccess })
      if (signal.aborted || !mounted.current) return
      if (mode === 'guild') setAlliances(data.alliances)
      else setCandidates(data.members.map(fromSearchMember))
      setLimited(mode === 'guild' ? data.alliances.length >= 20 : (data.memberTotal || 0) > data.members.length)
      setSearched(true)
    })
  }

  function refreshPlayers() {
    const current = playersRef.current
    if (pointsAccess) return generateComparison()
    if (!current.length) return
    void runRequest(async (signal) => {
      const groups = new Map(current.map((player) => [`${player.regionId}/${player.unionId}`, player]))
      const result = await Promise.all([...groups.entries()].map(async ([key, player]) => {
        try { return { key, data: await fetchOwnedCrossGuild(player.regionId, player.unionId, { signal }) } }
        catch { return { key, data: null } }
      }))
      if (signal.aborted || !mounted.current) return
      let refreshed = 0
      const next = playersRef.current.map((player) => {
        const data = result.find((item) => item.key === `${player.regionId}/${player.unionId}`)?.data
        const member = data?.members.find((item) => String(item.id) === player.playerId)
        if (!data || !member) return player
        refreshed += 1; return { ...fromGuildMember(member, data), colorIndex: player.colorIndex }
      })
      const warning = changePlayers(next)
      setMessage(warning || (refreshed === next.length ? '已读取最新采集记录' : `已更新 ${refreshed} 位，其余暂不可用，保留原记录`))
    })
  }

  function loadDatabaseHistory(playerId: string) {
    const player = playersRef.current.find((item) => item.id === playerId)
    setHistoryKey(playerId); setBaseId(''); setTargetId(''); setDatabaseHistory([]); setHistoryDatePicker(null)
    if (!player) return
    void runRequest(async (signal) => {
      const rows = pointsAccess
        ? await fetchLocalCrossMemberHistory(player.regionId, player.unionId, player.playerId, 0, { signal, visit: newPointsVisit() }, true, true)
        : await fetchLocalCrossMemberHistory(player.regionId, player.unionId, player.playerId, 0, { signal }, true)
      if (signal.aborted || !mounted.current) return
      const records = rows.map((row, index) => fromMemberHistory(player, row, index)).filter((record): record is CompareSnapshot => record != null)
      setDatabaseHistory(records)
      setMessage(records.length ? '' : '暂无数据库历史记录')
    })
  }

  const attrs = useMemo(() => visibleAttributes(group, store.favorites), [group, store.favorites])
  const identities = useMemo(() => {
    return players.map((player) => ({ id: player.id, name: player.name, server: player.server }))
  }, [players])
  const actualHistoryKey = identities.some((item) => item.id === historyKey) ? historyKey : identities[0]?.id || ''
  const records = useMemo(() => historyRecords(databaseHistory, actualHistoryKey), [databaseHistory, actualHistoryKey])
  // Keep each controlled select tied to a valid record ID. The previous code
  // rendered a derived fallback object, which could overwrite an empty or
  // stale selection during reconciliation and make the control look inert.
  const activeTargetId = records.some((record) => record.id === targetId) ? targetId : records.at(-1)?.id || ''
  const activeBaseId = records.some((record) => record.id === baseId && record.id !== activeTargetId)
    ? baseId : records.find((record) => record.id !== activeTargetId)?.id || ''
  const target = records.find((record) => record.id === activeTargetId)
  const base = records.find((record) => record.id === activeBaseId)
  const historyDate = (record: CompareSnapshot | undefined) => record ? dateLabel(record.capturedAt) : ''
  const historyDates = useMemo(() => [...new Set(records.map((record) => historyDate(record)).filter((value) => /^\d{4}-\d{2}-\d{2}$/.test(value)))], [records])

  function selectHistoryDate(kind: 'base' | 'target', value: string) {
    const selected = records.find((record) => historyDate(record) === value)
    if (!selected) {
      setMessage('该日期暂无数据库历史记录')
      return
    }
    if (kind === 'base') {
      setBaseId(selected.id)
      if (selected.id === activeTargetId) setTargetId(activeBaseId)
    } else {
      setTargetId(selected.id)
      if (selected.id === activeBaseId) setBaseId(activeTargetId)
    }
  }
  const pair = useMemo(() => comparisonMode === 'history' && base && target ? { base, target } : null, [comparisonMode, base, target])
  const groupName = GROUPS.find((item) => item.key === group)?.name || '全部属性'
  const snapshots = pointsAccess ? comparison : players
  const view = useMemo(() => createView(comparisonMode === 'history' ? [] : snapshots, attrs, groupName, pair), [snapshots, comparisonMode, attrs, groupName, pair])
  const requestedFocus = comparisonMode === 'history' ? historyFocus : focusId
  const actualFocus = view.stats.players.some((player) => player.id === requestedFocus) ? requestedFocus : view.stats.players.at(-1)?.id || ''
  const ready = view.stats.players.length >= 2 && attrs.length > 0
  const allianceTagOptions = useMemo(() => buildAllianceTagFilterOptions(regions), [regions])
  const allianceOptions = useMemo(() => {
    const allGuilds = regions.flatMap((region) => region.alliances)
    const untaggedGuilds = allGuilds.filter((guild) => !guild.allianceTag)
    return [
      { key: ALL_ALLIANCE_TAGS, name: '全部联盟', color: '', minSid: mountainRange.minSid, maxSid: mountainRange.maxSid, count: allGuilds.length },
      { key: NO_ALLIANCE_TAG, name: '无联盟', color: '', minSid: mountainRange.minSid, maxSid: mountainRange.maxSid, count: untaggedGuilds.length },
      ...allianceTagOptions,
    ]
  }, [allianceTagOptions, mountainRange.maxSid, mountainRange.minSid, regions])
  const filteredRegions = useMemo(() => {
    if (!allianceTags.length) return []
    const merged = new Map<number, OwnedCrossRegion>()
    for (const tag of allianceTags) {
      for (const region of filterOwnedCrossRegions(regions, {
        query,
        minSid: mountainRange.minSid,
        maxSid: mountainRange.maxSid,
        allianceTag: tag,
      })) {
        const current = merged.get(region.id)
        if (!current) { merged.set(region.id, region); continue }
        const guilds = new Map(current.alliances.map((guild) => [guildOptionKey(guild), guild]))
        region.alliances.forEach((guild) => guilds.set(guildOptionKey(guild), guild))
        merged.set(region.id, { ...current, alliances: [...guilds.values()] })
      }
    }
    return [...merged.values()]
  }, [allianceTags, mountainRange.maxSid, mountainRange.minSid, query, regions])
  const selectableGuilds = useMemo(() => filteredRegions.flatMap((region) => (
    region.alliances.map((guild) => ({ ...guild, regionLabel: region.label }))
  )).filter((guild, index, all) => all.findIndex((item) => guildOptionKey(item) === guildOptionKey(guild)) === index), [filteredRegions])
  const guildFilterOptions = useMemo<FilterOption[]>(() => selectableGuilds.map((guild) => ({
    key: guildOptionKey(guild),
    name: guild.name,
    detail: `${guild.regionLabel} · ${guild.memberCount} 个成员`,
    count: guild.memberCount,
    color: guild.allianceTag?.color,
  })), [selectableGuilds])
  const filteredCandidates = useMemo(() => {
    const needle = memberFilter.trim().toLowerCase()
    return candidates.filter((player) => !needle || `${player.name} ${player.server} ${player.guild}`.toLowerCase().includes(needle))
  }, [candidates, memberFilter])

  function selectAlliance(nextTags: string[]) {
    requestRef.current?.abort(); setBusy(false); setAllianceTags(nextTags); setSelectedGuildKeys([])
    setCandidates([]); setMemberFilter(''); setSelectedGuild(null); setMemberDialogOpen(false)
  }

  function selectGuild(nextKeys: string[]) {
    const guilds = selectableGuilds.filter((item) => nextKeys.includes(guildOptionKey(item)))
    setSelectedGuildKeys(nextKeys)
    loadGuilds(guilds)
  }

  async function exportImage() {
    if (exportRef.current || !ready) return
    const controller = new AbortController(); exportRef.current = controller; setExporting(true)
    try { await downloadComparisonPng(view, controller.signal); if (mounted.current) setMessage('已导出 PNG 图片') }
    catch (reason) { if (!controller.signal.aborted && mounted.current) setError(reason instanceof Error ? reason.message : '图片导出失败') }
    finally { if (exportRef.current === controller) exportRef.current = null; if (mounted.current) setExporting(false) }
  }

  return <div className="player-compare-page">
    <div className="pc-heading"><h1>玩家属性对比</h1><div className="pc-actions">
      {!pointsAccess && <button type="button" className="btn btn-ghost btn-sm" disabled={!players.length || busy} onClick={refreshPlayers}><RefreshCw size={15} />刷新数据</button>}
      <button type="button" className="btn btn-ghost btn-sm" disabled={!players.length} onClick={() => { changePlayers([]); setFocusId(''); setDatabaseHistory([]); setMessage('已清空阵容') }}>清空阵容</button>
      {!pointsAccess && <button type="button" className="btn btn-ghost btn-sm" disabled={!view.stats.players.length || !attrs.length} onClick={() => downloadBlob(new Blob([exportCsv(view)], { type: 'text/csv;charset=utf-8' }), pair ? '玩家属性对比_历史.csv' : '玩家属性对比.csv')}>导出数据</button>}
      {!pointsAccess && <button type="button" className="btn btn-sm" disabled={!ready || exporting} onClick={() => void exportImage()}><Download size={15} />{exporting ? '生成中…' : '导出图片'}</button>}
    </div></div>

    <section className="pc-selector" aria-label="选择对比玩家">
      <div className="pc-selector-row"><div className="pc-segments" role="group" aria-label="选择方式">{MODES.map((item) => <button type="button" key={item.key} aria-pressed={mode === item.key} onClick={() => chooseMode(item.key)}>{item.label}</button>)}</div><span className="pc-muted">已选 {players.length} / 4</span></div>
      {mode !== 'mine' ? <form className="pc-search" onSubmit={search}><label className="sr-only" htmlFor="pc-search">{MODES.find((item) => item.key === mode)?.label}</label>
        <input id="pc-search" ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)} maxLength={100} placeholder={MODES.find((item) => item.key === mode)?.placeholder} />
        <button className="btn btn-sm" disabled={busy} type="submit"><Search size={16} />搜索</button></form>
        : !user.region_id || !user.union_id ? <p className="pc-muted">请先到<Link to="/me">个人中心</Link>绑定妖盟。</p> : <button type="button" className="btn btn-ghost btn-sm pc-reload-guild" disabled={busy} onClick={() => void loadGuild(user.region_id, user.union_id)}>重新读取我的妖盟</button>}
      {mode === 'region' && regions.length > 0 && <div className="pc-region-fields">
        <FilterPopover label="按联盟筛选" options={allianceOptions.map((option) => ({
          key: option.key,
          name: option.name,
          detail: `${option.minSid}–${option.maxSid} 山头 · ${option.count} 个妖盟`,
          count: option.count,
          color: option.color,
        }))} selectedKeys={allianceTags} onApply={selectAlliance} />
        <FilterPopover label="按妖盟筛选" disabled={!allianceTags.length || busy} options={guildFilterOptions} selectedKeys={selectedGuildKeys} onApply={selectGuild} />
      </div>}
      {alliances.length > 0 && <div className="pc-guild-results" aria-label="妖盟搜索结果">{alliances.map((guild) => <button type="button" key={`${guild.regionId}/${guild.unionId}`} disabled={busy} onClick={() => void loadGuild(guild.regionId, guild.unionId, selectedGuildFromSearch(guild))}><strong>{guild.name}</strong><small>{guild.regionName}</small></button>)}</div>}
      {busy && <p className="pc-muted" role="status">读取中…</p>}
      {mode !== 'region' && !memberDialogOpen && candidates.length > 0 && <div className="pc-results"><input aria-label="筛选已加载成员" placeholder="筛选成员昵称" value={memberFilter} onChange={(event) => setMemberFilter(event.target.value)} maxLength={100} />
        <div className="pc-result-list" aria-label="可添加玩家">{filteredCandidates.map((player) => {
          const selected = players.some((item) => item.id === player.id)
          return <button type="button" key={player.id} disabled={selected || players.length >= 4} onClick={() => add(player)}><span><strong>{player.name}</strong><small>{player.server} · {player.guild}</small></span><span>{player.power}<small>{selected ? '已加入' : '加入对比 ＋'}</small></span></button>
        })}{!filteredCandidates.length && <div className="pc-empty-mini">没有匹配成员</div>}</div></div>}
      {searched && !busy && ((mode === 'region' && allianceTags.length > 0 && !selectableGuilds.length) || (mode !== 'region' && !candidates.length && !alliances.length)) && <div className="pc-empty-mini">未找到匹配记录</div>}
      {limited && <p className="pc-muted">仅显示部分结果，请细化关键词。</p>}
    </section>

    {memberDialogOpen && selectedGuild && <MemberDialog guild={selectedGuild} busy={busy} candidates={candidates} memberFilter={memberFilter} players={players} onFilterChange={setMemberFilter} onClose={closeMemberDialog} onAdd={add} />}

    <div className="pc-slots" aria-label="已选玩家">{players.map((player) => <article className={`pc-player ${comparisonMode === 'players' ? player.id === actualFocus ? 'pc-active' : 'pc-dim' : ''}`} key={player.id} style={{ borderColor: uiColor(player.colorIndex) }}>
      <button className="pc-remove" type="button" aria-label={`移除${player.name}`} onClick={() => changePlayers(playersRef.current.filter((item) => item.id !== player.id))}><X size={15} /></button>
      <button className="pc-player-name" type="button" title={`属性采集：${timeLabel(player.capturedAt)}`} onClick={() => comparisonMode === 'history' ? (setHistoryKey(player.id), setBaseId(''), setTargetId('')) : setFocusId(player.id)}>{player.name}</button>
      <div><span>LV {player.level ?? '—'}</span><strong>{player.power}</strong></div><div><span>{player.guild}</span><span>{player.server}</span></div>
    </article>)}{Array.from({ length: 4 - players.length }, (_, index) => <button type="button" className="pc-slot-empty" key={`empty-${index}`} onClick={() => { if (mode === 'mine') chooseMode('player'); searchRef.current?.focus() }}>＋ 添加玩家</button>)}</div>

    <section className="pc-panel pc-controls" aria-label="对比方式和属性筛选"><div className="pc-selector-row"><div className="pc-segments" role="group" aria-label="对比方式">
      <button type="button" aria-pressed={comparisonMode === 'players'} onClick={() => { setComparisonMode('players'); setHistoryDatePicker(null); requestRef.current?.abort(); setDatabaseHistory([]) }}>玩家对比</button><button type="button" aria-pressed={comparisonMode === 'history'} onClick={() => { setComparisonMode('history'); setHistoryDatePicker(null); if (!pointsAccess) loadDatabaseHistory(actualHistoryKey) }}>历史对比</button>
    </div></div>
      {comparisonMode === 'history' && <><div className="pc-history-fields"><label>玩家 / 服务器<select value={actualHistoryKey} onChange={(event) => { if (pointsAccess) { requestRef.current?.abort(); setBusy(false); setHistoryKey(event.target.value); setDatabaseHistory([]); setHistoryDatePicker(null) } else loadDatabaseHistory(event.target.value) }}><option value="" disabled>选择玩家</option>{identities.map((item) => <option value={item.id} key={item.id}>{item.name} / {item.server}</option>)}</select></label>
        <div className="pc-history-date-range"><AvailableTrendDatePicker label="A · 基准日期" value={historyDate(base)} otherDate={historyDate(target)} endpoint="start" availableDates={historyDates} disabled={records.length < 2} open={historyDatePicker === 'base'} onOpenChange={(open) => setHistoryDatePicker(open ? 'base' : null)} onChange={(date) => selectHistoryDate('base', date)} /><span className="pc-history-range-separator" aria-hidden="true">至</span><AvailableTrendDatePicker label="B · 对比日期" value={historyDate(target)} otherDate={historyDate(base)} endpoint="end" availableDates={historyDates} disabled={!records.length} open={historyDatePicker === 'target'} alignEnd onOpenChange={(open) => setHistoryDatePicker(open ? 'target' : null)} onChange={(date) => selectHistoryDate('target', date)} /></div>
        </div></>}
      {pointsAccess && <button type="button" className="btn btn-sm" disabled={busy || (comparisonMode === 'history' ? !actualHistoryKey : players.length < 2)} onClick={generateComparison}>生成对比 · 1 积分</button>}
      <div className="pc-groups" role="group" aria-label="属性分组">{GROUPS.map((item) => <button type="button" key={item.key} aria-pressed={group === item.key} onClick={() => setGroup(item.key)}>{item.name}{item.key === 'focus' ? ` · ${store.favorites.length}` : ''}</button>)}</div>
      <details className="pc-favorites"><summary>编辑关注项（{store.favorites.length}）</summary><div className="pc-favorite-toggles" role="group" aria-label="编辑关注项">
        {GROUPS.map((item) => {
          if (!('keys' in item) || item.key === 'common') return null
          const options = visibleAttributes(item.key, [])
          const count = options.filter((attr) => store.favorites.includes(attr.key)).length
          return <details className="pc-favorite-section" key={item.key}>
            <summary>{item.name}<span>{count} / {options.length}</span></summary>
            <div>{options.map((attr) => <button className="pc-favorite-toggle" data-attribute-key={attr.key} type="button" key={attr.key} aria-pressed={store.favorites.includes(attr.key)} onClick={() => {
              const wanted = new Set(storeRef.current.favorites)
              if (wanted.has(attr.key)) wanted.delete(attr.key)
              else wanted.add(attr.key)
              commit({ ...storeRef.current, favorites: ATTRIBUTES.filter((item) => wanted.has(item.key)).map((item) => item.key) })
            }}>{attr.name}</button>)}</div>
          </details>
        })}
      </div></details>
    </section>
    {store.warning && <p className="pc-warning" role="alert">{store.warning}</p>}
    {error && <p className="pc-error" role="alert">{error}</p>}
    {message && <p className="pc-feedback" role="status">{message}</p>}
    {ready ? <ComparisonPanel view={view} focusId={actualFocus} onFocus={comparisonMode === 'history' ? setHistoryFocus : setFocusId} />
      : <div className="pc-panel pc-empty">{!attrs.length ? '请选择关注属性' : comparisonMode === 'history' ? '请选择同一玩家的两条数据库历史记录' : '选择 2 至 4 位玩家开始对比'}</div>}
  </div>
}
