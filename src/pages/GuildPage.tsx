import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { GitCompareArrows, LayoutDashboard, TrendingUp } from 'lucide-react'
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
      <p className="muted guild-back-link">
        <Link to="/">← 返回问鼎台</Link>
      </p>

      <section className="guild-overview">
        <div className="guild-overview__head">
          <div className="guild-overview__identity">
            <h1 className="page-title">
              {guild.parent_alliance && (
                <span
                  className="parent-dot"
                  style={{ background: guild.parent_color || 'var(--fg-tertiary)' }}
                />
              )}
              {guild.name}
              {guild.flagship && (
                <span className="badge badge-flag" style={{ marginLeft: 8, verticalAlign: 'middle' }}>
                  旗舰
                </span>
              )}
            </h1>
            <p className="page-sub">
              {guild.region_name}
              {guild.parent_alliance ? ` · ${guild.parent_alliance}` : ''}
              {guildView.isOwnGuild || guild.is_own_alliance ? ' · 我的妖盟' : ''}
              {isLocalCrossGuild && !guildView.isOwnGuild ? ' · 跨区妖盟' : ''}
            </p>
          </div>
          <div className="guild-overview__actions">
            <div className="guild-overview__updated">
              <span>数据更新</span>
              <strong>{formatDate(guild.last_update_at, true)}</strong>
            </div>
            {guildView.showRatingAccountAction && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setRatingDialogOpen(true)}
              >
                {ratingConfigured ? '更换评级账号' : '配置评级账号'}
              </button>
            )}
            {user?.role === 'admin' && canViewGuildTrend && guild.has_rating === true && (
              <Link to={`/alliance-planner?regionId=${encodeURIComponent(String(overviewRegionId))}&unionId=${encodeURIComponent(unionId || '')}`} className="btn btn-ghost btn-sm">
                合盟规划
              </Link>
            )}
            {canViewGuildTrend && (
              <Link to={guildTrendPath} className="btn btn-ghost btn-sm guild-trend-action">
                <TrendingUp size={16} aria-hidden="true" />
                妖盟趋势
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
          </div>
        </div>

        <div className="guild-overview__stats">
          <div className="guild-stat">
            <div className="card-title">总战力</div>
            <div className="card-value">
              <PowerText value={guild.total_power} />
            </div>
          </div>
          <div className="guild-stat">
            <div className="card-title">在盟人数</div>
            <div className="card-value">{premiumAccess ? members.length : '会员可见'}</div>
          </div>
          <div className="guild-stat">
            <div className="card-title">30 日进出</div>
            <div className="card-value guild-stat__changes">
              {premiumAccess ? `+${changes?.joined ?? 0} / -${changes?.left ?? 0}` : '会员可见'}
            </div>
          </div>
        </div>
        {guild.has_rating && (
          <div className="guild-overview__rating">
            <div className="card-title">{ratingHasQuota ? '成员评级 · 当前 / 名额' : '成员评级'}</div>
            <div className={`guild-grade-list ${premiumAccess ? '' : 'premium-redacted'}`}>
              {!premiumAccess ? (
                <span>会员可见</span>
              ) : <>
                <span className="guild-grade-list__item"><span className="badge badge-s">至尊</span><b>{grades.S?.current ?? guild.grade_s_num}{ratingHasQuota ? `/${grades.S?.max ?? guild.grade_s_max}` : ''}</b></span>
                <span className="guild-grade-list__item"><span className="badge badge-a">巅峰</span><b>{grades.A?.current ?? guild.grade_a_num}{ratingHasQuota ? `/${grades.A?.max ?? guild.grade_a_max}` : ''}</b></span>
                <span className="guild-grade-list__item"><span className="badge badge-b">精锐</span><b>{grades.B?.current ?? guild.grade_b_num}{ratingHasQuota ? `/${grades.B?.max ?? guild.grade_b_max}` : ''}</b></span>
                <span className="guild-grade-list__item"><span className="badge badge-c">逍遥</span><b>{grades.C?.current ?? guild.grade_c_num}{ratingHasQuota ? `/${grades.C?.max ?? guild.grade_c_max}` : ''}</b></span>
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
      {guild.leaders?.length > 0 && (
        <section className="section guild-section">
          <h2>车头</h2>
          <div className="grid-stats">
            {guild.leaders.map((l) => (
              <div className="card" key={l.player_rank}>
                <div className="card-body">
                  <div className="card-title">#{l.player_rank}</div>
                  <div style={{ fontWeight: 600 }}>{l.player_name}</div>
                  <div className="muted">
                    <PowerText value={l.power} />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* MVP2: 历史曲线 */}
      <section className="section guild-section">
        <div className="toolbar guild-section__header">
          <h2 style={{ margin: 0 }}>战力历史</h2>
          <div className="tabs">
            {[7, 15, 30, 60, 90].map((d) => (
              <button
                key={d}
                type="button"
                className={`tab ${days === d ? 'active' : ''}`}
                onClick={() => setDays(d)}
              >
                {d} 天
              </button>
            ))}
          </div>
          <div className="spacer" />
          {isLocalCrossGuild && (
            <button
              type="button"
              className="btn btn-ghost btn-sm guild-compare-action"
              disabled={comparisonLoading}
              onClick={handleComparisonAction}
            >
              <GitCompareArrows size={16} aria-hidden="true" />
              {comparisonActionLabel}
            </button>
          )}
          {!isLocalGuild && guildView.showExportTools && (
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
        </div>
        {isLocalCrossGuild && comparisonLoading ? (
          <p className="guild-compare-status" aria-live="polite">正在读取对比妖盟数据…</p>
        ) : null}
        {isLocalCrossGuild && comparisonHistoryLoading ? (
          <p className="guild-compare-status" aria-live="polite">正在刷新对比妖盟战力历史…</p>
        ) : null}
        {isLocalCrossGuild && comparisonError ? (
          <p className="guild-compare-status error" role="alert">{comparisonError}</p>
        ) : null}
        {isLocalCrossGuild && comparisonHistoryError ? (
          <p className="guild-compare-status error" role="alert">{comparisonHistoryError}</p>
        ) : null}
        <div className="card">
          <div className="chart-box">
            {chartData.length || comparisonChartData.length ? (
              <Suspense fallback={<div className="empty" aria-busy="true">加载历史图表中…</div>}>
                <GuildPowerHistoryChart
                  primary={{ name: guild.name, data: chartData }}
                  comparison={comparison ? { name: comparison.guild.name, data: comparisonChartData } : null}
                />
              </Suspense>
            ) : (
              <div className="empty">暂无历史</div>
            )}
          </div>
        </div>
      </section>

      {isLocalCrossGuild && (
        <Suspense fallback={<section className="section guild-section"><div className="card empty" aria-busy="true">加载对比图表中…</div></section>}>
          <GuildComparisonCharts
            primary={{ name: guild.name, members }}
            comparison={comparison ? { name: comparison.guild.name, members: comparison.members } : null}
            actionLabel={comparisonActionLabel}
            actionDisabled={comparisonLoading}
            status={comparisonLoading ? '正在读取对比妖盟数据…' : null}
            error={comparisonError}
            onAction={handleComparisonAction}
          />
        </Suspense>
      )}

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
        {tab === 'active' && <p className="hint">点击在盟成员可查看个人属性、战力与等级变化。</p>}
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
