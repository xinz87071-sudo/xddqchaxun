import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Download, RefreshCw, Search, X } from 'lucide-react'
import { Link, useSearchParams } from '../router'
import { useAuth } from '../auth/AuthContext'
import type { MeUser } from '../api/types'
import { fetchLocalSearch, fetchOwnedCrossGuild, fetchOwnedCrossRegions } from '../localData/client'
import type { LocalSearchAlliance } from '../localData/types'
import type { OwnedCrossAlliance, OwnedCrossRegion } from '../localData/ownedCrossRegions'
import {
  ALL_ALLIANCE_TAGS,
  buildAllianceTagFilterOptions,
  filterOwnedCrossRegions,
  NO_ALLIANCE_TAG,
} from './crossServersViewModel'
import { ComparisonPanel } from '../features/playerCompare/ComparisonPanel'
import { downloadBlob, downloadComparisonPng, exportCsv } from '../features/playerCompare/export'
import {
  ATTRIBUTES, GROUPS, addPlayer, createView, fromGuildMember, fromSearchMember, historyRecords,
  makeSnapshot, mergeSnapshots, readCompareSeed, recordLabel, timeLabel, uiColor, visibleAttributes,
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

type SelectedGuild = OwnedCrossAlliance & { regionLabel: string }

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
      <header className="pc-member-dialog-heading"><div><span className="pc-muted">妖盟成员</span><h2 id="pc-member-dialog-title">{guild.name}</h2><p>{guild.regionLabel} · #{guild.unionId}</p></div><button type="button" className="pc-member-dialog-close" aria-label="关闭妖盟成员名单" onClick={onClose}><X size={18} /></button></header>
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
  catch { return { ...emptyStore(), blocked: true, warning: '本地存储不可用，快照仅本页有效' } }
}
function initialLineup(userId: number) {
  try { return readLineup(window.sessionStorage, userId) } catch { return [] }
}

export function PlayerComparePage() {
  const { user } = useAuth()
  // Keyed by account: never carry the previous account's in-memory records across a login switch.
  return user?.role === 'admin' ? <PlayerCompareWorkspace key={user.id} user={user} /> : null
}

