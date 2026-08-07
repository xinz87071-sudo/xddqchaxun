import { useEffect, useState, type CSSProperties } from 'react'
import { Link, useSearchParams } from '../router'
import { PowerText } from '../components/PowerText'
import { useAuth } from '../auth/AuthContext'
import { fetchLocalRankings } from '../localData/client'
import type {
  LocalRankingBoard,
  LocalRankingRow,
  LocalRankingsResponse,
  LocalRankingSort,
} from '../localData/types'
import { formatAttrPercent } from '../utils/format'
import {
  MAJOR_REALMS,
  parseRealmFilterKey,
  REALM_FILTER_ALL,
  type RealmFilterKey,
} from '../utils/realm'

const RANKING_TABS: Array<{ key: LocalRankingBoard; label: string }> = [
  { key: 'alliance_power', label: '妖盟战力榜' },
  { key: 'alliance_avg_bonus', label: '妖盟平均增减和榜' },
  { key: 'alliance_avg_level', label: '妖盟平均等级榜' },
  { key: 'leader_power', label: '成员战力榜' },
  { key: 'leader_bonus', label: '成员增减榜' },
]

const RANKING_BOARDS = new Set(RANKING_TABS.map((tab) => tab.key))
const RANKING_SORTS = new Set<LocalRankingSort>(['sum', 'buff', 'reduction'])
const TRIM_OPTIONS = [0, 1, 2, 5]
const ALL_ALLIANCE_TAGS = 'all'
const NO_ALLIANCE_TAG = 'none'
const RANKING_REALMS = MAJOR_REALMS.filter((realm) => realm.minLevel >= 156)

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
  const requestedAllianceTag = searchParams.get('alliance') || ALL_ALLIANCE_TAGS
  const allianceTag = premiumAllowed ? requestedAllianceTag : ALL_ALLIANCE_TAGS
  const hasRestrictedRankingParams = requestedBoard !== 'alliance_power'
    || searchParams.has('alliance')
    || searchParams.has('sort')
    || searchParams.has('trim')
    || searchParams.has('realm')
  const [data, setData] = useState<LocalRankingsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [retryKey, setRetryKey] = useState(0)
  const [allianceFiltersOpen, setAllianceFiltersOpen] = useState(false)
  const [realmFiltersOpen, setRealmFiltersOpen] = useState(false)

  useEffect(() => {
    if (authLoading) return
    const controller = new AbortController()
    ;(async () => {
      setLoading(true)
      setError(null)
      try {
        const response = await fetchLocalRankings(
          { board, sort, trim, allianceTag, realm },
          { signal: controller.signal },
        )
        setData(response)
      } catch (requestError) {
        if (!controller.signal.aborted) {
          setError(requestError instanceof Error ? requestError.message : '加载排行榜失败')
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    })()
    return () => controller.abort()
  }, [allianceTag, authLoading, board, realm, sort, trim, retryKey])

  useEffect(() => {
    if (authLoading || premiumAllowed || !hasRestrictedRankingParams) return
    setSearchParams((current) => {
      const params = new URLSearchParams(current)
      params.set('board', 'alliance_power')
      params.delete('sort')
      params.delete('trim')
      params.delete('alliance')
      params.delete('realm')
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

  function updateParams(next: Partial<{
    board: LocalRankingBoard
    sort: LocalRankingSort
    trim: number
    allianceTag: string
    realm: RealmFilterKey
  }>) {
    const params = new URLSearchParams(searchParams)
    if (next.board) params.set('board', next.board)
    if (next.sort) params.set('sort', next.sort)
    if (next.trim != null) params.set('trim', String(next.trim))
    if (next.allianceTag) params.set('alliance', next.allianceTag)
    if (next.realm) {
      if (next.realm === REALM_FILTER_ALL) params.delete('realm')
      else params.set('realm', next.realm)
    }
    setSearchParams(params, { replace: true })
  }

  const rows = data?.board === board ? data.rows : []
  const showGuestAccessNote = !authLoading && !premiumAllowed
  const visibleRankingTabs = premiumAllowed ? RANKING_TABS : RANKING_TABS.slice(0, 1)
  const allianceTagOptions = data?.allianceTags || []
  const selectedAllianceTagLabel = allianceTag === ALL_ALLIANCE_TAGS
    ? '全部'
    : allianceTag === NO_ALLIANCE_TAG
      ? '无联盟'
      : allianceTagOptions.find((option) => option.key === allianceTag)?.name || '全部'
  const selectedRealmLabel = realm === REALM_FILTER_ALL
    ? '全部'
    : RANKING_REALMS.find((option) => option.key === realm)?.label || '全部'

  useEffect(() => {
    if (
      !data
      || allianceTag === ALL_ALLIANCE_TAGS
      || allianceTag === NO_ALLIANCE_TAG
      || data.allianceTags.some((option) => option.key === allianceTag)
    ) return
    setSearchParams((current) => {
      const params = new URLSearchParams(current)
      params.set('alliance', ALL_ALLIANCE_TAGS)
      return params
    }, { replace: true })
  }, [allianceTag, data, setSearchParams])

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
                <div className="distribution-alliance-tags" role="group" aria-label="排行榜联盟筛选">
                  <button
                    type="button"
                    className={allianceTag === ALL_ALLIANCE_TAGS ? 'selected' : ''}
                    aria-pressed={allianceTag === ALL_ALLIANCE_TAGS}
                    onClick={() => {
                      updateParams({ allianceTag: ALL_ALLIANCE_TAGS })
                      setAllianceFiltersOpen(false)
                    }}
                  >
                    全部联盟
                  </button>
                  <button
                    type="button"
                    className={allianceTag === NO_ALLIANCE_TAG ? 'selected' : ''}
                    aria-pressed={allianceTag === NO_ALLIANCE_TAG}
                    onClick={() => {
                      updateParams({ allianceTag: NO_ALLIANCE_TAG })
                      setAllianceFiltersOpen(false)
                    }}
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
                      onClick={() => {
                        updateParams({ allianceTag: option.key })
                        setAllianceFiltersOpen(false)
                      }}
                    >
                      {option.name}
                      <small>
                        {option.minSid != null && option.maxSid != null
                          ? `(${option.minSid}-${option.maxSid}山头 · ${option.count}盟)`
                          : `(${option.count}盟)`}
                      </small>
                    </button>
                  ))}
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
                        <small>Lv.{option.minLevel}-{option.maxLevel}</small>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {(board === 'alliance_avg_bonus' || board === 'alliance_avg_level') && (
          <>
          {board === 'alliance_avg_bonus' && (
            <div className="ranking-control-row">
              <span>排序依据</span>
              <div className="ranking-option-group">
                {([
                  ['sum', '增减和'],
                  ['buff', '平均增'],
                  ['reduction', '平均减'],
                ] as Array<[LocalRankingSort, string]>).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={sort === value ? 'active' : undefined}
                    onClick={() => updateParams({ sort: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="ranking-control-row">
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
          </div>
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

function RankingRow({ index, row }: { index: number; row: LocalRankingRow }) {
  const guildUrl = `/guild/cross/${row.regionId}/${row.unionId}`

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
          <strong>{formatAttrPercent(row.avgBonusSum)}</strong>
          <span className="metric-buff">均增 {formatAttrPercent(row.avgDamageBuff)}</span>
          <span className="metric-reduction">均减 {formatAttrPercent(row.avgDamageReduction)}</span>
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
      ) : (
        <div className="ranking-metrics">
          <span className="metric-buff">增 {formatAttrPercent(row.damageBuff)}</span>
          <span className="metric-reduction">减 {formatAttrPercent(row.damageReduction)}</span>
          <strong>{formatAttrPercent(row.bonusSum)}</strong>
        </div>
      )}
    </div>
  )
}
