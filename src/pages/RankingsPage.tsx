import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { Link, useSearchParams } from '../router'
import { useAuth } from '../auth/AuthContext'
import { fetchLocalRankings, newPointsVisit } from '../localData/client'
import { normalizeRankingAlliances, toggleRankingAlliance } from '../localData/rankingAlliances'
import { MountainRangeFilter } from '../components/MountainRangeFilter'
import type { MountainRangeCatalog, MountainRangeValue } from '../components/mountainRange'
import type {
  LocalRankingBoard,
  LocalRankingsResponse,
  LocalRankingSort,
} from '../localData/types'
import { RankingRow } from './RankingRow'
import {
  EXTRA_RANKING_ATTRIBUTE_MODES,
  PAIRED_RANKING_ATTRIBUTE_MODES,
  RANKING_ATTRIBUTE_MODES,
  RANKING_GROWTH_DAY_OPTIONS,
  isScalarRankingAttributeMode,
  parseRankingAttributeMode,
  parseRankingGrowthDays,
  rankingAttributeLabels,
  type RankingAttributeMode,
} from '../localData/rankingAttributes'
import { EXTRA_ATTRIBUTE_GROUPS } from '../localData/attributeCatalog'
import {
  MAJOR_REALMS,
  parseRealmFilterKey,
  REALM_FILTER_ALL,
  type RealmFilterKey,
} from '../utils/realm'
import {
  EMPTY_RANKING_MOUNTAIN_CATALOG,
  hasRankingMountainRangeParams,
  isCanonicalRankingMountainRangeParams,
  normalizeRankingMountainRange,
  parseRankingMountainRange,
  rankingRequestKey,
  resolveRankingMountainRange,
  setRankingMountainRangeParams,
} from './rankingMountainRange'

const RANKING_TABS: Array<{ key: LocalRankingBoard; label: string }> = [
  { key: 'alliance_power', label: '妖盟战力榜' },
  { key: 'alliance_avg_bonus', label: '妖盟平均属性榜' },
  { key: 'alliance_avg_bonus_growth', label: '妖盟平均属性增幅榜' },
  { key: 'alliance_avg_level', label: '妖盟平均等级榜' },
  { key: 'leader_power', label: '成员战力榜' },
  { key: 'leader_bonus', label: '成员属性榜' },
]

const RANKING_BOARDS = new Set(RANKING_TABS.map((tab) => tab.key))
const RANKING_SORTS = new Set<LocalRankingSort>(['sum', 'buff', 'reduction'])
const TRIM_OPTIONS = [0, 1, 2, 5]
const ALL_ALLIANCE_TAGS = 'all'
const NO_ALLIANCE_TAG = 'none'
const RANKING_REALMS = MAJOR_REALMS.filter((realm) => realm.minLevel >= 156)
const MEMBER_ATTRIBUTE_MODES = RANKING_ATTRIBUTE_MODES.filter((mode) => mode.kind !== 'extra')

function formatRealmRange(minLevel: number, maxLevel: number) {
  return maxLevel === Number.POSITIVE_INFINITY ? `Lv.${minLevel}+` : `Lv.${minLevel}-${maxLevel}`
}

function getBoard(value: string | null): LocalRankingBoard {
  return value && RANKING_BOARDS.has(value as LocalRankingBoard)
    ? value as LocalRankingBoard
    : 'alliance_power'
}

function getSort(value: string | null): LocalRankingSort {
  return value && RANKING_SORTS.has(value as LocalRankingSort)
    ? value as LocalRankingSort
    : 'sum'
}

function getTrim(value: string | null): number {
  const parsed = Number(value)
  return TRIM_OPTIONS.includes(parsed) ? parsed : 0
}

function isValidMountainCatalog(
  value: LocalRankingsResponse['mountains'],
): value is MountainRangeCatalog {
  return value != null
    && Number.isSafeInteger(value.minSid)
    && value.minSid > 0
    && Number.isSafeInteger(value.maxSid)
    && value.maxSid >= value.minSid
    && Array.isArray(value.names)
    && value.names.every((name) => typeof name === 'string')
}