function PlayerCompareWorkspace({ user }: { user: MeUser }) {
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
  const [allianceTag, setAllianceTag] = useState('')
  const [selectedGuildKey, setSelectedGuildKey] = useState('')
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
  const [group, setGroup] = useState<GroupKey>('all')
  const [focusId, setFocusId] = useState('')
  const [historyKey, setHistoryKey] = useState('')
  const [baseId, setBaseId] = useState('')
  const [targetId, setTargetId] = useState('')
  const [historyFocus, setHistoryFocus] = useState('')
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
    playersRef.current = next; setPlayers(next)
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
      const data = await fetchOwnedCrossGuild(selected.regionId, selected.unionId, { signal })
      if (signal.aborted || !mounted.current) return
      const member = data.members.find((item) => String(item.id) === selected.memberId)
      if (!member) throw new Error('该玩家不在当前妖盟记录中，请重新搜索')
      add(fromGuildMember(member, data))
    })
    return () => requestRef.current?.abort()
  }, [seedQuery, runRequest, add])

  function commit(next: CompareStore) {
    let warning: string
    try { warning = writeStore(window.localStorage, user.id, next) }
    catch { warning = '本地写入失败，修改仅本页有效' }
    const updated = { ...next, warning }; storeRef.current = updated; setStore(updated)
    return !warning
  }

  function saveSnapshots() {
    if (!playersRef.current.length) return
    const current = storeRef.current
    const result = mergeSnapshots(current.snapshots, playersRef.current.map((player) => makeSnapshot(player)))
    const saved = commit({ ...current, snapshots: result.snapshots })
    setMessage(!saved ? '快照仅本页有效，未写入本地' : result.added ? `已保存 ${result.added} 份快照` : '相同数据已保存，未重复创建历史')
  }

  function deleteSnapshot(record: CompareSnapshot) {
    if (!window.confirm(`删除 ${record.name} 的这份本地快照？\n${recordLabel(record)}`)) return
    const saved = commit({ ...storeRef.current, snapshots: storeRef.current.snapshots.filter((item) => item.id !== record.id) })
    setMessage(saved ? '已删除该快照' : '仅从本页移除，未能写入本地')
  }

  function clearResults() {
    requestRef.current?.abort()
    setCandidates([]); setAlliances([]); setRegions([]); setSearched(false); setLimited(false)
    setMemberFilter(''); setAllianceTag(''); setSelectedGuildKey('')
    setSelectedGuild(null); setMemberDialogOpen(false)
  }
  function closeMemberDialog() {
    requestRef.current?.abort(); setBusy(false); setCandidates([]); setMemberFilter(''); setSelectedGuildKey('')
    setSelectedGuild(null); setMemberDialogOpen(false)
  }
  function loadGuild(region: number, union: string, dialogGuild?: SelectedGuild) {
    if (dialogGuild) {
      setCandidates([]); setMemberFilter(''); setSelectedGuildKey(guildOptionKey(dialogGuild)); setSelectedGuild(dialogGuild); setMemberDialogOpen(true)
    }
    return runRequest(async (signal) => {
      const data = await fetchOwnedCrossGuild(region, union, { signal })
      if (signal.aborted || !mounted.current) return
      setCandidates(data.members.map((member) => fromGuildMember(member, data))); setSearched(true); setLimited(false)
    })
  }
  function chooseMode(next: SearchMode) {
    requestRef.current?.abort(); setBusy(false); setMode(next); setQuery(''); clearResults(); setError('')
    if (next === 'mine' && user.region_id > 0 && user.union_id) void loadGuild(user.region_id, user.union_id)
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
      const data = await fetchLocalSearch(text, mode === 'guild' ? 'alliances' : 'members', 20, undefined, 0, { signal })
      if (signal.aborted || !mounted.current) return
      if (mode === 'guild') setAlliances(data.alliances)
      else setCandidates(data.members.map(fromSearchMember))
      setLimited(mode === 'guild' ? data.alliances.length >= 20 : (data.memberTotal || 0) > data.members.length)
      setSearched(true)
    })
  }

  function refreshPlayers() {
    const current = playersRef.current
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

  const attrs = useMemo(() => visibleAttributes(group, store.favorites), [group, store.favorites])
  const identities = useMemo(() => {
    const map = new Map(players.map((player) => [player.id, { id: player.id, name: player.name, server: player.server }]))
    store.snapshots.forEach((record) => { if (!map.has(record.playerKey)) map.set(record.playerKey, { id: record.playerKey, name: record.name, server: record.server }) })
    return [...map.values()]
  }, [players, store.snapshots])
  const actualHistoryKey = identities.some((item) => item.id === historyKey) ? historyKey : identities[0]?.id || ''
  const records = useMemo(() => historyRecords(store.snapshots, actualHistoryKey), [store.snapshots, actualHistoryKey])
  // Keep each controlled select tied to a valid record ID. The previous code
  // rendered a derived fallback object, which could overwrite an empty or
  // stale selection during reconciliation and make the control look inert.
  const activeTargetId = records.some((record) => record.id === targetId) ? targetId : records.at(-1)?.id || ''
  const activeBaseId = records.some((record) => record.id === baseId && record.id !== activeTargetId)
    ? baseId : records.find((record) => record.id !== activeTargetId)?.id || ''
  const target = records.find((record) => record.id === activeTargetId)
  const base = records.find((record) => record.id === activeBaseId)
  const pair = useMemo(() => comparisonMode === 'history' && base && target ? { base, target } : null, [comparisonMode, base, target])
  const groupName = GROUPS.find((item) => item.key === group)?.name || '全部属性'
  const view = useMemo(() => createView(comparisonMode === 'history' ? [] : players, attrs, groupName, pair), [players, comparisonMode, attrs, groupName, pair])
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
  const filteredRegions = useMemo(() => allianceTag ? filterOwnedCrossRegions(regions, {
    query,
    minSid: mountainRange.minSid,
    maxSid: mountainRange.maxSid,
    allianceTag,
  }) : [], [allianceTag, mountainRange.maxSid, mountainRange.minSid, query, regions])
  const selectableGuilds = useMemo(() => filteredRegions.flatMap((region) => (
    region.alliances.map((guild) => ({ ...guild, regionLabel: region.label }))
  )), [filteredRegions])
  const filteredCandidates = useMemo(() => {
    const needle = memberFilter.trim().toLowerCase()
    return candidates.filter((player) => !needle || `${player.name} ${player.server} ${player.guild}`.toLowerCase().includes(needle))
  }, [candidates, memberFilter])

  function selectAlliance(nextTag: string) {
    requestRef.current?.abort(); setBusy(false); setAllianceTag(nextTag); setSelectedGuildKey('')
    setCandidates([]); setMemberFilter(''); setSelectedGuild(null); setMemberDialogOpen(false)
  }

  function selectGuild(nextKey: string) {
    const guild = selectableGuilds.find((item) => guildOptionKey(item) === nextKey)
    if (!guild) return
    setSelectedGuildKey(nextKey)
    void loadGuild(guild.sourceRegionId, guild.unionId, guild)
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
      <button type="button" className="btn btn-ghost btn-sm" disabled={!players.length || busy} onClick={refreshPlayers}><RefreshCw size={15} />刷新数据</button>
      <button type="button" className="btn btn-ghost btn-sm" disabled={!players.length} onClick={() => { changePlayers([]); setFocusId(''); setMessage('已清空阵容，历史快照保留') }}>清空阵容</button>
      <button type="button" className="btn btn-ghost btn-sm" disabled={!view.stats.players.length || !attrs.length} onClick={() => downloadBlob(new Blob([exportCsv(view)], { type: 'text/csv;charset=utf-8' }), pair ? '玩家属性对比_历史.csv' : '玩家属性对比.csv')}>导出数据</button>
      <button type="button" className="btn btn-sm" disabled={!ready || exporting} onClick={() => void exportImage()}><Download size={15} />{exporting ? '生成中…' : '导出图片'}</button>
    </div></div>

    <section className="pc-selector" aria-label="选择对比玩家">
      <div className="pc-selector-row"><div className="pc-segments" role="group" aria-label="选择方式">{MODES.map((item) => <button type="button" key={item.key} aria-pressed={mode === item.key} onClick={() => chooseMode(item.key)}>{item.label}</button>)}</div><span className="pc-muted">已选 {players.length} / 4</span></div>
      {mode !== 'mine' ? <form className="pc-search" onSubmit={search}><label className="sr-only" htmlFor="pc-search">{MODES.find((item) => item.key === mode)?.label}</label>
        <input id="pc-search" ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)} maxLength={100} placeholder={MODES.find((item) => item.key === mode)?.placeholder} />
        <button className="btn btn-sm" disabled={busy} type="submit"><Search size={16} />搜索</button></form>
        : !user.region_id || !user.union_id ? <p className="pc-muted">请先到<Link to="/me">个人中心</Link>绑定妖盟。</p> : <button type="button" className="btn btn-ghost btn-sm pc-reload-guild" disabled={busy} onClick={() => void loadGuild(user.region_id, user.union_id)}>重新读取我的妖盟</button>}
      {mode === 'region' && regions.length > 0 && <div className="pc-region-fields">
        <label className="pc-choice-select"><span>联盟 <small>按跨服页联盟筛选</small></span><select aria-label="选择联盟" value={allianceTag} onChange={(event) => selectAlliance(event.target.value)}><option value="">请选择联盟</option>{allianceOptions.map((option) => <option value={option.key} key={option.key}>{option.name} · {option.minSid}–{option.maxSid} 山头 · {option.count} 个妖盟</option>)}</select></label>
        <label className="pc-choice-select"><span>妖盟 <small>{allianceTag ? '选择后查看成员' : '请先选择联盟'}</small></span><select aria-label="选择妖盟" value={selectedGuildKey} disabled={!allianceTag || busy} onChange={(event) => selectGuild(event.target.value)}><option value="">{allianceTag ? (selectableGuilds.length ? '请选择妖盟' : '当前联盟没有妖盟') : '请先选择联盟'}</option>{selectableGuilds.map((guild) => <option value={guildOptionKey(guild)} key={guildOptionKey(guild)}>{guild.name} · {guild.regionLabel} · {guild.memberCount} 人 · {guild.totalPower || '—'}</option>)}</select></label>
      </div>}
      {alliances.length > 0 && <div className="pc-guild-results" aria-label="妖盟搜索结果">{alliances.map((guild) => <button type="button" key={`${guild.regionId}/${guild.unionId}`} disabled={busy} onClick={() => void loadGuild(guild.regionId, guild.unionId, selectedGuildFromSearch(guild))}><strong>{guild.name}</strong><small>{guild.regionName}</small></button>)}</div>}
      {busy && <p className="pc-muted" role="status">读取中…</p>}
      {mode !== 'region' && !memberDialogOpen && candidates.length > 0 && <div className="pc-results"><input aria-label="筛选已加载成员" placeholder="筛选成员昵称" value={memberFilter} onChange={(event) => setMemberFilter(event.target.value)} maxLength={100} />
        <div className="pc-result-list" aria-label="可添加玩家">{filteredCandidates.map((player) => {
          const selected = players.some((item) => item.id === player.id)
          return <button type="button" key={player.id} disabled={selected || players.length >= 4} onClick={() => add(player)}><span><strong>{player.name}</strong><small>{player.server} · {player.guild}</small></span><span>{player.power}<small>{selected ? '已加入' : '加入对比 ＋'}</small></span></button>
        })}{!filteredCandidates.length && <div className="pc-empty-mini">没有匹配成员</div>}</div></div>}
      {searched && !busy && ((mode === 'region' && allianceTag && !selectableGuilds.length) || (mode !== 'region' && !candidates.length && !alliances.length)) && <div className="pc-empty-mini">未找到匹配记录</div>}
      {limited && <p className="pc-muted">仅显示部分结果，请细化关键词。</p>}
    </section>

    {memberDialogOpen && selectedGuild && <MemberDialog guild={selectedGuild} busy={busy} candidates={candidates} memberFilter={memberFilter} players={players} onFilterChange={setMemberFilter} onClose={closeMemberDialog} onAdd={add} />}

    <div className="pc-slots" aria-label="已选玩家">{players.map((player) => <article className={`pc-player ${comparisonMode === 'players' ? player.id === actualFocus ? 'pc-active' : 'pc-dim' : ''}`} key={player.id} style={{ borderColor: uiColor(player.colorIndex) }}>
      <button className="pc-remove" type="button" aria-label={`移除${player.name}`} onClick={() => changePlayers(playersRef.current.filter((item) => item.id !== player.id))}><X size={15} /></button>
      <button className="pc-player-name" type="button" title={`属性采集：${timeLabel(player.capturedAt)}`} onClick={() => comparisonMode === 'history' ? (setHistoryKey(player.id), setBaseId(''), setTargetId('')) : setFocusId(player.id)}>{player.name}</button>
      <div><span>LV {player.level ?? '—'}</span><strong>{player.power}</strong></div><div><span>{player.guild}</span><span>{player.server}</span></div>
    </article>)}{Array.from({ length: 4 - players.length }, (_, index) => <button type="button" className="pc-slot-empty" key={`empty-${index}`} onClick={() => { if (mode === 'mine') chooseMode('player'); searchRef.current?.focus() }}>＋ 添加玩家</button>)}</div>

    <section className="pc-panel pc-controls" aria-label="对比方式和属性筛选"><div className="pc-selector-row"><div className="pc-segments" role="group" aria-label="对比方式">
      <button type="button" aria-pressed={comparisonMode === 'players'} onClick={() => setComparisonMode('players')}>玩家对比</button><button type="button" aria-pressed={comparisonMode === 'history'} onClick={() => setComparisonMode('history')}>历史对比</button>
    </div><div className="pc-actions"><span className="pc-muted">{store.snapshots.length} 份快照</span><button type="button" className="btn btn-ghost btn-sm" disabled={!players.length} onClick={saveSnapshots} title="保存当前已采集数据到本浏览器，不发起游戏采集">保存选中快照</button></div></div>
      {comparisonMode === 'history' && <><div className="pc-history-fields"><label>玩家 / 服务器<select value={actualHistoryKey} onChange={(event) => { setHistoryKey(event.target.value); setBaseId(''); setTargetId('') }}><option value="" disabled>选择玩家</option>{identities.map((item) => <option value={item.id} key={item.id}>{item.name} / {item.server}</option>)}</select></label>
        <label>A · 基准记录<select aria-label="A 基准记录" value={activeBaseId} disabled={records.length < 2} onChange={(event) => { const nextId = event.target.value; setBaseId(nextId); if (nextId === activeTargetId) setTargetId(activeBaseId) }}>{records.map((record) => <option value={record.id} key={record.id}>{recordLabel(record)}</option>)}</select></label>
        <label>B · 对比记录<select aria-label="B 对比记录" value={activeTargetId} disabled={!records.length} onChange={(event) => { const nextId = event.target.value; setTargetId(nextId); if (nextId === activeBaseId) setBaseId(activeTargetId) }}>{records.map((record) => <option value={record.id} key={record.id}>{recordLabel(record)}</option>)}</select></label>
        <button type="button" className="btn btn-ghost btn-sm" disabled={!pair} onClick={() => { if (pair) { setBaseId(pair.target.id); setTargetId(pair.base.id) } }}>交换 A / B</button></div>
        <p className="pc-history-help" role="status">{records.length === 0 ? '该玩家还没有历史快照，请先保存当前数据。' : records.length === 1 ? '该玩家目前只有 1 份历史快照，请先刷新数据并保存一次不同记录。' : `已保存 ${records.length} 份历史快照，A 为基准，B 为对比。全部十项属性都会随快照保存。`}</p>
        <details className="pc-snapshot-manager"><summary>快照（{records.length}）</summary><ul>{[...records].reverse().map((record) => <li key={record.id}><span>{recordLabel(record)}</span><button type="button" onClick={() => deleteSnapshot(record)} aria-label={`删除 ${record.name} ${recordLabel(record)} 的快照`}>删除</button></li>)}</ul></details></>}
      <div className="pc-groups" role="group" aria-label="属性分组">{GROUPS.map((item) => <button type="button" key={item.key} aria-pressed={group === item.key} onClick={() => setGroup(item.key)}>{item.name}{item.key === 'focus' ? ` · ${store.favorites.length}` : ''}</button>)}</div>
      <details className="pc-favorites"><summary>编辑关注项（{store.favorites.length}）</summary><div className="pc-favorite-toggles" role="group" aria-label="编辑关注项">{ATTRIBUTES.map((attr) => <button className="pc-favorite-toggle" data-attribute-key={attr.key} type="button" key={attr.key} aria-pressed={store.favorites.includes(attr.key)} onClick={() => {
        const wanted = new Set(storeRef.current.favorites)
        if (wanted.has(attr.key)) wanted.delete(attr.key)
        else wanted.add(attr.key)
        commit({ ...storeRef.current, favorites: ATTRIBUTES.filter((item) => wanted.has(item.key)).map((item) => item.key) })
      }}>{attr.name}</button>)}</div></details>
    </section>
    {store.warning && <p className="pc-warning" role="alert">{store.warning}</p>}
    {error && <p className="pc-error" role="alert">{error}</p>}
    {message && <p className="pc-feedback" role="status">{message}</p>}
    {ready ? <ComparisonPanel view={view} focusId={actualFocus} onFocus={comparisonMode === 'history' ? setHistoryFocus : setFocusId} />
      : <div className="pc-panel pc-empty">{!attrs.length ? '请选择关注属性' : comparisonMode === 'history' ? '请选择同一玩家的两份不同快照' : '选择 2 至 4 位玩家开始对比'}</div>}
  </div>
}
