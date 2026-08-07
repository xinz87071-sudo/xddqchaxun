import { memo, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Link, useSearchParams } from '../router'
import { PowerText } from '../components/PowerText'
import { fetchOwnedCrossRegions } from '../localData/client'
import type { OwnedCrossRegion } from '../localData/ownedCrossRegions'
import { formatNumber } from '../utils/format'
import {
  ALL_ALLIANCE_TAGS,
  buildAllianceTagFilterOptions,
  filterOwnedCrossRegions,
  NO_ALLIANCE_TAG,
  reconcileMountainRange,
} from './crossServersViewModel'

const FILTER_STORAGE_KEY = 'wendingtai.cross-server-distribution.filters'
const FALLBACK_MOUNTAINS = { minSid: 1, maxSid: 1035, names: [] as string[] }
const INITIAL_REGION_BATCH = 48
const REGION_BATCH_SIZE = 80

interface RangeValue {
  minSid: number
  maxSid: number
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

function readSavedFilters(): {
  query: string
  range: RangeValue
  allianceTag: string
  catalogRange: RangeValue | null
} {
  try {
    const saved = JSON.parse(localStorage.getItem(FILTER_STORAGE_KEY) || '{}') as {
      query?: unknown
      minSid?: unknown
      maxSid?: unknown
      catalogMinSid?: unknown
      catalogMaxSid?: unknown
      allianceTag?: unknown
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
    }
  }
}

function readSid(value: string | null, fallback: number) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : fallback
}

export function CrossServersPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const [saved] = useState(readSavedFilters)
  const savedCatalogRef = useRef<RangeValue | null>(saved.catalogRange)
  const [query, setQuery] = useState(() => searchParams.get('q') ?? saved.query)
  const [range, setRange] = useState<RangeValue>(() => ({
    minSid: readSid(searchParams.get('sid_min'), saved.range.minSid),
    maxSid: readSid(searchParams.get('sid_max'), saved.range.maxSid),
  }))
  const [allianceTag, setAllianceTag] = useState(() => searchParams.get('alliance') ?? saved.allianceTag)
  const [mountains, setMountains] = useState(FALLBACK_MOUNTAINS)
  const [rows, setRows] = useState<OwnedCrossRegion[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const deferredRange = useDeferredValue(range)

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
        return params.toString() === current.toString() ? current : params
      }, { replace: true })
    }, 120)
    return () => window.clearTimeout(timeout)
  }, [allianceTag, deferredRange, loading, mountains, query, setSearchParams])

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    setLoading(true)
    setError(null)
    void fetchOwnedCrossRegions({
      all: true,
    }, { signal: controller.signal })
      .then((data) => {
        if (!active) return
        setRows(data.rows)
        setMountains(data.mountains)
        setRange((current) => reconcileMountainRange(
          current,
          savedCatalogRef.current,
          data.mountains,
        ))
        savedCatalogRef.current = data.mountains
      })
      .catch((reason: unknown) => {
        if (!active || (reason instanceof DOMException && reason.name === 'AbortError')) return
        setError(reason instanceof Error ? reason.message : '加载跨区分布失败')
        setRows([])
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [reloadKey])

  const allianceTagOptions = useMemo(() => buildAllianceTagFilterOptions(rows), [rows])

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
    }),
    [allianceTag, deferredRange.maxSid, deferredRange.minSid, query, rows],
  )
  const selectedAllianceTagLabel = allianceTag === ALL_ALLIANCE_TAGS
    ? '全部'
    : allianceTag === NO_ALLIANCE_TAG
      ? '无联盟'
      : allianceTagOptions.find((option) => option.key === allianceTag)?.name || '全部'
  const startLabel = mountainLabel(range.minSid, mountains.names)
  const endLabel = mountainLabel(range.maxSid, mountains.names)
  const rangeSpan = Math.max(1, mountains.maxSid - mountains.minSid)
  const leftPercent = ((range.minSid - mountains.minSid) / rangeSpan) * 100
  const rightPercent = ((range.maxSid - mountains.minSid) / rangeSpan) * 100

  function updateRange(next: Partial<RangeValue>, source: 'min' | 'max') {
    setRange((current) => {
      const candidate = clamp(
        Number(source === 'min' ? next.minSid ?? current.minSid : next.maxSid ?? current.maxSid),
        mountains.minSid,
        mountains.maxSid,
      )
      return source === 'min'
        ? { minSid: Math.min(candidate, current.maxSid), maxSid: current.maxSid }
        : { minSid: current.minSid, maxSid: Math.max(candidate, current.minSid) }
    })
  }

  function resetFilters() {
    setQuery('')
    setAllianceTag(ALL_ALLIANCE_TAGS)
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

        <div className="distribution-range" aria-label="山头范围">
          <div className="distribution-range-heading">
            <span>山头范围</span>
            <button type="button" onClick={resetFilters}>
              全部
            </button>
          </div>
          <div className="distribution-slider-wrap">
            <div
              className="distribution-slider-fill"
              aria-hidden="true"
              style={{ left: `${leftPercent}%`, right: `${100 - rightPercent}%` }}
            />
            <input
              className="distribution-slider distribution-slider-min"
              type="range"
              min={mountains.minSid}
              max={mountains.maxSid}
              value={range.minSid}
              onChange={(event) => updateRange({ minSid: Number(event.target.value) }, 'min')}
              aria-label="起始山头"
            />
            <input
              className="distribution-slider distribution-slider-max"
              type="range"
              min={mountains.minSid}
              max={mountains.maxSid}
              value={range.maxSid}
              onChange={(event) => updateRange({ maxSid: Number(event.target.value) }, 'max')}
              aria-label="结束山头"
            />
          </div>
          <div className="distribution-range-inputs">
            <label>
              <input
                type="number"
                min={mountains.minSid}
                max={mountains.maxSid}
                value={range.minSid}
                onChange={(event) => updateRange({ minSid: Number(event.target.value) }, 'min')}
                onBlur={(event) => updateRange({ minSid: Number(event.target.value) }, 'min')}
              />
              <span>{startLabel}</span>
            </label>
            <span aria-hidden="true">—</span>
            <label>
              <input
                type="number"
                min={mountains.minSid}
                max={mountains.maxSid}
                value={range.maxSid}
                onChange={(event) => updateRange({ maxSid: Number(event.target.value) }, 'max')}
                onBlur={(event) => updateRange({ maxSid: Number(event.target.value) }, 'max')}
              />
              <span>{endLabel}</span>
            </label>
          </div>
        </div>
      </div>

      {error && (
        <div className="distribution-error" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setReloadKey((value) => value + 1)}>
            重试
          </button>
        </div>
      )}

      {loading ? (
        <div className="distribution-empty">加载中…</div>
      ) : visibleRows.length ? (
        <RegionList
          key={`${query}\u001f${deferredRange.minSid}\u001f${deferredRange.maxSid}\u001f${allianceTag}`}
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
              to={`/guild/cross/${region.id}/${encodeURIComponent(alliance.unionId)}`}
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

function mountainLabel(index: number, names: string[]) {
  const name = names[index - 1]
  return name ? (name.endsWith('山') ? name : `${name}山`) : `山头 ${index}`
}
