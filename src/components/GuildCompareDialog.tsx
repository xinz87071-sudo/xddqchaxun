import { Search, X } from 'lucide-react'
import {
  useDeferredValue,
  useEffect,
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
  color: string
  minSid: number
  maxSid: number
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
  const [alliance, setAlliance] = useState(ALL_COMPARE_ALLIANCES)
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
  }, [currentRegionId, currentUnionId])

  useEffect(() => {
    searchRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  useEffect(() => setVisibleLimit(INITIAL_VISIBLE_GUILDS), [alliance, deferredQuery])

  const allianceOptions = useMemo(() => {
    const options = new Map<string, CompareAllianceOption>()
    for (const row of rows) {
      if (!row.allianceTag || row.minSid == null || row.maxSid == null) continue
      const key = compareAllianceKey(row.allianceTag)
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
    return [...options.values()].sort((left, right) => (
      left.minSid - right.minSid || left.name.localeCompare(right.name, 'zh-CN')
    ))
  }, [rows])

  const filtered = useMemo(
    () => filterGuildCompareCandidates(rows, deferredQuery, alliance),
    [alliance, deferredQuery, rows],
  )
  const visible = filtered.slice(0, visibleLimit)

  return (
    <div className="guild-compare-backdrop" role="presentation" onMouseDown={onClose}>
      <aside
        className="guild-compare-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="guild-compare-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="guild-compare-drawer__header">
          <div>
            <h2 id="guild-compare-dialog-title">选择对比妖盟</h2>
            <p>按当前总战力从高到低排列</p>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭对比妖盟选择">
            <X size={20} aria-hidden="true" />
          </button>
        </header>

        <div className="guild-compare-drawer__filters">
          <label className="guild-compare-search">
            <Search size={17} aria-hidden="true" />
            <span className="sr-only">搜索妖盟</span>
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索妖盟、跨区或 union_id"
            />
          </label>
          <div className="guild-compare-alliance-label">按联盟筛选</div>
          <div className="guild-compare-alliance-tags" role="group" aria-label="对比妖盟联盟筛选">
            <button
              type="button"
              className={alliance === ALL_COMPARE_ALLIANCES ? 'selected' : ''}
              aria-pressed={alliance === ALL_COMPARE_ALLIANCES}
              onClick={() => setAlliance(ALL_COMPARE_ALLIANCES)}
            >全部</button>
            <button
              type="button"
              className={alliance === NO_COMPARE_ALLIANCE ? 'selected' : ''}
              aria-pressed={alliance === NO_COMPARE_ALLIANCE}
              onClick={() => setAlliance(NO_COMPARE_ALLIANCE)}
            >无联盟</button>
            {allianceOptions.map((option) => (
              <button
                key={option.key}
                type="button"
                className={alliance === option.key ? 'selected' : ''}
                style={{ '--tag-color': option.color } as CSSProperties}
                aria-pressed={alliance === option.key}
                onClick={() => setAlliance(option.key)}
              >
                {option.name}
                <small>{option.minSid}-{option.maxSid}山头</small>
              </button>
            ))}
          </div>
        </div>

        <div className="guild-compare-drawer__summary" aria-live="polite">
          {loading ? '加载中…' : `共 ${filtered.length} 个可对比妖盟`}
        </div>
        <div className="guild-compare-list">
          {error ? <div className="empty error" role="alert">{error}</div> : null}
          {!loading && !error && !filtered.length ? <div className="empty">没有匹配的妖盟</div> : null}
          {visible.map((row, index) => (
            <button
              key={`${row.regionId}:${row.unionId}`}
              type="button"
              className="guild-compare-row"
              onClick={() => onSelect(row)}
            >
              <span className="guild-compare-row__rank">#{index + 1}</span>
              <span className="guild-compare-row__identity">
                <strong>{row.name}</strong>
                <small>{row.regionName}</small>
              </span>
              {row.allianceTag ? (
                <span className="guild-compare-row__tag" style={{ '--tag-color': row.allianceTag.color } as CSSProperties}>
                  {row.allianceTag.name}
                </span>
              ) : null}
              <span className="guild-compare-row__power"><PowerText value={row.totalPower} /></span>
            </button>
          ))}
          {visible.length < filtered.length ? (
            <button
              type="button"
              className="guild-compare-load-more"
              onClick={() => setVisibleLimit((current) => current + INITIAL_VISIBLE_GUILDS)}
            >
              显示更多（剩余 {filtered.length - visible.length}）
            </button>
          ) : null}
        </div>
      </aside>
    </div>
  )
}
