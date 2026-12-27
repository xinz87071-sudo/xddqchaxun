import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft, Clock3, LayoutDashboard, MapPin, Settings2,
  TrendingUp, Waypoints,
} from 'lucide-react'
import { Link, useParams } from '../router'
import {
  downloadExport,
  fetchDepartedMembers,
  fetchGuild,
  fetchGuildMembers,
  fetchMemberChanges,
  fetchMemberHistory,
  fetchPowerHistory,
} from '../api/endpoints'
import type {
  DepartedMember,
  GuildDetail,
  JoinedMember,
  Member,
  MemberChanges,
  MemberHistoryRow,
  PowerHistoryRow,
} from '../api/types'
import type { ExportScope } from '../localData/exportScope'
import type { LocalExportOption, ManualGuildRating } from '../localData/types'
import type { GuildSupremeLinesData } from '../../shared/supremeLines'
import { MemberTable } from '../components/MemberTable'
import { JoinedMembersTable } from '../components/JoinedMembersTable'
import { PowerText } from '../components/PowerText'
import { RatingAccountDialog } from '../components/RatingAccountDialog'
import { GuildCompareDialog } from '../components/GuildCompareDialog'
import { GuildSupremeLines } from '../components/GuildSupremeLines'
import type { GuildCompareCandidate } from '../components/guildComparisonData'
import { useAuth } from '../auth/AuthContext'
import { hasPremiumAccess } from '../auth/access'
import {
  fetchGuildSupremeLines,
  fetchLocalDepartedMembers,
  fetchLocalGuild,
  fetchLocalGuildMembers,
  fetchOwnedCrossGuild,
  newPointsVisit,
  setCrossGuildManualRatings,
  fetchLocalCrossMemberHistory,
  fetchLocalCrossPowerHistory,
  downloadOwnedCrossExport,
  fetchLocalMemberChanges,
  fetchLocalMemberHistory,
  fetchLocalPowerHistory,
  isLocalGuildRouteId,
} from '../localData/client'
import { formatDate, formatNumber } from '../utils/format'
import { buildGuildPowerChartData } from './guildPowerChart'
import { resolveGuildViewCapabilities } from './guildViewCapabilities'
import { comparePath } from '../features/playerCompare/model'

type Tab = 'active' | 'departed' | 'joined'

interface GuildComparisonState {
  visit: string
  regionId: number
  unionId: string
  guild: GuildDetail
  members: Member[]
  history: PowerHistoryRow[]
  historyDays: number
}

const GuildComparisonCharts = lazy(() => import('../components/GuildComparisonCharts').then((module) => ({
  default: module.GuildComparisonCharts,
})))
const GuildPowerHistoryChart = lazy(() => import('../components/GuildPowerHistoryChart').then((module) => ({
  default: module.GuildPowerHistoryChart,
})))
const MemberDetailDrawer = lazy(() => import('../components/MemberDetailDrawer').then((module) => ({
  default: module.MemberDetailDrawer,
})))

