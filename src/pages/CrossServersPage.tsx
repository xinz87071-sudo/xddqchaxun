import { memo, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Link, useSearchParams } from '../router'
import { MountainRangeFilter } from '../components/MountainRangeFilter'
import { CrossMergeStageShortcuts } from '../components/CrossMergeStageShortcuts'
import type { MountainRangeValue } from '../components/mountainRange'
import { PowerText } from '../components/PowerText'
import { fetchOwnedCrossRegions, type OwnedCrossRegionsResponse } from '../localData/client'
import type { OwnedCrossRegion } from '../localData/ownedCrossRegions'
import { formatNumber } from '../utils/format'
import {
  ALL_ALLIANCE_TAGS,
  buildAllianceTagFilterOptions,
  filterOwnedCrossRegions,
  NO_ALLIANCE_TAG,
  ownedAlliancePath,
  reconcileMountainRange,
} from './crossServersViewModel'
import { buildCrossMergeStageSummaries, type CrossMergeStage, type CrossMergeStageSummary } from './crossMergeStages'

const FILTER_STORAGE_KEY = 'wendingtai.cross-server-distribution.filters'
const FALLBACK_MOUNTAINS = { minSid: 1, maxSid: 1035, names: [] as string[] }
const INITIAL_REGION_BATCH = 48
const REGION_BATCH_SIZE = 80

function readSavedFilters(): {
  query: string
  range: MountainRangeValue
  allianceTag: string
  catalogRange: MountainRangeValue | null
  mergeTier: CrossMergeStage | null
} {
  try {
    const saved = JSON.parse(localStorage.getItem(FILTER_STORAGE_KEY) || '{}') as {
      query?: unknown
      minSid?: unknown
      maxSid?: unknown
      catalogMinSid?: unknown
      catalogMaxSid?: unknown
      allianceTag?: unknown
      mergeTier?: unknown
    }
    const minSid = Number(saved.minSid)
    const maxSid = Number(saved.maxSid)
    const catalogMinSid = Number(saved.catalogMinSid)
    const catalogMaxSid = Number(saved.catalogMaxSid)
    return {
      query: typeof saved.query === 'string' ? saved.query : '',
      range: {
        minSid: Number.isFinite(minSid) ? minSid : FALLBACK_MOUNTAINS.minSid,
        maxSid: Number.isFinite(maxSid) ? maxSid : FALLBACK_MOUNTAINS.maxSid,
      },
      allianceTag: typeof saved.allianceTag === 'string' ? saved.allianceTag : ALL_ALLIANCE_TAGS,
      mergeTier: readMergeStage(saved.mergeTier),
      catalogRange: Number.isFinite(catalogMinSid) && Number.isFinite(catalogMaxSid)
        ? { minSid: catalogMinSid, maxSid: catalogMaxSid }
        : null,
    }
  } catch {
    return {
      query: '',
      range: { ...FALLBACK_MOUNTAINS },
      allianceTag: ALL_ALLIANCE_TAGS,
      catalogRange: null,
      mergeTier: null,
    }
  }
}

function readSid(value: string | null, fallback: number) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : fallback
}

function readMergeStage(value: unknown): CrossMergeStage | null {
  const tier = Number(value)
  return tier === 32 || tier === 16 || tier === 8 || tier === 4 ? tier : null
}