function isValidMountainRange(
  value: LocalRankingsResponse['selectedMountainRange'],
): value is MountainRangeValue {
  return value != null
    && Number.isSafeInteger(value.minSid)
    && value.minSid > 0
    && Number.isSafeInteger(value.maxSid)
    && value.maxSid > 0
}

export function RankingsPage() {
  const { user, loading: authLoading } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedBoard = getBoard(searchParams.get('board'))
  const [visit] = useState(newPointsVisit)
  const pointsAccess = user?.role === 'user' && user.personalPointsAvailable === true
  const premiumAllowed = user?.role === 'member' || user?.role === 'admin' || pointsAccess
  const board = premiumAllowed ? requestedBoard : 'alliance_power'
  const memberBoard = board === 'leader_power' || board === 'leader_bonus'
  const growthBoard = board === 'alliance_avg_bonus_growth'
  const sort = getSort(searchParams.get('sort'))
  const attributeBoard = board === 'alliance_avg_bonus' || board === 'leader_bonus' || growthBoard
  const growthDays = parseRankingGrowthDays(searchParams.get('days'))
  const requestedAttributeMode = parseRankingAttributeMode(searchParams.get('attribute'))
  const attributeMode = board === 'alliance_avg_bonus' && isScalarRankingAttributeMode(requestedAttributeMode)
    ? 'damage'
    : requestedAttributeMode
  const attributeLabels = rankingAttributeLabels(attributeMode)
  const pairedAttribute = attributeLabels.kind === 'paired'
  const extraAttribute = attributeLabels.kind === 'extra' ? attributeLabels : null
  const selectedExtraGroup = extraAttribute?.group ?? EXTRA_ATTRIBUTE_GROUPS[0].id
  const primaryAttributeModes = board === 'leader_bonus' || growthBoard
    ? MEMBER_ATTRIBUTE_MODES
    : PAIRED_RANKING_ATTRIBUTE_MODES
  const direction = 'desc' as const
  const shouldNormalizeDirection = searchParams.get('direction') === 'asc'
  const shouldNormalizeAttribute = board === 'alliance_avg_bonus'
    && isScalarRankingAttributeMode(requestedAttributeMode)
  const trim = getTrim(searchParams.get('trim'))
  const requestedRealm = parseRealmFilterKey(searchParams.get('realm'))
  const requestedMountainRange = premiumAllowed ? parseRankingMountainRange(searchParams) : null
  const hasMountainRangeQuery = hasRankingMountainRangeParams(searchParams)
  const shouldNormalizeMountainRangeQuery = premiumAllowed
    && hasMountainRangeQuery
    && !isCanonicalRankingMountainRangeParams(searchParams, requestedMountainRange)
  const rankingRealmSelected = requestedRealm === REALM_FILTER_ALL
    || RANKING_REALMS.some((option) => option.key === requestedRealm)
  const realm = premiumAllowed && memberBoard && rankingRealmSelected
    ? requestedRealm
    : REALM_FILTER_ALL
  const rawRealm = searchParams.get('realm')
  const shouldNormalizeRealm = rawRealm != null
    && rawRealm !== REALM_FILTER_ALL
    && !RANKING_REALMS.some((option) => option.key === rawRealm)
  const allianceSelectionKey = JSON.stringify(premiumAllowed ? searchParams.getAll('alliance') : ['all'])
  const allianceTags = useMemo(() => normalizeRankingAlliances(JSON.parse(allianceSelectionKey)), [allianceSelectionKey])
  const hasRestrictedRankingParams = requestedBoard !== 'alliance_power'
    || searchParams.has('alliance')
    || searchParams.has('sort')
    || searchParams.has('trim')
    || searchParams.has('realm')
    || searchParams.has('attribute')
    || searchParams.has('direction')
    || searchParams.has('days')
    || hasMountainRangeQuery
  const [loadedState, setLoadedState] = useState<{ key: string; retryKey: number; response: LocalRankingsResponse } | null>(null)
  const data = loadedState?.response ?? null
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [retryKey, setRetryKey] = useState(0)
  const [allianceFiltersOpen, setAllianceFiltersOpen] = useState(false)
  const [draftAlliances, setDraftAlliances] = useState<string[]>(['all'])
  const [realmFiltersOpen, setRealmFiltersOpen] = useState(false)
  const requestedMountainMinSid = requestedMountainRange?.minSid ?? null
  const requestedMountainMaxSid = requestedMountainRange?.maxSid ?? null
  const requestMountainRange = useMemo(() => {
    if (requestedMountainMinSid == null && requestedMountainMaxSid == null) return null
    return {
      ...(requestedMountainMinSid != null ? { minSid: requestedMountainMinSid } : {}),
      ...(requestedMountainMaxSid != null ? { maxSid: requestedMountainMaxSid } : {}),
    }
  }, [requestedMountainMinSid, requestedMountainMaxSid])
  const requestKey = rankingRequestKey({
    board,
    sort,
    trim,
    allianceTags,
    realm,
    attributeMode,
    direction,
    growthDays,
    range: requestMountainRange,
    premiumAllowed,
  })

  useEffect(() => {
    if (authLoading) return
    if (loadedState?.key === requestKey && loadedState.retryKey === retryKey) {
      setLoading(false)
      setError(null)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const response = await fetchLocalRankings(
            {
              board,
              sort,
              trim,
              allianceTags,
              realm,
              attributeMode,
              direction,
              ...(growthBoard ? { growthDays } : {}),
              ...(premiumAllowed && requestMountainRange
                ? { minSid: requestMountainRange.minSid, maxSid: requestMountainRange.maxSid }
                : {}),
            },
            { signal: controller.signal, visit: pointsAccess ? visit : undefined },
          )
          if (!controller.signal.aborted) {
            const catalog = isValidMountainCatalog(response.mountains) ? response.mountains : null
            const selectedMountainRange = isValidMountainRange(response.selectedMountainRange)
              ? response.selectedMountainRange
              : null
            const selectedRange = requestMountainRange && premiumAllowed
              ? selectedMountainRange
                ? catalog
                  ? normalizeRankingMountainRange(selectedMountainRange, catalog)
                  : selectedMountainRange
                : catalog
                  ? resolveRankingMountainRange(requestMountainRange, catalog)
                  : null
              : null
            const canonicalRequestRange = selectedRange ?? (premiumAllowed ? requestMountainRange : null)
            const responseKey = rankingRequestKey({
              board,
              sort,
              trim,
              allianceTags,
              realm,
              attributeMode,
              direction,
              growthDays,
              range: canonicalRequestRange,
              premiumAllowed,
            })
            setLoadedState({ key: responseKey, retryKey, response })

            if (requestMountainRange && selectedRange) {
              setSearchParams((current) => {
                const currentRange = parseRankingMountainRange(current)
                if (!currentRange
                  || currentRange.minSid !== requestMountainRange.minSid
                  || currentRange.maxSid !== requestMountainRange.maxSid) return current
                if (currentRange.minSid === selectedRange.minSid
                  && currentRange.maxSid === selectedRange.maxSid
                  && isCanonicalRankingMountainRangeParams(current, currentRange)) return current
                return setRankingMountainRangeParams(current, selectedRange)
              }, { replace: true })
            }
          }
        } catch (requestError) {
          if (!controller.signal.aborted) {
            setError(requestError instanceof Error ? requestError.message : '加载排行榜失败')
          }
        } finally {
          if (!controller.signal.aborted) setLoading(false)
        }
      })()
    }, 150)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [
    allianceTags,
    authLoading,
    pointsAccess,
    visit,
    board,
    realm,
    sort,
    trim,
    retryKey,
    attributeMode,
    direction,
    growthBoard,
    growthDays,
    premiumAllowed,
    requestMountainRange,
    requestKey,
    loadedState?.key,
    loadedState?.retryKey,
    setSearchParams,
  ])

  useEffect(() => {
    if (authLoading || premiumAllowed || !hasRestrictedRankingParams) return
    setSearchParams((current) => {
      const params = new URLSearchParams(current)
      params.set('board', 'alliance_power')
      params.delete('sort')
      params.delete('trim')
      params.delete('alliance')
      params.delete('realm')
      params.delete('attribute')
      params.delete('direction')
      params.delete('days')
      params.delete('sid_min')
      params.delete('sid_max')
      return params
    }, { replace: true })
  }, [authLoading, hasRestrictedRankingParams, premiumAllowed, setSearchParams])

  useEffect(() => {
    if (authLoading || !premiumAllowed || !shouldNormalizeMountainRangeQuery) return
    setSearchParams((current) => {
      const range = parseRankingMountainRange(current)
      return setRankingMountainRangeParams(current, range)
    }, { replace: true })
  }, [authLoading, premiumAllowed, setSearchParams, shouldNormalizeMountainRangeQuery])

  useEffect(() => {
    if (authLoading || !premiumAllowed || !shouldNormalizeRealm) return
    setSearchParams((current) => {
      const params = new URLSearchParams(current)
      params.delete('realm')
      return params
    }, { replace: true })
  }, [authLoading, premiumAllowed, setSearchParams, shouldNormalizeRealm])

  useEffect(() => {
    if (authLoading || !premiumAllowed || !shouldNormalizeDirection) return
    setSearchParams((current) => {
      const params = new URLSearchParams(current)
      params.set('direction', 'desc')
      return params
    }, { replace: true })
  }, [authLoading, premiumAllowed, setSearchParams, shouldNormalizeDirection])

  useEffect(() => {
    if (authLoading || !premiumAllowed || !shouldNormalizeAttribute) return
    setSearchParams((current) => {
      const params = new URLSearchParams(current)
      params.set('attribute', 'damage')
      params.set('direction', 'desc')
      params.set('sort', 'sum')
      return params
    }, { replace: true })
  }, [authLoading, premiumAllowed, setSearchParams, shouldNormalizeAttribute])

  function updateParams(next: Partial<{
    attributeMode: RankingAttributeMode
    direction: 'desc'
    board: LocalRankingBoard
    growthDays: number
    sort: LocalRankingSort
    trim: number
    allianceTags: string[]
    realm: RealmFilterKey
    mountainRange: MountainRangeValue | null
  }>) {
    const params = new URLSearchParams(searchParams)
    if (next.board) params.set('board', next.board)
    if (next.attributeMode) params.set('attribute', next.attributeMode)
    if (next.direction) params.set('direction', next.direction)
    if (next.growthDays != null) params.set('days', String(next.growthDays))
    if (next.sort) params.set('sort', next.sort)
    if (next.trim != null) params.set('trim', String(next.trim))
    if (next.allianceTags) {
      params.delete('alliance')
      for (const key of normalizeRankingAlliances(next.allianceTags)) params.append('alliance', key)
    }
    if (next.realm) {
      if (next.realm === REALM_FILTER_ALL) params.delete('realm')
      else params.set('realm', next.realm)
    }
    if (next.mountainRange !== undefined) {
      return setSearchParams(setRankingMountainRangeParams(params, next.mountainRange), { replace: true })
    }
    setSearchParams(params, { replace: true })
  }

  function cycleSort(value: LocalRankingSort) {
    updateParams({ sort: value, direction: 'desc' })
  }

  const currentData = loadedState?.key === requestKey && loadedState.retryKey === retryKey
    ? loadedState.response
    : null
  const rows = currentData?.board === board && (!attributeBoard || (currentData.attributeMode || 'damage') === attributeMode)
    ? currentData.rows
    : []
  const rankingPending = loading || currentData == null
  const showGuestAccessNote = !authLoading && !premiumAllowed
  const visibleRankingTabs = premiumAllowed ? RANKING_TABS : RANKING_TABS.slice(0, 1)
  const allianceTagOptions = data?.allianceTags || []
  const selectedAllianceTagLabel = allianceTags.includes(ALL_ALLIANCE_TAGS)
    ? '全部'
    : allianceTags.length > 1
      ? `已选 ${allianceTags.length} ${allianceTags.includes(NO_ALLIANCE_TAG) ? '项' : '个联盟'}`
      : allianceTags[0] === NO_ALLIANCE_TAG
      ? '无联盟'
      : allianceTagOptions.find((option) => option.key === allianceTags[0])?.name || '已选 1 个联盟'
  const selectedRealmLabel = realm === REALM_FILTER_ALL
    ? '全部'
    : RANKING_REALMS.find((option) => option.key === realm)?.label || '全部'
  const responseMountainCatalog = data?.mountains
  const mountainCatalogIsValid = isValidMountainCatalog(responseMountainCatalog)
  const mountainCatalog = mountainCatalogIsValid ? responseMountainCatalog : EMPTY_RANKING_MOUNTAIN_CATALOG
  const mountainRangeForDisplay = resolveRankingMountainRange(requestedMountainRange, mountainCatalog)

  return (
    <div className="rankings-page">
      <h1 className="page-title">排行榜</h1>
      {showGuestAccessNote && (
        <div className="ranking-access-note">
          非会员可查看妖盟战力榜前 10 名。
          {!user && <Link to="/login">登录</Link>}
        </div>
      )}

      <div className="ranking-tabs" role="tablist" aria-label="排行榜类型">
        {visibleRankingTabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            role="tab"
            aria-selected={board === tab.key}
            className={board === tab.key ? 'active' : undefined}
            onClick={() => updateParams({ board: tab.key })}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {premiumAllowed && <div className="ranking-controls" aria-label="排行榜筛选与计算方式">
        <div className="ranking-mountain-range">
          <MountainRangeFilter
            catalog={mountainCatalog}
            value={mountainRangeForDisplay}
            onChange={(range) => updateParams({ mountainRange: range })}
            onReset={() => updateParams({ mountainRange: null })}
            disabled={!mountainCatalogIsValid}
          />
        </div>
        <div className="ranking-primary-filters">
          <div className="ranking-alliance-filter">
            <button
              type="button"
              className="distribution-filter-trigger"
              aria-expanded={allianceFiltersOpen}
              aria-controls="ranking-alliance-filters"
              onClick={() => {
                if (!allianceFiltersOpen) setDraftAlliances(allianceTags)
                setAllianceFiltersOpen((open) => !open)
                setRealmFiltersOpen(false)
              }}
            >
              <span aria-hidden="true">⌄</span>
              按联盟筛选
              <strong>{selectedAllianceTagLabel}</strong>
            </button>
            {allianceFiltersOpen && (
              <div
                id="ranking-alliance-filters"
                className="distribution-filter-panel distribution-alliance-filter-panel ranking-alliance-filter-panel"
              >
                <div className="ranking-alliance-options" role="group" aria-label="排行榜联盟筛选">
                  {[{ key: ALL_ALLIANCE_TAGS, name: '全部联盟' }, { key: NO_ALLIANCE_TAG, name: '无联盟' }].map(option => (
                    <label key={option.key} className={`ranking-alliance-option${draftAlliances.includes(option.key) ? ' selected' : ''}`}>
                      <input type="checkbox" checked={draftAlliances.includes(option.key)} onChange={() => setDraftAlliances(current => toggleRankingAlliance(current, option.key))} />
                      <span className="ranking-alliance-option__content">
                        <span className="ranking-alliance-option__name">{option.name}</span>
                      </span>
                    </label>
                  ))}
                  {allianceTagOptions.map((option) => (
                    <label
                      key={option.key}
                      className={`ranking-alliance-option${draftAlliances.includes(option.key) ? ' selected' : ''}`}
                      style={{ '--tag-color': option.color } as CSSProperties}
                    >
                      <input type="checkbox" checked={draftAlliances.includes(option.key)} onChange={() => setDraftAlliances(current => toggleRankingAlliance(current, option.key))} />
                      <span className="ranking-alliance-option__content">
                        <span className="ranking-alliance-option__name">{option.name}</span>
                        <small>
                          {option.minSid != null && option.maxSid != null
                            ? `(${option.minSid}-${option.maxSid}山头·${option.count}盟)`
                            : `(${option.count}盟)`}
                        </small>
                      </span>
                    </label>
                  ))}
                </div>
                <div className="ranking-alliance-actions">
                  <button type="button" className="btn btn-sm" onClick={() => setDraftAlliances(['all'])}>清空</button>
                  <button type="button" className="btn btn-sm" onClick={() => setAllianceFiltersOpen(false)}>取消</button>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => {
                    updateParams({ allianceTags: draftAlliances })
                    setAllianceFiltersOpen(false)
                  }}>确定</button>
                </div>
              </div>
            )}
          </div>

          {memberBoard && (
            <div className="ranking-realm-filter">
              <button
                type="button"
                className="distribution-filter-trigger"
                aria-expanded={realmFiltersOpen}
                aria-controls="ranking-realm-filters"
                onClick={() => {
                  setRealmFiltersOpen((open) => !open)
                  setAllianceFiltersOpen(false)
                }}
              >
                <span aria-hidden="true">⌄</span>
                按境界筛选
                <strong>{selectedRealmLabel}</strong>
              </button>
              {realmFiltersOpen && (
                <div
                  id="ranking-realm-filters"
                  className="distribution-filter-panel distribution-alliance-filter-panel ranking-realm-filter-panel"
                >
                  <div className="distribution-alliance-tags" role="group" aria-label="排行榜境界筛选">
                    <button
                      type="button"
                      className={realm === REALM_FILTER_ALL ? 'selected' : ''}
                      aria-pressed={realm === REALM_FILTER_ALL}
                      onClick={() => {
                        updateParams({ realm: REALM_FILTER_ALL })
                        setRealmFiltersOpen(false)
                      }}
                    >
                      全部境界
                    </button>
                    {RANKING_REALMS.map((option) => (
                      <button
                        key={option.key}
                        type="button"
                        className={realm === option.key ? 'selected' : ''}
                        aria-pressed={realm === option.key}
                        onClick={() => {
                          updateParams({ realm: parseRealmFilterKey(option.key) })
                          setRealmFiltersOpen(false)
                        }}
                      >
                        {option.label}
                        <small>{formatRealmRange(option.minLevel, option.maxLevel)}</small>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

         {attributeBoard && (
           <>
             <div className="ranking-control-row">
               <span>属性</span>
               <div className="ranking-option-group" role="group" aria-label="属性模式">
                 {primaryAttributeModes.map(mode => <button key={mode.key} type="button" aria-pressed={attributeMode === mode.key} className={attributeMode === mode.key ? 'active' : undefined} onClick={() => updateParams({ attributeMode: mode.key, sort: 'sum', direction: 'desc' })}>{mode.label}</button>)}
               </div>
             </div>
             <div className="ranking-control-row ranking-extra-attribute-row">
               <span>更多属性</span>
               <div className="ranking-extra-attribute-picker">
                 <div className="ranking-option-group" role="group" aria-label="更多属性分类">
                   {EXTRA_ATTRIBUTE_GROUPS.map((group) => {
                     const firstMode = EXTRA_RANKING_ATTRIBUTE_MODES.find((mode) => mode.group === group.id)
                     return (
                       <button
                         key={group.id}
                         type="button"
                         aria-pressed={selectedExtraGroup === group.id}
                         className={selectedExtraGroup === group.id ? 'active' : undefined}
                         onClick={() => firstMode && updateParams({ attributeMode: firstMode.key, sort: 'sum', direction: 'desc' })}
                       >
                         {group.name}
                       </button>
                     )
                   })}
                 </div>
                 <div className="ranking-option-group" role="group" aria-label="更多属性选项">
                   {EXTRA_RANKING_ATTRIBUTE_MODES
                     .filter((mode) => mode.group === selectedExtraGroup)
                     .map((mode) => (
                       <button
                         key={mode.key}
                         type="button"
                         aria-pressed={attributeMode === mode.key}
                         className={attributeMode === mode.key ? 'active' : undefined}
                         onClick={() => updateParams({ attributeMode: mode.key, sort: 'sum', direction: 'desc' })}
                       >
                         {mode.label}
                       </button>
                     ))}
                 </div>
               </div>
             </div>
           </>
         )}

         {growthBoard && (
           <div className="ranking-control-row">
             <span>统计周期</span>
             <div className="ranking-option-group" role="group" aria-label="增幅统计周期">
               {RANKING_GROWTH_DAY_OPTIONS.map((days) => (
                 <button
                   key={days}
                   type="button"
                   aria-pressed={growthDays === days}
                   className={growthDays === days ? 'active' : undefined}
                   onClick={() => updateParams({ growthDays: days })}
                 >
                   近{days}日
                 </button>
               ))}
             </div>
           </div>
         )}

         {(attributeBoard || board === 'alliance_avg_level') && (
           <>
           {attributeBoard && pairedAttribute && (
            <div className="ranking-control-row">
              <span>排序依据</span>
              <div className="ranking-option-group">
                {([
                  ['sum', `${attributeLabels.kind === 'paired' ? attributeLabels.sum : PAIRED_RANKING_ATTRIBUTE_MODES[0].sum}${growthBoard ? '增幅' : ''}`],
                  ['buff', `${memberBoard ? '' : '平均'}${attributeLabels.kind === 'paired' ? attributeLabels.first : PAIRED_RANKING_ATTRIBUTE_MODES[0].first}${growthBoard ? '增幅' : ''}`],
                  ['reduction', `${memberBoard ? '' : '平均'}${attributeLabels.kind === 'paired' ? attributeLabels.second : PAIRED_RANKING_ATTRIBUTE_MODES[0].second}${growthBoard ? '增幅' : ''}`],
                ] as Array<[LocalRankingSort, string]>).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={sort === value ? 'active' : undefined}
                    aria-pressed={sort === value}
                    onClick={() => cycleSort(value)}
                  >
                    {label}{sort === value ? ' ↓' : ''}
                  </button>
                ))}
              </div>
            </div>
          )}
          {!memberBoard && <div className="ranking-control-row">
            <span>去极值</span>
            <div className="ranking-option-group">
              {TRIM_OPTIONS.map((value) => (
                <button
                  key={value}
                  type="button"
                  className={trim === value ? 'active' : undefined}
                  onClick={() => updateParams({ trim: value })}
                >
                  {value === 0 ? '完整' : `去±${value}`}
                </button>
              ))}
            </div>
            <small>去掉每盟最高、最低各 N 名后计算平均</small>
          </div>}
          </>
        )}
      </div>}

      {error && (
        <div className="ranking-error" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-sm" onClick={() => setRetryKey((key) => key + 1)}>
            重试
          </button>
        </div>
      )}

      {!error && (
        <div className="card ranking-list" aria-busy={rankingPending}>
          {rankingPending ? <RankingLoadingRows /> : (
            <>
              {rows.map((row, index) => (
                <RankingRow
                  key={`${row.board}-${row.regionId}-${row.unionId}-${'playerId' in row ? row.playerId : ''}`}
                  index={index}
                  row={row}
                  sort={sort}
                />
              ))}
              {!rows.length && <div className="ranking-state">暂无排行数据</div>}
            </>
          )}
        </div>
      )}
    </div>
  )
}

function RankingLoadingRows() {
  return (
    <>
      <span className="sr-only">排行榜加载中</span>
      {Array.from({ length: 10 }, (_, index) => (
        <div className="list-row ranking-row-skeleton" aria-hidden="true" key={index}>
          <span className="ranking-row-skeleton__rank" />
          <span className="ranking-row-skeleton__identity" />
          <span className="ranking-row-skeleton__value" />
        </div>
      ))}
    </>
  )
}
