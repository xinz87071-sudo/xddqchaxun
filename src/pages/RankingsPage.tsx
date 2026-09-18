import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { Link, useSearchParams } from '../router'
import { PowerText } from '../components/PowerText'
import { useAuth } from '../auth/AuthContext'
import { fetchLocalRankings } from '../localData/client'
import { normalizeRankingAlliances, toggleRankingAlliance } from '../localData/rankingAlliances'
import type {
  LocalRankingBoard,
  LocalRankingRow,
  LocalRankingsResponse,
  LocalRankingSort,
} from '../localData/types'
import { formatAttrPercent, formatNumber } from '../utils/format'
import {
  PAIRED_RANKING_ATTRIBUTE_MODES,
  RANKING_ATTRIBUTE_MODES,
  isScalarRankingAttributeMode,
  parseRankingAttributeMode,
  rankingAttributeLabels,
  type RankingAttributeMode,
} from '../localData/rankingAttributes'
import {
  MAJOR_REALMS,
  parseRealmFilterKey,
  REALM_FILTER_ALL,
  type RealmFilterKey,
} from '../utils/realm'

const RANKING_TABS: Array<{ key: LocalRankingBoard; label: string }> = [
  { key: 'alliance_power', label: '妖盟战力榜' },
  { key: 'alliance_avg_bonus', label: '妖盟平均属性榜' },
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

export function RankingsPage() {
  const { user, loading: authLoading } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const requestedBoard = getBoard(searchParams.get('board'))
  const premiumAllowed = user?.role === 'member' || user?.role === 'admin'
  const board = premiumAllowed ? requestedBoard : 'alliance_power'
  const memberBoard = board === 'leader_power' || board === 'leader_bonus'
  const sort = getSort(searchParams.get('sort'))
  const attributeBoard = board === 'alliance_avg_bonus' || board === 'leader_bonus'
  const requestedAttributeMode = parseRankingAttributeMode(searchParams.get('attribute'))
  const attributeMode = board === 'alliance_avg_bonus' && isScalarRankingAttributeMode(requestedAttributeMode)
    ? 'damage'
    : requestedAttributeMode
  const attributeLabels = rankingAttributeLabels(attributeMode)
  const scalarAttribute = board === 'leader_bonus' && attributeLabels.kind === 'scalar'
  const direction = 'desc' as const
  const shouldNormalizeDirection = searchParams.get('direction') === 'asc'
  const shouldNormalizeAttribute = board === 'alliance_avg_bonus'
    && isScalarRankingAttributeMode(requestedAttributeMode)
  const trim = getTrim(searchParams.get('trim'))
  const requestedRealm = parseRealmFilterKey(searchParams.get('realm'))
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
  const [data, setData] = useState<LocalRankingsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [retryKey, setRetryKey] = useState(0)
  const [allianceFiltersOpen, setAllianceFiltersOpen] = useState(false)
  const [draftAlliances, setDraftAlliances] = useState<string[]>(['all'])
  const [realmFiltersOpen, setRealmFiltersOpen] = useState(false)

  useEffect(() => {
    if (authLoading) return
    const controller = new AbortController()
    ;(async () => {
      setLoading(true)
      setError(null)
      try {
        const response = await fetchLocalRankings(
          { board, sort, trim, allianceTags, realm, attributeMode, direction },
          { signal: controller.signal },
        )
        if (!controller.signal.aborted) setData(response)
      } catch (requestError) {
        if (!controller.signal.aborted) {
          setError(requestError instanceof Error ? requestError.message : '加载排行榜失败')
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    })()
    return () => controller.abort()
  }, [allianceTags, authLoading, board, realm, sort, trim, retryKey, attributeMode, direction])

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
      return params
    }, { replace: true })
  }, [authLoading, hasRestrictedRankingParams, premiumAllowed, setSearchParams])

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
    sort: LocalRankingSort
    trim: number
    allianceTags: string[]
    realm: RealmFilterKey
  }>) {
    const params = new URLSearchParams(searchParams)
    if (next.board) params.set('board', next.board)
    if (next.attributeMode) params.set('attribute', next.attributeMode)
    if (next.direction) params.set('direction', next.direction)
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
    setSearchParams(params, { replace: true })
  }

  function cycleSort(value: LocalRankingSort) {
    updateParams({ sort: value, direction: 'desc' })
  }

  const rows = data?.board === board && (!attributeBoard || (data.attributeMode || 'damage') === attributeMode) ? data.rows : []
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

         {attributeBoard && <div className="ranking-control-row">
           <span>属性</span>
           <div className="ranking-option-group" role="group" aria-label="属性模式">
             {(board === 'leader_bonus' ? RANKING_ATTRIBUTE_MODES : PAIRED_RANKING_ATTRIBUTE_MODES).map(mode => <button key={mode.key} type="button" aria-pressed={attributeMode === mode.key} className={attributeMode === mode.key ? 'active' : undefined} onClick={() => updateParams({ attributeMode: mode.key, sort: 'sum', direction: 'desc' })}>{mode.label}</button>)}
           </div>
         </div>}

         {(attributeBoard || board === 'alliance_avg_level') && (
           <>
           {attributeBoard && !scalarAttribute && (
            <div className="ranking-control-row">
              <span>排序依据</span>
              <div className="ranking-option-group">
                {([
                  ['sum', attributeLabels.kind === 'paired' ? attributeLabels.sum : PAIRED_RANKING_ATTRIBUTE_MODES[0].sum],
                  ['buff', `${memberBoard ? '' : '平均'}${attributeLabels.kind === 'paired' ? attributeLabels.first : PAIRED_RANKING_ATTRIBUTE_MODES[0].first}`],
                  ['reduction', `${memberBoard ? '' : '平均'}${attributeLabels.kind === 'paired' ? attributeLabels.second : PAIRED_RANKING_ATTRIBUTE_MODES[0].second}`],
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
        <div className="card ranking-list" aria-busy={loading}>
          {loading ? <RankingLoadingRows /> : (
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

function RankIndex({ index }: { index: number }) {
  return <span className={`rank-idx ${index < 3 ? 'top' : ''}`}>{index + 1}</span>
}

function GuildIdentity({ row }: { row: LocalRankingRow }) {
  return (
    <div className="grow">
      <div className="title guild-rank-name">
        <span>{row.allianceName}</span>
        {row.allianceTag && (
          <span
            className="distribution-alliance-tag"
            style={{ '--tag-color': row.allianceTag.color } as CSSProperties}
          >
            {row.allianceTag.name}
          </span>
        )}
      </div>
      <div className="sub">
        {row.regionName}
        {row.memberCount > 0 ? ` · ${row.memberCount} 人` : ''}
      </div>
    </div>
  )
}

function rankingPrimaryValue(row: LocalRankingRow, sort: LocalRankingSort): number {
  if (row.board === 'alliance_avg_bonus') {
    if (sort === 'buff') return row.attributeFirst ?? row.avgDamageBuff
    if (sort === 'reduction') return row.attributeSecond ?? row.avgDamageReduction
    return row.attributeSum ?? row.avgBonusSum
  }
  if (row.board === 'leader_bonus') {
    if (rankingAttributeLabels(row.attributeMode).kind === 'scalar') return row.attributeValue ?? 0
    if (sort === 'buff') return row.attributeFirst ?? row.damageBuff ?? 0
    if (sort === 'reduction') return row.attributeSecond ?? row.damageReduction ?? 0
    return row.attributeSum ?? row.bonusSum ?? 0
  }
  return 0
}

function RankingRow({ index, row, sort }: { index: number; row: LocalRankingRow; sort: LocalRankingSort }) {
  const guildUrl = `/guild/cross/${row.regionId}/${row.unionId}`
  const labels = rankingAttributeLabels('attributeMode' in row ? row.attributeMode : 'damage')
  const pairedLabels = labels.kind === 'paired' ? labels : PAIRED_RANKING_ATTRIBUTE_MODES[0]

  if (row.board === 'alliance_power') {
    return (
      <Link to={guildUrl} className="list-row">
        <RankIndex index={index} />
        <GuildIdentity row={row} />
        <PowerText value={row.totalPower} className="ranking-power" />
      </Link>
    )
  }

  if (row.board === 'alliance_avg_bonus') {
    return (
      <Link to={guildUrl} className="list-row">
        <RankIndex index={index} />
        <GuildIdentity row={row} />
        <div className="ranking-metrics">
          <strong>{formatAttrPercent(rankingPrimaryValue(row, sort))}</strong>
           <span className="metric-buff">平均{pairedLabels.first} {formatAttrPercent(row.attributeFirst ?? row.avgDamageBuff)}</span>
           <span className="metric-reduction">平均{pairedLabels.second} {formatAttrPercent(row.attributeSecond ?? row.avgDamageReduction)}</span>
        </div>
      </Link>
    )
  }

  if (row.board === 'alliance_avg_level') {
    return (
      <Link to={guildUrl} className="list-row">
        <RankIndex index={index} />
        <GuildIdentity row={row} />
        <div className="ranking-level">
          <strong>Lv.{row.avgLevel.toFixed(1)}</strong>
          <span>最高 Lv.{Math.round(row.maxLevel)}</span>
        </div>
      </Link>
    )
  }

  return (
    <div className="list-row ranking-member-row">
      <RankIndex index={index} />
      <div className="grow">
        <div className="title">{row.playerName}</div>
        <div className="sub">
          <Link to={guildUrl}>{row.allianceName}</Link>
          {row.allianceTag && (
            <span
              className="distribution-alliance-tag ranking-member-alliance-tag"
              style={{ '--tag-color': row.allianceTag.color } as CSSProperties}
            >
              {row.allianceTag.name}
            </span>
          )}
          <span> · {row.regionName}</span>
          {row.roleLevel > 0 && <span> · Lv.{row.roleLevel}</span>}
        </div>
      </div>
       {row.board === 'leader_power' ? (
         <PowerText value={row.power} className="ranking-power" />
       ) : labels.kind === 'scalar' ? (
         <div className="ranking-level">
           <strong>{formatNumber(row.attributeValue)}{labels.unit}</strong>
           <span>{labels.label}</span>
         </div>
       ) : (
        <div className="ranking-metrics">
           <span className="metric-buff">{pairedLabels.first} {formatAttrPercent(row.attributeFirst ?? row.damageBuff)}</span>
           <span className="metric-reduction">{pairedLabels.second} {formatAttrPercent(row.attributeSecond ?? row.damageReduction)}</span>
          <strong>{formatAttrPercent(rankingPrimaryValue(row, sort))}</strong>
        </div>
      )}
    </div>
  )
}