export function CrossServersPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const search = searchParams.toString()
  const appliedSearchRef = useRef(search)
  const [saved] = useState(readSavedFilters)
  const savedCatalogRef = useRef<MountainRangeValue | null>(saved.catalogRange)
  const initialUrlRange = useRef(searchParams.has('sid_min') || searchParams.has('sid_max'))
  const [query, setQuery] = useState(() => searchParams.get('q') ?? saved.query)
  const [range, setRange] = useState<MountainRangeValue>(() => ({
    minSid: readSid(searchParams.get('sid_min'), saved.range.minSid),
    maxSid: readSid(searchParams.get('sid_max'), saved.range.maxSid),
  }))
  const [allianceTag, setAllianceTag] = useState(() => searchParams.get('alliance') ?? saved.allianceTag)
  const [mergeTier, setMergeTier] = useState<CrossMergeStage | null>(() => (
    searchParams.has('merge') ? readMergeStage(searchParams.get('merge'))
      : searchParams.has('sid_min') || searchParams.has('sid_max') ? null : saved.mergeTier
  ))
  const [mountains, setMountains] = useState(FALLBACK_MOUNTAINS)
  const [rows, setRows] = useState<OwnedCrossRegion[]>([])
  const [mergeRegions, setMergeRegions] = useState<NonNullable<OwnedCrossRegionsResponse['mergeRegions']>>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [projection, setProjection] = useState<OwnedCrossRegionsResponse['projection']>()
  const receivedData = useRef(false)
  const listRef = useRef<HTMLDivElement>(null)
  const [jumpRequest, setJumpRequest] = useState(0)
  const completedJump = useRef(0)
  const deferredRange = useDeferredValue(range)

  useEffect(() => {
    if (appliedSearchRef.current === search) return
    appliedSearchRef.current = search
    setQuery(searchParams.get('q') ?? '')
    setAllianceTag(searchParams.get('alliance') ?? ALL_ALLIANCE_TAGS)
    setMergeTier(readMergeStage(searchParams.get('merge')))
    setRange({
      minSid: readSid(searchParams.get('sid_min'), mountains.minSid),
      maxSid: readSid(searchParams.get('sid_max'), mountains.maxSid),
    })
  }, [mountains.maxSid, mountains.minSid, search, searchParams])

  useEffect(() => {
    if (loading) return
    const timeout = window.setTimeout(() => {
      localStorage.setItem(
        FILTER_STORAGE_KEY,
        JSON.stringify({
          query,
          minSid: deferredRange.minSid,
          maxSid: deferredRange.maxSid,
          catalogMinSid: mountains.minSid,
          catalogMaxSid: mountains.maxSid,
          allianceTag,
          mergeTier,
        }),
      )
      setSearchParams((current) => {
        const params = new URLSearchParams(current)
        if (query.trim()) params.set('q', query.trim())
        else params.delete('q')
        params.set('sid_min', String(deferredRange.minSid))
        params.set('sid_max', String(deferredRange.maxSid))
        if (allianceTag === ALL_ALLIANCE_TAGS) params.delete('alliance')
        else params.set('alliance', allianceTag)
        if (mergeTier == null) params.delete('merge')
        else params.set('merge', String(mergeTier))
        appliedSearchRef.current = params.toString()
        return params.toString() === current.toString() ? current : params
      }, { replace: true })
    }, 120)
    return () => window.clearTimeout(timeout)
  }, [allianceTag, deferredRange, loading, mergeTier, mountains, query, search, setSearchParams])

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    setLoading(!receivedData.current)
    setError(null)
    void fetchOwnedCrossRegions({
      all: true,
    }, { signal: controller.signal })
      .then((data) => {
        if (!active) return
        receivedData.current = true
        setRows(data.rows)
        setMergeRegions(data.mergeRegions ?? data.rows)
        setProjection(data.projection)
        setMountains(data.mountains)
        setRange((current) => reconcileMountainRange(
          current,
          initialUrlRange.current ? data.mountains : savedCatalogRef.current,
          data.mountains,
        ))
        savedCatalogRef.current = data.mountains
        initialUrlRange.current = false
      })
      .catch((reason: unknown) => {
        if (!active || (reason instanceof DOMException && reason.name === 'AbortError')) return
        setError(reason instanceof Error ? reason.message : '加载跨区分布失败')
        receivedData.current = false
        setProjection(undefined)
        setRows([])
        setMergeRegions([])
        setMergeTier(null)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [reloadKey])

  useEffect(() => {
    if (!projection?.refreshing && !projection?.refreshFailed) return
    // Bounded request frequency stays below the existing full-catalog rate
    // limit. Keep the current cards visible while a worker publishes updates.
    const timer = window.setTimeout(() => setReloadKey((key) => key + 1), 15_000)
    return () => window.clearTimeout(timer)
  }, [projection])

  const allianceTagOptions = useMemo(() => buildAllianceTagFilterOptions(rows), [rows])
  const mergeStageSummaries = useMemo(
    () => buildCrossMergeStageSummaries(mergeRegions, mountains),
    [mergeRegions, mountains],
  )

  useEffect(() => {
    if (loading || !receivedData.current || mergeTier == null) return
    // Selecting a merge stage always means its complete current mountain range.
    // A manual range edit clears the stage rather than silently narrowing it.
    const summary = mergeStageSummaries.find((stage) => stage.tier === mergeTier)
    const minSid = summary?.minSid ?? mountains.minSid
    const maxSid = summary?.maxSid ?? mountains.maxSid
    if (summary?.minSid == null || summary.maxSid == null) setMergeTier(null)
    setRange((current) => current.minSid === minSid && current.maxSid === maxSid
      ? current : { minSid, maxSid })
  }, [loading, mergeStageSummaries, mergeTier, mountains.maxSid, mountains.minSid])

  useEffect(() => {
    if (
      !loading
      && allianceTag !== ALL_ALLIANCE_TAGS
      && allianceTag !== NO_ALLIANCE_TAG
      && !allianceTagOptions.some((option) => option.key === allianceTag)
    ) {
      setAllianceTag(ALL_ALLIANCE_TAGS)
    }
  }, [allianceTag, allianceTagOptions, loading])

  const visibleRows = useMemo(
    () => filterOwnedCrossRegions(rows, {
      query,
      minSid: deferredRange.minSid,
      maxSid: deferredRange.maxSid,
      allianceTag,
      mergeTier,
    }),
    [allianceTag, deferredRange.maxSid, deferredRange.minSid, mergeTier, query, rows],
  )

  useEffect(() => {
    if (jumpRequest === completedJump.current || loading
      || deferredRange.minSid !== range.minSid || deferredRange.maxSid !== range.maxSid) return
    completedJump.current = jumpRequest
    listRef.current?.focus({ preventScroll: true })
    listRef.current?.scrollIntoView({
      block: 'start',
      behavior: 'auto',
    })
  }, [deferredRange, jumpRequest, loading, mergeTier, range])

  function selectMergeStage(summary: CrossMergeStageSummary) {
    if (summary.minSid == null || summary.maxSid == null) return
    setQuery('')
    setAllianceTag(ALL_ALLIANCE_TAGS)
    setMergeTier(summary.tier)
    setRange({ minSid: summary.minSid, maxSid: summary.maxSid })
    setJumpRequest((request) => request + 1)
  }

  function changeMountainRange(next: MountainRangeValue) {
    setMergeTier(null)
    setRange(next)
  }
  const selectedAllianceTagLabel = allianceTag === ALL_ALLIANCE_TAGS
    ? '全部'
    : allianceTag === NO_ALLIANCE_TAG
      ? '无联盟'
      : allianceTagOptions.find((option) => option.key === allianceTag)?.name || '全部'
  function resetFilters() {
    setQuery('')
    setAllianceTag(ALL_ALLIANCE_TAGS)
    setMergeTier(null)
    setRange({ minSid: mountains.minSid, maxSid: mountains.maxSid })
  }

  return (
    <section className="distribution-page" aria-labelledby="distribution-title">
      <header className="distribution-header">
        <h1 id="distribution-title" className="distribution-title">
          妖盟分布
        </h1>
      </header>

      <div className="distribution-controls">
        <div className="distribution-filter-toolbar">
          <button
            type="button"
            className="distribution-filter-trigger"
            aria-expanded={filtersOpen}
            aria-controls="distribution-filters"
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <span aria-hidden="true">⌄</span>
            按联盟筛选
            <strong>{selectedAllianceTagLabel}</strong>
          </button>
          <label className="distribution-keyword-search">
            <span className="sr-only">搜索妖盟或跨区</span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索妖盟或跨区"
            />
          </label>
        </div>

        {filtersOpen && (
          <div id="distribution-filters" className="distribution-filter-panel distribution-alliance-filter-panel">
            <div className="distribution-alliance-tags" role="group" aria-label="联盟筛选">
              <button
                type="button"
                className={allianceTag === ALL_ALLIANCE_TAGS ? 'selected' : ''}
                aria-pressed={allianceTag === ALL_ALLIANCE_TAGS}
                onClick={() => setAllianceTag(ALL_ALLIANCE_TAGS)}
              >
                全部联盟
              </button>
              <button
                type="button"
                className={allianceTag === NO_ALLIANCE_TAG ? 'selected' : ''}
                aria-pressed={allianceTag === NO_ALLIANCE_TAG}
                onClick={() => setAllianceTag(NO_ALLIANCE_TAG)}
              >
                无联盟
              </button>
              {allianceTagOptions.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  className={allianceTag === option.key ? 'selected' : ''}
                  style={{ '--tag-color': option.color } as CSSProperties}
                  aria-pressed={allianceTag === option.key}
                  onClick={() => setAllianceTag(option.key)}
                >
                  {option.name}
                  <small>({option.minSid}-{option.maxSid}山头)</small>
                </button>
              ))}
            </div>
          </div>
        )}

        <MountainRangeFilter
          catalog={mountains}
          value={range}
          onChange={changeMountainRange}
          onReset={resetFilters}
        />
        <CrossMergeStageShortcuts
          summaries={mergeStageSummaries}
          selected={mergeTier}
          onSelect={selectMergeStage}
          disabled={loading}
        />
      </div>

      {(projection?.refreshing || projection?.refreshFailed) && (
        <p className="distribution-update-note" role="status">
          {projection.refreshFailed ? '后台更新暂未成功，稍后自动重试。' : '跨服数据正在后台更新。'}
          当前展示最近完整快照（{new Date(projection.builtAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}）。
        </p>
      )}
      {error && (
        <div className="distribution-error" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setReloadKey((value) => value + 1)}>
            重试
          </button>
        </div>
      )}

      <div id="cross-region-list" ref={listRef} tabIndex={-1}>
        {loading ? (
          <div className="distribution-empty">加载中…</div>
        ) : visibleRows.length ? (
          <RegionList
            key={`${query}\u001f${deferredRange.minSid}\u001f${deferredRange.maxSid}\u001f${allianceTag}\u001f${mergeTier}`}
            rows={visibleRows}
          />
        ) : (
          <div className="distribution-empty">
            当前山头范围内没有已采集的妖盟数据。
            <button type="button" className="btn btn-ghost btn-sm" onClick={resetFilters}>
              查看全部范围
            </button>
          </div>
        )}
      </div>

    </section>
  )
}