export function GuildPage() {
  const { user } = useAuth()
  const { id, regionId, unionId } = useParams()
  const isLocalCrossGuild = regionId != null && unionId != null
  const isLocalGuild = !isLocalCrossGuild && isLocalGuildRouteId(id)
  const isLocalOutputsGuild = isLocalGuild || isLocalCrossGuild
  const guildId = Number(id)
  const localCrossRegionId = Number(regionId)

  const [guild, setGuild] = useState<GuildDetail | null>(null)
  const [members, setMembers] = useState<Member[]>([])
  const [departed, setDeparted] = useState<DepartedMember[]>([])
  const [joined, setJoined] = useState<JoinedMember[]>([])
  const [changes, setChanges] = useState<MemberChanges | null>(null)
  const [history, setHistory] = useState<PowerHistoryRow[]>([])
  const [supremeLinesState, setSupremeLinesState] = useState<{
    key: string
    data: GuildSupremeLinesData | null
    error: string | null
    loading: boolean
  } | null>(null)
  const [days, setDays] = useState(30)
  const [tab, setTab] = useState<Tab>('active')
  const [error, setError] = useState<string | null>(null)
  const [errorStatus, setErrorStatus] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [exporting, setExporting] = useState<string | null>(null)
  const memberAccess = hasPremiumAccess(user?.role)
  const [premiumAccess, setPremiumAccess] = useState(memberAccess)
  const [ownGuild, setOwnGuild] = useState(false)
  const [canConfigureRatingAccount, setCanConfigureRatingAccount] = useState(false)
  const [canOpenOverview, setCanOpenOverview] = useState(false)
  const overviewRegionId = guild?.region_id ?? localCrossRegionId
  const [canExportMembers, setCanExportMembers] = useState(false)
  const [exportOptions, setExportOptions] = useState<LocalExportOption[]>([])
  const [ratingConfigured, setRatingConfigured] = useState(false)
  const [manualRatingAssignments, setManualRatingAssignments] = useState<Record<string, ManualGuildRating>>({})
  const [manualRatingSaving, setManualRatingSaving] = useState(false)
  const [ratingDialogOpen, setRatingDialogOpen] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const guildRouteKey = isLocalCrossGuild
    ? `cross:${localCrossRegionId}:${unionId}`
    : isLocalGuild ? 'local' : `remote:${guildId}`
  const guildRequestKey = `${guildRouteKey}:user:${user?.id ?? 'anonymous'}:${user?.role ?? 'none'}:reload:${reloadKey}`
  const pointsVisit = useMemo(newPointsVisit, [guildRouteKey, user?.id])
  const supremeLinesKey = guildRequestKey
  const [guildLoadedKey, setGuildLoadedKey] = useState<string | null>(null)
  const [comparison, setComparison] = useState<GuildComparisonState | null>(null)
  const [comparisonLoading, setComparisonLoading] = useState(false)
  const [comparisonError, setComparisonError] = useState<string | null>(null)
  const [comparisonHistoryLoading, setComparisonHistoryLoading] = useState(false)
  const [comparisonHistoryError, setComparisonHistoryError] = useState<string | null>(null)
  const [comparisonDialogOpen, setComparisonDialogOpen] = useState(false)
  const comparisonRequestId = useRef(0)

  const [selected, setSelected] = useState<Member | null>(null)
  const [memberHist, setMemberHist] = useState<MemberHistoryRow[]>([])
  const [memberHistLoading, setMemberHistLoading] = useState(false)
  const [memberHistoryDays, setMemberHistoryDays] = useState(30)
  const closeMemberDetails = useCallback(() => setSelected(null), [])
  useEffect(() => {
    const memberId = new URLSearchParams(window.location.search).get('member')
    if (memberId && premiumAccess) {
      const member = members.find(row => String(row.id) === memberId)
      if (member) setSelected(member)
    }
  }, [members, premiumAccess])

  useEffect(() => {
    comparisonRequestId.current += 1
    setComparison(null)
    setComparisonLoading(false)
    setComparisonError(null)
    setComparisonHistoryLoading(false)
    setComparisonHistoryError(null)
    setComparisonDialogOpen(false)
  }, [localCrossRegionId, unionId])

  useEffect(() => {
    setGuildLoadedKey(null)
    if (isLocalCrossGuild && (!Number.isFinite(localCrossRegionId) || !unionId)) {
      setError('无效妖盟 id')
      setLoading(false)
      return
    }
    if (!isLocalOutputsGuild && !Number.isFinite(guildId)) {
      setError('无效妖盟 id')
      setLoading(false)
      return
    }
    let dead = false
    ;(async () => {
      setLoading(true)
      setError(null)
      setErrorStatus(null)
      setJoined([])
      setTab('active')
      setCanOpenOverview(false)
      if (!isLocalCrossGuild) {
        setOwnGuild(false)
        setCanConfigureRatingAccount(false)
        setCanExportMembers(false)
        setExportOptions([])
        setRatingConfigured(false)
        setManualRatingAssignments({})
      }
      try {
        if (isLocalCrossGuild) {
          const data = await fetchOwnedCrossGuild(localCrossRegionId, unionId, { visit: pointsVisit })
          if (dead) return
          setGuild(data.guild)
          setMembers(data.members)
          setDeparted(data.departed)
          setJoined(data.joined || [])
          setChanges(data.changes)
          setPremiumAccess(data.access?.premium !== false || data.access?.pointsRead === true)
          setOwnGuild(data.access?.ownGuild === true)
          setCanConfigureRatingAccount(data.access?.canConfigureRatingAccount === true)
          setCanOpenOverview(data.access?.canOpenOverview === true)
           setCanExportMembers(data.access?.canExportMembers === true)
           setExportOptions(data.access?.exportOptions || [])
           setRatingConfigured(data.meta.ratingConfigured === true)
           setManualRatingAssignments(data.manualRatingManagement?.assignments || {})
          setGuildLoadedKey(guildRequestKey)
          return
        }
        if (isLocalGuild) {
          if (user?.role === 'user') {
            const g = await fetchLocalGuild()
            if (dead) return
            setGuild(g)
            setMembers([])
            setDeparted([])
            setChanges({ days: 30, joined: 0, left: 0 })
            setPremiumAccess(false)
            setGuildLoadedKey(guildRequestKey)
            return
          }
          const [g, m, d, c] = await Promise.all([
            fetchLocalGuild(),
            fetchLocalGuildMembers(),
            fetchLocalDepartedMembers(),
            fetchLocalMemberChanges(),
          ])
          if (dead) return
          setGuild(g)
          setMembers(m)
          setDeparted(d)
          setChanges(c)
          setGuildLoadedKey(guildRequestKey)
          return
        }
        const [g, m, d, c] = await Promise.all([
          fetchGuild(guildId),
          fetchGuildMembers(guildId),
          fetchDepartedMembers(guildId),
          fetchMemberChanges(guildId),
        ])
        if (dead) return
        setGuild(g)
        setMembers(m)
        setDeparted(d)
        setChanges(c)
        setGuildLoadedKey(guildRequestKey)
      } catch (e: unknown) {
        if (!dead) {
          const status = (e as { status?: number; response?: { status?: number } })?.status
            ?? (e as { response?: { status?: number } })?.response?.status
          setErrorStatus(status ?? null)
          setError(status === 401
            ? '需要登录后查看（或无权限）'
            : status === 404
              ? '该妖盟暂无本机采集详情'
              : status === 429 && e instanceof Error ? e.message : '加载妖盟失败')
        }
      } finally {
        if (!dead) setLoading(false)
      }
    })()
    return () => {
      dead = true
    }
  }, [guildId, guildRequestKey, isLocalCrossGuild, isLocalGuild, isLocalOutputsGuild, localCrossRegionId, pointsVisit, reloadKey, unionId, user?.role])

  useEffect(() => {
    if (!premiumAccess) {
      setHistory([])
      return
    }
    if (isLocalCrossGuild && (!Number.isFinite(localCrossRegionId) || !unionId || guildLoadedKey !== guildRequestKey)) return
    if (!isLocalOutputsGuild && !Number.isFinite(guildId)) return
    let dead = false
    ;(async () => {
      try {
        const rows = isLocalCrossGuild
          ? await fetchLocalCrossPowerHistory(localCrossRegionId, unionId, days, { visit: pointsVisit })
          : isLocalGuild
            ? await fetchLocalPowerHistory()
            : await fetchPowerHistory(guildId, days)
        if (!dead) setHistory(rows)
      } catch {
        if (!dead) setHistory([])
      }
    })()
    return () => {
      dead = true
    }
  }, [guildId, days, guildLoadedKey, guildRequestKey, isLocalCrossGuild, isLocalGuild, isLocalOutputsGuild, localCrossRegionId, pointsVisit, premiumAccess, unionId])

  useEffect(() => {
    if (!memberAccess || !isLocalOutputsGuild || guildLoadedKey !== supremeLinesKey
      || (isLocalCrossGuild && (!Number.isFinite(localCrossRegionId) || !unionId))) {
      setSupremeLinesState(null)
      return
    }
    let dead = false
    setSupremeLinesState({ key: supremeLinesKey, data: null, error: null, loading: true })
    void fetchGuildSupremeLines(isLocalCrossGuild
      ? { regionId: localCrossRegionId, unionId }
      : {})
      .then((data) => {
        if (dead) return
        setSupremeLinesState({ key: supremeLinesKey, data, error: null, loading: false })
      })
      .catch(() => {
        if (dead) return
        setSupremeLinesState({ key: supremeLinesKey, data: null, error: '至尊线加载失败，请稍后重试。', loading: false })
      })
    return () => {
      dead = true
    }
  }, [guildLoadedKey, isLocalCrossGuild, isLocalOutputsGuild, localCrossRegionId, memberAccess, reloadKey, supremeLinesKey, unionId])

  useEffect(() => {
    if (!comparison || comparison.historyDays === days) return
    let dead = false
    const { regionId: comparisonRegionId, unionId: comparisonUnionId } = comparison
    setComparisonHistoryLoading(true)
    setComparisonHistoryError(null)
    void fetchLocalCrossPowerHistory(comparison.regionId, comparison.unionId, days, { visit: comparison.visit })
      .then((comparisonHistory) => {
        if (dead) return
        setComparison((current) => {
          if (!current
            || current.regionId !== comparisonRegionId
            || current.unionId !== comparisonUnionId) return current
          return { ...current, history: comparisonHistory, historyDays: days }
        })
      })
      .catch((requestError: unknown) => {
        if (dead) return
        setComparisonHistoryError(
          requestError instanceof Error ? requestError.message : '加载对比妖盟战力历史失败',
        )
      })
      .finally(() => {
        if (!dead) setComparisonHistoryLoading(false)
      })
    return () => {
      dead = true
    }
  }, [comparison, days])

  useEffect(() => {
    if (!selected) {
      setMemberHist([])
      return
    }
    let dead = false
    setMemberHistLoading(true)
    ;(async () => {
      try {
        const rows = isLocalGuild
          ? await fetchLocalMemberHistory(selected.id)
          : isLocalCrossGuild
            ? await fetchLocalCrossMemberHistory(localCrossRegionId, unionId, selected.id, memberHistoryDays, { visit: pointsVisit })
            : await fetchMemberHistory(selected.id, memberHistoryDays)
        if (!dead) setMemberHist(rows)
      } catch {
        if (!dead) setMemberHist([])
      } finally {
        if (!dead) setMemberHistLoading(false)
      }
    })()
    return () => {
      dead = true
    }
  }, [selected, memberHistoryDays, isLocalCrossGuild, isLocalGuild, localCrossRegionId, pointsVisit, unionId])

  const chartData = useMemo(() => buildGuildPowerChartData(history), [history])
  const comparisonChartData = useMemo(
    () => buildGuildPowerChartData(
      comparison?.historyDays === days ? comparison.history : [],
    ),
    [comparison?.history, comparison?.historyDays, days],
  )

  async function onExport(g: ExportScope, label: string) {
    if (isLocalGuild) {
      return
    }
    setExporting(g)
    try {
      if (isLocalCrossGuild) {
        const scopeLabel = label.replace(/^\s*导出\s*/, '')
        const day = new Date().toISOString().slice(0, 10)
        await downloadOwnedCrossExport(
          localCrossRegionId,
          unionId,
          g,
          `${guild?.name || unionId}-${scopeLabel}-成员战力-${day}.xlsx`,
        )
        return
      }
      if (g === 'current' || g === 'next') throw new Error('导出范围无效')
      await downloadExport(guildId, g, `${guild?.name || guildId}-${g}.xlsx`)
    } catch (error) {
      alert(error instanceof Error ? error.message : '导出失败，请稍后重试')
    } finally {
      setExporting(null)
    }
  }

  async function saveManualRatings(input: { memberIds: string[]; rating: ManualGuildRating }) {
    if (!isLocalCrossGuild || !unionId || user?.role !== 'admin') return
    setManualRatingSaving(true)
    setError(null)
    try {
      const result = await setCrossGuildManualRatings(localCrossRegionId, unionId, input)
      setManualRatingAssignments(result.assignments)
      setReloadKey((value) => value + 1)
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '保存人工评级失败'
      setError(message)
      throw reason instanceof Error ? reason : new Error(message)
    } finally {
      setManualRatingSaving(false)
    }
  }

  async function loadComparison(region: number, targetUnionId: string) {
    const requestId = comparisonRequestId.current + 1
    comparisonRequestId.current = requestId
    setComparisonLoading(true)
    setComparisonError(null)
    setComparisonHistoryError(null)
    try {
      const visit = newPointsVisit()
      const data = await fetchOwnedCrossGuild(region, targetUnionId, { visit })
      const comparisonHistory = await fetchLocalCrossPowerHistory(region, targetUnionId, days, { visit })
      if (comparisonRequestId.current !== requestId) return
      setComparison({
        visit,
        regionId: region,
        unionId: targetUnionId,
        guild: data.guild,
        members: data.members,
        history: comparisonHistory,
        historyDays: days,
      })
    } catch (requestError) {
      if (comparisonRequestId.current !== requestId) return
      setComparison(null)
      setComparisonError(requestError instanceof Error ? requestError.message : '加载对比妖盟失败')
    } finally {
      if (comparisonRequestId.current === requestId) setComparisonLoading(false)
    }
  }

  if (loading) return <div className="empty">加载中…</div>
  if (error || !guild) {
    return (
      <div className="empty">
        <p className="error">{error || '未找到妖盟'}</p>
        {errorStatus === 401 && <p><Link to="/login">去登录</Link></p>}
        {errorStatus === 429 && <p><Link to="/me">查看个人积分</Link></p>}
        {errorStatus !== 401 && errorStatus !== 429 && <p><Link to="/jiuyou">返回九幽</Link></p>}
      </div>
    )
  }

  const grades = guild.grades || {}
  const ratingHasQuota = guild.rating_has_quota !== false
  const canManageManualRatings = isLocalCrossGuild && user?.role === 'admin'
  const manualRatingEditor = canManageManualRatings
    ? {
      assignments: manualRatingAssignments,
      saving: manualRatingSaving,
      onSave: saveManualRatings,
    }
    : undefined
  const guildView = resolveGuildViewCapabilities({
    isLocalCrossGuild,
    ownGuild,
    canConfigureRatingAccount,
    canExportMembers,
  })
  const currentIsOwnGuild = guildView.isOwnGuild || guild.is_own_alliance
  const canViewGuildTrend = isLocalCrossGuild && premiumAccess && (hasPremiumAccess(user?.role) || user?.personalPointsAvailable === true)
  const guildTrendPath = (user?.role === 'admin' || !currentIsOwnGuild) && regionId && unionId
    ? `/guild/trends?regionId=${encodeURIComponent(regionId)}&unionId=${encodeURIComponent(unionId)}`
    : '/guild/trends'
  const hasBoundOwnGuild = Boolean(user?.region_id && user?.union_id)
  const comparisonActionLabel = comparison
    ? '取消对比'
    : comparisonLoading
      ? '加载对比…'
      : currentIsOwnGuild || !hasBoundOwnGuild
        ? '与其他妖盟对比'
        : '与我的妖盟对比'

  function handleComparisonAction() {
    if (comparison) {
      comparisonRequestId.current += 1
      setComparison(null)
      setComparisonError(null)
      setComparisonHistoryLoading(false)
      setComparisonHistoryError(null)
      return
    }
    if (!currentIsOwnGuild && hasBoundOwnGuild && user) {
      void loadComparison(user.region_id, user.union_id)
      return
    }
    setComparisonDialogOpen(true)
  }

  function handleComparisonSelect(selectedGuild: GuildCompareCandidate) {
    setComparisonDialogOpen(false)
    void loadComparison(selectedGuild.regionId, selectedGuild.unionId)
  }

  return (
    <div className="guild-page">
      <div className="guild-overview-nav">
        <Link className="guild-back-link" to="/">
          <ArrowLeft size={15} aria-hidden="true" />返回问鼎台
        </Link>
        <span className="guild-overview__updated">
          <Clock3 size={14} aria-hidden="true" />
          更新于 {formatDate(guild.last_update_at, true)}
        </span>
      </div>

      <section className="guild-overview" aria-labelledby="guild-name">
        <div className="guild-overview__head">
          <div className="guild-overview__identity">
            <div className="guild-overview__title">
              <h1 id="guild-name" className="page-title">{guild.name}</h1>
              {guild.flagship && <span className="badge badge-flag">旗舰</span>}
              {(currentIsOwnGuild || isLocalCrossGuild) && (
                <span className="guild-overview__scope">{currentIsOwnGuild ? '我的妖盟' : '跨区妖盟'}</span>
              )}
            </div>
            <div className="guild-overview__meta">
              {guild.region_name && <span><MapPin size={14} aria-hidden="true" />{guild.region_name}</span>}
              {guild.parent_alliance && (
                <span>
                  <i className="parent-dot" aria-hidden="true" style={{ background: guild.parent_color || 'var(--fg-tertiary)' }} />
                  {guild.parent_alliance}
                </span>
              )}
            </div>
          </div>
          <div className="guild-overview__actions">
            {guildView.showRatingAccountAction && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setRatingDialogOpen(true)}
              >
                <Settings2 size={16} aria-hidden="true" />
                {ratingConfigured ? '更换评级账号' : '配置评级账号'}
              </button>
            )}
            {hasPremiumAccess(user?.role) && canViewGuildTrend && guild.has_rating === true && (
              <Link to={`/alliance-planner?regionId=${encodeURIComponent(String(overviewRegionId))}&unionId=${encodeURIComponent(unionId || '')}`} className="btn btn-ghost btn-sm">
                <Waypoints size={16} aria-hidden="true" />
                合盟规划
              </Link>
            )}
            {isLocalCrossGuild && canOpenOverview && (
              <Link
                to={`/guild/cross/${encodeURIComponent(String(overviewRegionId))}/${encodeURIComponent(unionId || '')}/overview`}
                className="btn btn-ghost btn-sm guild-overview-action"
              >
                <LayoutDashboard size={16} aria-hidden="true" />
                妖盟概览
              </Link>
            )}
            {canViewGuildTrend && (
              <Link to={guildTrendPath} className="btn btn-sm guild-trend-action">
                <TrendingUp size={16} aria-hidden="true" />
                妖盟趋势
              </Link>
            )}
          </div>
        </div>

        <dl className="guild-overview__stats">
          <div className="guild-stat">
            <dt>总战力</dt>
            <dd><PowerText value={guild.total_power} /></dd>
          </div>
          <div className="guild-stat">
            <dt>在盟人数</dt>
            <dd>{premiumAccess ? formatNumber(members.length) : <span className="premium-redacted">会员可见</span>}</dd>
          </div>
          <div className="guild-stat">
            <dt>近 30 日加入</dt>
            <dd>{premiumAccess ? formatNumber(changes?.joined ?? 0) : <span className="premium-redacted">会员可见</span>}</dd>
          </div>
          <div className="guild-stat">
            <dt>近 30 日退出</dt>
            <dd>{premiumAccess ? formatNumber(changes?.left ?? 0) : <span className="premium-redacted">会员可见</span>}</dd>
          </div>
        </dl>
        {guild.has_rating && (
          <div className="guild-overview__rating">
            <div className="guild-overview__rating-title">
              成员评级{ratingHasQuota && <small>当前 / 名额</small>}
            </div>
            <div className={`guild-grade-list ${premiumAccess ? '' : 'premium-redacted'}`}>
              {!premiumAccess ? (
                <span>会员可见</span>
              ) : <>
                <span className="guild-grade-list__item">
                  <span className="badge badge-s">至尊</span>
                  <b>{grades.S?.current ?? guild.grade_s_num}</b>
                  {ratingHasQuota && <span className="guild-grade-list__quota">/ {grades.S?.max ?? guild.grade_s_max}</span>}
                </span>
                <span className="guild-grade-list__item">
                  <span className="badge badge-a">巅峰</span>
                  <b>{grades.A?.current ?? guild.grade_a_num}</b>
                  {ratingHasQuota && <span className="guild-grade-list__quota">/ {grades.A?.max ?? guild.grade_a_max}</span>}
                </span>
                <span className="guild-grade-list__item">
                  <span className="badge badge-b">精锐</span>
                  <b>{grades.B?.current ?? guild.grade_b_num}</b>
                  {ratingHasQuota && <span className="guild-grade-list__quota">/ {grades.B?.max ?? guild.grade_b_max}</span>}
                </span>
                <span className="guild-grade-list__item">
                  <span className="badge badge-c">逍遥</span>
                  <b>{grades.C?.current ?? guild.grade_c_num}</b>
                  {ratingHasQuota && <span className="guild-grade-list__quota">/ {grades.C?.max ?? guild.grade_c_max}</span>}
                </span>
              </>}
            </div>
          </div>
        )}
      </section>
      {!premiumAccess && (
        <section className="membership-gate">
          <div>
            <span className="role-badge role-user">普通用户</span>
            <h2>成员详情属于妖盟会员功能</h2>
            <p>绑定妖盟的会员有效期内，已验证成员账号可查看成员、六维、历史与入退盟记录。</p>
          </div>
          <Link to="/me" className="btn">查看账号状态</Link>
        </section>
      )}
      {premiumAccess && <>
      {memberAccess && isLocalOutputsGuild && (
        <GuildSupremeLines
          data={supremeLinesState?.key === supremeLinesKey ? supremeLinesState.data : null}
          loading={supremeLinesState?.key !== supremeLinesKey || supremeLinesState.loading}
          error={supremeLinesState?.key === supremeLinesKey ? supremeLinesState.error : null}
        />
      )}
      <Suspense fallback={<section className="section guild-section"><div className="card empty" aria-busy="true">加载图表中…</div></section>}>
        <GuildComparisonCharts
          key={guildRouteKey}
          primary={{ name: guild.name, members }}
          comparison={comparison ? { name: comparison.guild.name, members: comparison.members } : null}
          days={days}
          onDaysChange={setDays}
          history={(
            <Suspense fallback={<div className="empty" aria-busy="true">加载历史图表中…</div>}>
              <GuildPowerHistoryChart
                primary={{ name: guild.name, data: chartData }}
                comparison={comparison ? { name: comparison.guild.name, data: comparisonChartData } : null}
              />
            </Suspense>
          )}
          historyLoading={comparisonHistoryLoading}
          historyError={comparisonHistoryError}
          actionLabel={comparisonActionLabel}
          actionDisabled={comparisonLoading}
          status={comparisonLoading ? '正在读取对比妖盟数据…' : null}
          error={comparisonError}
          onAction={isLocalCrossGuild ? handleComparisonAction : undefined}
          exportTools={!isLocalGuild && guildView.showExportTools && (
            <>
              {(isLocalCrossGuild ? exportOptions : [
                { scope: 'self', label: '导出本盟', size: null },
                { scope: 'region32', label: '32 合区', size: 32 },
                { scope: 'region64', label: '64 合区', size: 64 },
              ]).map((option) => (
                <button
                  key={option.scope}
                  type="button"
                  className="btn btn-ghost btn-sm"
                  disabled={!!exporting}
                  onClick={() => onExport(option.scope as ExportScope, option.label)}
                >
                  {exporting === option.scope ? '导出中…' : option.label}
                </button>
              ))}
            </>
          )}
        />
      </Suspense>

      {/* MVP1: 成员表 */}
      <section className="section guild-section">
        <div className="toolbar guild-section__header">
          <h2 style={{ margin: 0 }}>成员</h2>
          <div className="tabs">
            <button
              type="button"
              className={`tab ${tab === 'active' ? 'active' : ''}`}
              onClick={() => setTab('active')}
            >
              在盟 ({members.length})
            </button>
            {isLocalCrossGuild && <button
              type="button"
              className={`tab ${tab === 'joined' ? 'active' : ''}`}
              onClick={() => setTab('joined')}
            >
              新入盟 ({joined.length})
            </button>}
            <button
              type="button"
              className={`tab ${tab === 'departed' ? 'active' : ''}`}
              onClick={() => setTab('departed')}
            >
              退盟 ({departed.length})
            </button>
          </div>
        </div>
        {tab === 'active' && members.length > 0 && (
          <p className="guild-member-detail-hint">点击成员查看 58 项角色属性和个人历史</p>
        )}
        <div className="guild-members-panel">
          {tab === 'active' ? (
          <MemberTable
            members={members}
            onSelect={setSelected}
            showRating={guild.has_rating}
            manualRatingEditor={manualRatingEditor}
          />
        ) : tab === 'joined' ? <JoinedMembersTable members={joined} /> : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>角色</th>
                  <th className="num">等级</th>
                  <th className="num">最后战力</th>
                  <th>退盟时间</th>
                </tr>
              </thead>
              <tbody>
                {departed.map((m) => (
                  <tr key={m.id}>
                    <td>{m.role_name}</td>
                    <td className="num">{formatNumber(m.role_level)}</td>
                    <td className="num">
                      <PowerText value={m.last_power} />
                    </td>
                    <td>{formatDate(m.departed_at, true)}</td>
                  </tr>
                ))}
                {!departed.length && (
                  <tr>
                    <td colSpan={4} className="empty">
                      暂无退盟记录
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          )}
        </div>
      </section>

      {selected && (
        <Suspense fallback={<div className="empty" aria-busy="true">加载成员详情中…</div>}>
          <MemberDetailDrawer
            member={selected}
            history={memberHist}
            loading={memberHistLoading}
            days={memberHistoryDays}
            showRating={guild.has_rating}
            onDaysChange={setMemberHistoryDays}
            onClose={closeMemberDetails}
            compareHref={premiumAccess && isLocalCrossGuild && unionId ? comparePath(localCrossRegionId, unionId, String(selected.id)) : undefined}
          />
        </Suspense>
      )}
      </>}
      {ratingDialogOpen && guildView.showRatingAccountAction && isLocalCrossGuild && (
        <RatingAccountDialog
          regionId={localCrossRegionId}
          unionId={unionId || ''}
          regionName={guild.region_name}
          onClose={() => setRatingDialogOpen(false)}
          onConfigured={() => {
            setRatingConfigured(true)
            setReloadKey((value) => value + 1)
          }}
        />
      )}
      {comparisonDialogOpen && isLocalCrossGuild && (
        <GuildCompareDialog
          currentRegionId={localCrossRegionId}
          currentUnionId={unionId || ''}
          onSelect={handleComparisonSelect}
          onClose={() => setComparisonDialogOpen(false)}
        />
      )}
    </div>
  )
}
