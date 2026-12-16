import { ChevronDown, Search, X } from 'lucide-react'
import {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react'
import { fetchOwnedCrossRegions } from '../localData/client'
import { PowerText } from './PowerText'
import {
  ALL_COMPARE_ALLIANCES,
  buildGuildCompareCandidates,
  compareAllianceKey,
  filterGuildCompareCandidates,
  NO_COMPARE_ALLIANCE,
  type GuildCompareCandidate,
} from './guildComparisonData'

interface GuildCompareDialogProps {
  currentRegionId: number
  currentUnionId: string
  onSelect: (guild: GuildCompareCandidate) => void
  onClose: () => void
}

interface CompareAllianceOption {
  key: string
  name: string
  minSid: number | null
  maxSid: number | null
  count: number
}

const INITIAL_VISIBLE_GUILDS = 120

export function GuildCompareDialog({
  currentRegionId,
  currentUnionId,
  onSelect,
  onClose,
}: GuildCompareDialogProps) {
  const [rows, setRows] = useState<GuildCompareCandidate[]>([])
  const [query, setQuery] = useState('')
  const [alliances, setAlliances] = useState<string[]>([])
  const [draft, setDraft] = useState<string[] | null>(null)
  const [allianceQuery, setAllianceQuery] = useState('')
  const [reload, setReload] = useState(0)
  const dialogRef = useRef<HTMLDialogElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const choosing = draft !== null
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_GUILDS)
  const deferredQuery = useDeferredValue(query)
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    setLoading(true)
    setError(null)
    void fetchOwnedCrossRegions({ all: true }, { signal: controller.signal })
      .then((data) => {
        if (!active) return
        setRows(buildGuildCompareCandidates(data.rows, {
          regionId: currentRegionId,
          unionId: currentUnionId,
        }))
      })
      .catch((reason: unknown) => {
        if (!active || (reason instanceof DOMException && reason.name === 'AbortError')) return
        setError(reason instanceof Error ? reason.message : '加载妖盟列表失败')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [currentRegionId, currentUnionId, reload])

  useLayoutEffect(() => {
    const dialog = dialogRef.current!
    const previous = document.body.style.overflow
    if (dialog.showModal) dialog.showModal()
    else dialog.setAttribute('open', '')
    document.body.style.overflow = 'hidden'
    searchRef.current?.focus({ preventScroll: true })
    return () => {
      dialog.close?.()
      document.body.style.overflow = previous
    }
  }, [])

  useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0
  }, [alliances, deferredQuery, allianceQuery, choosing])

  function toggleFilter() {
    setAllianceQuery('')
    setDraft(choosing ? null : alliances)
  }

  const allianceOptions = useMemo(() => {
    const options = new Map<string, CompareAllianceOption>()
    for (const row of rows) {
      if (!row.allianceTag) continue
      const key = compareAllianceKey(row.allianceTag)
      const current = options.get(key)
      options.set(key, {
        key,
        name: row.allianceTag.name,
        minSid: current?.minSid == null ? row.minSid : Math.min(current.minSid, row.minSid ?? current.minSid),
        maxSid: current?.maxSid == null ? row.maxSid : Math.max(current.maxSid, row.maxSid ?? current.maxSid),
        count: (current?.count ?? 0) + 1,
      })
    }
    return [...options.values()].sort((left, right) => (
      (left.minSid ?? Infinity) - (right.minSid ?? Infinity) || left.name.localeCompare(right.name, 'zh-CN')
    ))
  }, [rows])

  const unassigned = useMemo(() => rows.filter(row => !row.allianceTag).length, [rows])
  const filtered = useMemo(() => {
    const selected = new Set(alliances)
    const candidates = selected.size ? rows.filter(row => selected.has(
      row.allianceTag ? compareAllianceKey(row.allianceTag) : NO_COMPARE_ALLIANCE,
    )) : rows
    return filterGuildCompareCandidates(candidates, deferredQuery, ALL_COMPARE_ALLIANCES)
  }, [alliances, deferredQuery, rows])

  const needle = allianceQuery.trim().toLocaleLowerCase()
  const choices = [
    { key: NO_COMPARE_ALLIANCE, name: '无联盟', minSid: null, maxSid: null, count: unassigned },
    ...allianceOptions,
  ]
  const selectedName = choices.find(item => item.key === alliances[0])?.name
  const options = choices.filter(item => {
    if (!needle) return true
    const sid = Number(needle)
    return item.name.toLocaleLowerCase().includes(needle)
      || (item.minSid != null && item.maxSid != null && sid >= item.minSid && sid <= item.maxSid)
  })
  const visible = filtered.slice(0, visibleLimit)

  return (
    <dialog
      ref={dialogRef}
      className="guild-compare-modal"
      aria-labelledby="guild-compare-dialog-title"
      aria-modal="true"
      onCancel={event => { event.preventDefault(); if (choosing) toggleFilter(); else onClose() }}
      onClick={event => { if (event.target === event.currentTarget) onClose() }}
    >
      <div className="gc-body">
        <header className="gc-heading">
          <h2 id="guild-compare-dialog-title">选择对比妖盟</h2>
          <button type="button" className="gc-close" onClick={onClose} aria-label="关闭对比妖盟选择">
            <X size={19} aria-hidden="true" />
          </button>
        </header>
        <div className="gc-tools">
          <label className="gc-search">
            <Search size={16} aria-hidden="true" />
            <input type="search" ref={searchRef} maxLength={100}
              aria-label={choosing ? '搜索联盟' : '搜索妖盟'}
              value={choosing ? allianceQuery : query}
              onChange={event => {
                if (choosing) setAllianceQuery(event.target.value)
                else { setQuery(event.target.value); setVisibleLimit(INITIAL_VISIBLE_GUILDS) }
              }}
              placeholder={choosing ? '联盟名称或山头编号' : '妖盟、跨区或妖盟 ID'}
            />
          </label>
          <button type="button" className="gc-filter" aria-expanded={choosing}
            disabled={loading || !!error} onClick={toggleFilter}>
            按联盟筛选
            <strong>{alliances.length > 1 ? '已选 ' + alliances.length + ' 项' : selectedName || '全部'}</strong>
            <ChevronDown size={15} aria-hidden="true" />
          </button>
        </div>
        {draft ? (
          <>
            <div className="gc-summary" aria-live="polite">
              <span>共 {options.length} 个选项</span>
              <span>{draft.length ? '已选 ' + draft.length + ' 项' : '全部联盟'}</span>
            </div>
            <div className="gc-list gc-options" role="group" aria-label="按联盟筛选选项" ref={listRef}>
              {options.map(option => (
                <label className="gc-option" key={option.key}>
                  <input type="checkbox" checked={draft.includes(option.key)}
                    onChange={event => setDraft(event.target.checked
                      ? [...draft, option.key] : draft.filter(key => key !== option.key))}
                  />
                  <span className="gc-copy">
                    <strong>{option.name}</strong>
                    <small>{option.minSid != null && option.maxSid != null
                      ? option.minSid + '–' + option.maxSid + ' 山头 · ' : ''}{option.count} 个妖盟</small>
                  </span>
                </label>
              ))}
              {!options.length && <div className="empty">没有匹配的联盟</div>}
            </div>
            <footer className="gc-actions">
              <button type="button" className="gc-reset" onClick={() => setDraft([])}>清空</button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={toggleFilter}>取消</button>
              <button type="button" className="btn btn-sm" onClick={() => {
                setAlliances(draft)
                setVisibleLimit(INITIAL_VISIBLE_GUILDS)
                setDraft(null)
              }}>确定</button>
            </footer>
          </>
        ) : (
          <>
            <div className="gc-summary" aria-live="polite">
              <span>{loading ? '加载中…' : error ? '加载失败' : '共 ' + filtered.length + ' 个妖盟'}</span>
              {alliances.length > 0 && (
                <button className="gc-reset" type="button" onClick={() => {
                  setAlliances([])
                  setVisibleLimit(INITIAL_VISIBLE_GUILDS)
                }}>清除筛选</button>
              )}
              <span>总战力从高到低</span>
            </div>
            <div className="gc-list gc-results" ref={listRef} role="group" aria-label="可对比妖盟">
              {error && (
                <div className="empty error" role="alert">{error}
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setReload(value => value + 1)}>重试</button>
                </div>
              )}
              {!loading && !error && !visible.length && <div className="empty">没有匹配的妖盟</div>}
              {visible.map((row, index) => (
                <button key={row.regionId + ':' + row.unionId} type="button" className="gc-row" onClick={() => onSelect(row)}>
                  <span className="gc-rank">{index + 1}</span>
                  <span className="gc-copy">
                    <strong title={row.name}>{row.name}</strong>
                    <small title={row.regionName}>{row.regionName} · {row.memberCount} 人</small>
                  </span>
                  <span className="gc-metric">
                    <PowerText value={row.totalPower} />
                    {row.allianceTag && (
                      <small style={{ '--tag-color': row.allianceTag.color } as CSSProperties}>{row.allianceTag.name}</small>
                    )}
                  </span>
                </button>
              ))}
              {visible.length < filtered.length && (
                <button className="gc-more btn btn-ghost btn-sm" type="button"
                  onClick={() => setVisibleLimit(current => current + INITIAL_VISIBLE_GUILDS)}>
                  显示更多（剩余 {filtered.length - visible.length}）
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </dialog>
  )
}