const RegionList = memo(function RegionList({ rows }: { rows: OwnedCrossRegion[] }) {
  const [visibleCount, setVisibleCount] = useState(() => Math.min(INITIAL_REGION_BATCH, rows.length))

  useEffect(() => {
    if (visibleCount >= rows.length) return
    const idleWindow = window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    let timerId: number | undefined
    let idleId: number | undefined
    const revealNextBatch = () => {
      setVisibleCount((count) => Math.min(rows.length, count + REGION_BATCH_SIZE))
    }
    if (idleWindow.requestIdleCallback) {
      idleId = idleWindow.requestIdleCallback(revealNextBatch, { timeout: 180 })
    } else {
      timerId = window.setTimeout(revealNextBatch, 24)
    }
    return () => {
      if (idleId != null) idleWindow.cancelIdleCallback?.(idleId)
      if (timerId != null) window.clearTimeout(timerId)
    }
  }, [rows.length, visibleCount])

  const renderingMore = visibleCount < rows.length
  return (
    <div className="distribution-list" aria-busy={renderingMore}>
      {rows.slice(0, visibleCount).map((region) => (
        <RegionCard key={region.id} region={region} />
      ))}
      {renderingMore && <div className="distribution-progress">加载中…</div>}
    </div>
  )
})

const RegionCard = memo(function RegionCard({ region }: { region: OwnedCrossRegion }) {
  return (
    <article className="distribution-region">
      <header className="distribution-region-heading">
        <h2>{region.label}</h2>
        <span className="distribution-region-range">
          ({region.minSid}–{region.maxSid} 山头)
        </span>
        <span className="distribution-band">{region.bandLabel}</span>
      </header>
      <div className="distribution-table-wrap">
        <div className="distribution-table" role="list" aria-label={`${region.label} 妖盟列表`}>
          {region.alliances.map((alliance) => (
            <Link
              key={alliance.id}
              to={ownedAlliancePath(alliance)}
              className="distribution-alliance-row"
              role="listitem"
              aria-label={`查看妖盟 ${alliance.name} 详情`}
            >
              <span className={`distribution-rank ${alliance.rank != null && alliance.rank <= 3 ? 'top' : ''}`}>
                {alliance.rank ?? '—'}
              </span>
              <span className="distribution-alliance-name">
                <strong>{alliance.name}</strong>
                {alliance.allianceTag && (
                  <span
                    className="distribution-alliance-tag"
                    style={{ '--tag-color': alliance.allianceTag.color } as CSSProperties}
                  >
                    {alliance.allianceTag.name}
                  </span>
                )}
              </span>
              <span className="distribution-union-id">#{alliance.unionId}</span>
              <span className="distribution-server">
                {alliance.memberCount ? `${formatNumber(alliance.memberCount)} 人` : '—'}
              </span>
              <PowerText value={alliance.totalPower} className="distribution-power" />
            </Link>
          ))}
        </div>
      </div>
    </article>
  )
})
