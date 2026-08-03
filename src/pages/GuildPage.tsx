import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from '../router'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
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
  Member,
  MemberChanges,
  MemberHistoryRow,
  PowerHistoryRow,
} from '../api/types'
import type { ExportScope } from '../localData/exportScope'
import type { LocalExportOption } from '../localData/types'
import { MemberDetailDrawer } from '../components/MemberDetailDrawer'
import { buildPowerAxisDomain } from '../components/memberDetailData'
import { MemberTable } from '../components/MemberTable'
import { PowerText } from '../components/PowerText'
import { RatingAccountDialog } from '../components/RatingAccountDialog'
import { GuildComparisonCharts } from '../components/GuildComparisonCharts'
import { GuildCompareDialog } from '../components/GuildCompareDialog'
import type { GuildCompareCandidate } from '../components/guildComparisonData'
import { useAuth } from '../auth/AuthContext'
import {
  fetchLocalDepartedMembers,
  fetchLocalGuild,
  fetchLocalGuildMembers,
  fetchOwnedCrossGuild,
  fetchLocalCrossMemberHistory,
  fetchLocalCrossPowerHistory,
  downloadOwnedCrossExport,
  fetchLocalMemberChanges,
  fetchLocalMemberHistory,
  fetchLocalPowerHistory,
  isLocalGuildRouteId,
} from '../localData/client'
import { formatDate, formatNumber, formatPower } from '../utils/format'
import { buildGuildPowerChartData, formatGuildPowerAxis } from './guildPowerChart'
import { resolveGuildViewCapabilities } from './guildViewCapabilities'

type Tab = 'active' | 'departed'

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
  const [changes, setChanges] = useState<MemberChanges | null>(null)
  const [history, setHistory] = useState<PowerHistoryRow[]>([])
  const [days, setDays] = useState(30)
  const [tab, setTab] = useState<Tab>('active')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [exporting, setExporting] = useState<string | null>(null)
  const [premiumAccess, setPremiumAccess] = useState(user?.role === 'member' || user?.role === 'admin')
  const [ownGuild, setOwnGuild] = useState(false)
  const [canConfigureRatingAccount, setCanConfigureRatingAccount] = useState(false)
  const [canExportMembers, setCanExportMembers] = useState(false)
  const [exportOptions, setExportOptions] = useState<LocalExportOption[]>([])
  const [ratingConfigured, setRatingConfigured] = useState(false)
  const [ratingAccountReady, setRatingAccountReady] = useState(false)
  const [ratingDialogOpen, setRatingDialogOpen] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [comparison, setComparison] = useState<{ guild: GuildDetail; members: Member[] } | null>(null)
  const [comparisonLoading, setComparisonLoading] = useState(false)
  const [comparisonError, setComparisonError] = useState<string | null>(null)
  const [comparisonDialogOpen, setComparisonDialogOpen] = useState(false)
  const comparisonRequestId = useRef(0)

  const [selected, setSelected] = useState<Member | null>(null)
  const [memberHist, setMemberHist] = useState<MemberHistoryRow[]>([])
  const [memberHistLoading, setMemberHistLoading] = useState(false)
  const [memberHistoryDays, setMemberHistoryDays] = useState(30)
  const closeMemberDetails = useCallback(() => setSelected(null), [])

  useEffect(() => {
    comparisonRequestId.current += 1
    setComparison(null)
    setComparisonError(null)
    setComparisonDialogOpen(false)
  }, [localCrossRegionId, unionId])

  useEffect(() => {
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
      if (!isLocalCrossGuild) {
        setOwnGuild(false)
        setCanConfigureRatingAccount(false)
        setCanExportMembers(false)
        setExportOptions([])
        setRatingConfigured(false)
        setRatingAccountReady(false)
      }
      try {
        if (isLocalCrossGuild) {
          const data = await fetchOwnedCrossGuild(localCrossRegionId, unionId)
          if (dead) return
          setGuild(data.guild)
          setMembers(data.members)
          setDeparted(data.departed)
          setChanges(data.changes)
          setPremiumAccess(data.access?.premium !== false)
          setOwnGuild(data.access?.ownGuild === true)
          setCanConfigureRatingAccount(data.access?.canConfigureRatingAccount === true)
          setCanExportMembers(data.access?.canExportMembers === true)
          setExportOptions(data.access?.exportOptions || [])
          setRatingConfigured(data.meta.ratingConfigured === true)
          setRatingAccountReady(data.meta.ratingAccountReady === true)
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
      } catch (e: unknown) {
        if (!dead) {
          const status = (e as { response?: { status?: number } })?.response?.status
          setError(status === 401 ? '需要登录后查看（或无权限）' : '加载妖盟失败')
        }
      } finally {
        if (!dead) setLoading(false)
      }
    })()
    return () => {
      dead = true
    }
  }, [guildId, isLocalCrossGuild, isLocalGuild, isLocalOutputsGuild, localCrossRegionId, reloadKey, unionId, user?.role])

  useEffect(() => {
    if (!premiumAccess) {
      setHistory([])
      return
    }
    if (isLocalCrossGuild && (!Number.isFinite(localCrossRegionId) || !unionId)) return
    if (!isLocalOutputsGuild && !Number.isFinite(guildId)) return
    let dead = false
    ;(async () => {
      try {
        const rows = isLocalCrossGuild
          ? await fetchLocalCrossPowerHistory(localCrossRegionId, unionId, days)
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
  }, [guildId, days, isLocalCrossGuild, isLocalGuild, isLocalOutputsGuild, localCrossRegionId, premiumAccess, unionId])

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
            ? await fetchLocalCrossMemberHistory(localCrossRegionId, unionId, selected.id, memberHistoryDays)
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
  }, [selected, memberHistoryDays, isLocalCrossGuild, isLocalGuild, localCrossRegionId, unionId])

  const chartData = useMemo(() => buildGuildPowerChartData(history), [history])
  const powerAxisDomain = useMemo(() => buildPowerAxisDomain(chartData), [chartData])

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

  async function loadComparison(region: number, targetUnionId: string) {
    const requestId = comparisonRequestId.current + 1
    comparisonRequestId.current = requestId
    setComparisonLoading(true)
    setComparisonError(null)
    try {
      const data = await fetchOwnedCrossGuild(region, targetUnionId)
      if (comparisonRequestId.current !== requestId) return
      setComparison({ guild: data.guild, members: data.members })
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
        <p>
          <Link to="/login">去登录</Link>
        </p>
      </div>
    )
  }

  const grades = guild.grades || {}
  const guildView = resolveGuildViewCapabilities({
    isLocalCrossGuild,
    ownGuild,
    canConfigureRatingAccount,
    canExportMembers,
  })
  const currentIsOwnGuild = guildView.isOwnGuild || guild.is_own_alliance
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
      setComparison(null)
      setComparisonError(null)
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
        {ratingConfigured && (
          <div className="guild-overview__rating">
            <div className="card-title">成员评级 · 当前 / 名额</div>
            <div className={`guild-grade-list ${premiumAccess ? '' : 'premium-redacted'}`}>
              {!premiumAccess ? (
                <span>会员可见</span>
              ) : !ratingAccountReady ? (
                <span className="guild-rating-status">评级账号等待采集或最近采集异常</span>
              ) : <>
                <span>至尊 <b>{grades.S?.current ?? guild.grade_s_num}/{grades.S?.max ?? guild.grade_s_max}</b></span>
                <span>巅峰 <b>{grades.A?.current ?? guild.grade_a_num}/{grades.A?.max ?? guild.grade_a_max}</b></span>
                <span>精锐 <b>{grades.B?.current ?? guild.grade_b_num}/{grades.B?.max ?? guild.grade_b_max}</b></span>
                <span>逍遥 <b>{grades.C?.current ?? guild.grade_c_num}/{grades.C?.max ?? guild.grade_c_max}</b></span>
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
            <p>绑定妖盟的会员有效期内，已验证成员账号可查看成员、六维、历史与退盟记录。</p>
          </div>
          <Link to="/me" className="btn">查看账号状态</Link>
        </section>
      )}
      {premiumAccess && <>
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
        <div className="card">
          <div className="chart-box">
            {chartData.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart
                  data={chartData}
                  margin={{ top: 12, right: 12, bottom: 0, left: 0 }}
                  accessibilityLayer={false}
                >
                  <defs>
                    <linearGradient id="pwr" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#6c8cff" stopOpacity={0.45} />
                      <stop offset="100%" stopColor="#6c8cff" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
                  <XAxis dataKey="t" stroke="var(--fg-tertiary)" fontSize={11} minTickGap={24} />
                  <YAxis
                    stroke="var(--fg-tertiary)"
                    fontSize={11}
                    axisLine={false}
                    tickLine={false}
                    domain={powerAxisDomain}
                    tickCount={5}
                    allowDataOverflow
                    tickFormatter={(value) => formatGuildPowerAxis(Number(value))}
                    width={82}
                  />
                  <Tooltip
                    contentStyle={{
                      background: 'var(--bg-s2)',
                      border: '1px solid var(--border)',
                      borderRadius: 8,
                    }}
                    formatter={(value, _n, item) => {
                      const raw = (item?.payload as { raw?: string })?.raw
                      return [formatPower(raw ?? String(value)), '总战力']
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="power"
                    stroke="#6c8cff"
                    fill="url(#pwr)"
                    strokeWidth={2}
                  />
                </AreaChart>
              </ResponsiveContainer>
            ) : (
              <div className="empty">暂无历史</div>
            )}
          </div>
        </div>
      </section>

      {isLocalCrossGuild && (
        <GuildComparisonCharts
          primary={{ name: guild.name, members }}
          comparison={comparison ? { name: comparison.guild.name, members: comparison.members } : null}
          actionLabel={comparisonActionLabel}
          actionDisabled={comparisonLoading}
          status={comparisonLoading ? '正在读取对比妖盟成员数据…' : null}
          error={comparisonError}
          onAction={handleComparisonAction}
        />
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
          <MemberTable members={members} onSelect={setSelected} showRating={ratingConfigured} />
        ) : (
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
        {tab === 'active' && <p className="hint">点击在盟成员可查看个人六维属性、战力与等级变化。</p>}
      </section>

      {selected && (
        <MemberDetailDrawer
          member={selected}
          history={memberHist}
          loading={memberHistLoading}
          days={memberHistoryDays}
          showRating={ratingConfigured}
          onDaysChange={setMemberHistoryDays}
          onClose={closeMemberDetails}
        />
      )}
      </>}
      {ratingDialogOpen && guildView.showRatingAccountAction && isLocalCrossGuild && (
        <RatingAccountDialog
          regionId={localCrossRegionId}
          unionId={unionId || ''}
          regionName={guild.region_name}
          onClose={() => setRatingDialogOpen(false)}
          onConfigured={(ready) => {
            setRatingConfigured(true)
            setRatingAccountReady(ready)
            if (ready) setReloadKey((value) => value + 1)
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
