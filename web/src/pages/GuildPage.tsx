import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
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
  fetchSupremePrediction,
} from '../api/endpoints'
import type {
  DepartedMember,
  GuildDetail,
  Member,
  MemberChanges,
  MemberHistoryRow,
  PowerHistoryRow,
  SupremePrediction,
} from '../api/types'
import { MemberTable } from '../components/MemberTable'
import { PowerText } from '../components/PowerText'
import {
  fetchLocalDepartedMembers,
  fetchLocalGuild,
  fetchLocalGuildMembers,
  fetchLocalCrossGuild,
  fetchLocalCrossMemberHistory,
  fetchLocalCrossPowerHistory,
  fetchLocalMemberChanges,
  fetchLocalMemberHistory,
  fetchLocalPowerHistory,
  fetchLocalSupremePrediction,
  isLocalGuildRouteId,
} from '../localData/client'
import { formatAttrPercent, formatDate, formatNumber, formatPower } from '../utils/format'

type Tab = 'active' | 'departed'

export function GuildPage() {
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
  const [supreme, setSupreme] = useState<SupremePrediction | null>(null)
  const [tab, setTab] = useState<Tab>('active')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [exporting, setExporting] = useState<string | null>(null)

  const [selected, setSelected] = useState<Member | null>(null)
  const [memberHist, setMemberHist] = useState<MemberHistoryRow[]>([])
  const [memberHistLoading, setMemberHistLoading] = useState(false)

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
      try {
        if (isLocalCrossGuild) {
          const data = await fetchLocalCrossGuild(localCrossRegionId, unionId)
          if (dead) return
          setGuild(data.guild)
          setMembers(data.members)
          setDeparted(data.departed)
          setChanges(data.changes)
          setSupreme(data.supreme)
          return
        }
        if (isLocalGuild) {
          const [g, m, d, c, s] = await Promise.all([
            fetchLocalGuild(),
            fetchLocalGuildMembers(),
            fetchLocalDepartedMembers(),
            fetchLocalMemberChanges(),
            fetchLocalSupremePrediction(),
          ])
          if (dead) return
          setGuild(g)
          setMembers(m)
          setDeparted(d)
          setChanges(c)
          setSupreme(s)
          return
        }
        const [g, m, d, c, s] = await Promise.all([
          fetchGuild(guildId),
          fetchGuildMembers(guildId),
          fetchDepartedMembers(guildId),
          fetchMemberChanges(guildId),
          fetchSupremePrediction(guildId),
        ])
        if (dead) return
        setGuild(g)
        setMembers(m)
        setDeparted(d)
        setChanges(c)
        setSupreme(s)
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
  }, [guildId, isLocalCrossGuild, isLocalGuild, isLocalOutputsGuild, localCrossRegionId, unionId])

  useEffect(() => {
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
  }, [guildId, days, isLocalCrossGuild, isLocalGuild, isLocalOutputsGuild, localCrossRegionId, unionId])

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
            ? await fetchLocalCrossMemberHistory(localCrossRegionId, unionId, selected.id, 30)
            : await fetchMemberHistory(selected.id, 30)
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
  }, [selected, isLocalCrossGuild, isLocalGuild, localCrossRegionId, unionId])

  const chartData = useMemo(
    () =>
      [...history]
        .sort((a, b) => a.recorded_at.localeCompare(b.recorded_at))
        .map((r) => ({
          t: formatDate(r.recorded_at),
          p: Number(r.total_power),
          raw: r.total_power,
          members: r.member_count,
        })),
    [history],
  )

  const memberChart = useMemo(
    () =>
      [...memberHist]
        .sort((a, b) => a.recorded_at.localeCompare(b.recorded_at))
        .map((r) => ({
          t: formatDate(r.recorded_at),
          p: Number(r.power),
          raw: r.power,
          level: r.role_level,
        })),
    [memberHist],
  )

  async function onExport(g: 'self' | 'region32' | 'region64') {
    if (isLocalOutputsGuild) {
      alert('当前页面暂不支持导出。')
      return
    }
    setExporting(g)
    try {
      await downloadExport(guildId, g, `${guild?.name || guildId}-${g}.xlsx`)
    } catch {
      alert('导出失败（需登录且有权限）')
    } finally {
      setExporting(null)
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

  return (
    <div>
      <p className="muted" style={{ marginTop: 0 }}>
        <Link to="/">← 返回</Link>
      </p>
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
        {guild.is_own_alliance ? ' · 本盟' : ''}
        {' · 更新 '}
        {formatDate(guild.last_update_at, true)}
      </p>

      <div className="grid-stats">
        <div className="card">
          <div className="card-body">
            <div className="card-title">总战力</div>
            <div className="card-value">
              <PowerText value={guild.total_power} />
            </div>
          </div>
        </div>
        <div className="card">
          <div className="card-body">
            <div className="card-title">在盟人数</div>
            <div className="card-value">{members.length}</div>
          </div>
        </div>
        <div className="card">
          <div className="card-body">
            <div className="card-title">30 日进出</div>
            <div className="card-value" style={{ fontSize: '1.1rem' }}>
              +{changes?.joined ?? 0} / -{changes?.left ?? 0}
            </div>
          </div>
        </div>
        <div className="card">
          <div className="card-body">
            <div className="card-title">评级 至尊/巅峰/精锐/逍遥</div>
            <div className="card-value" style={{ fontSize: '0.95rem' }}>
              至尊 {grades.S?.current ?? guild.grade_s_num}/{grades.S?.max ?? guild.grade_s_max}
              {' · '}
              巅峰 {grades.A?.current ?? guild.grade_a_num}/{grades.A?.max ?? guild.grade_a_max}
              {' · '}
              精锐 {grades.B?.current ?? guild.grade_b_num}/{grades.B?.max ?? guild.grade_b_max}
              {' · '}
              逍遥 {grades.C?.current ?? guild.grade_c_num}/{grades.C?.max ?? guild.grade_c_max}
            </div>
          </div>
        </div>
      </div>

      {guild.leaders?.length > 0 && (
        <section className="section">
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

      {/* MVP2: 至尊预测 */}
      {supreme && (
        <section className="section">
          <div className="card" style={{ borderLeft: '4px solid var(--gold)' }}>
            <div className="card-body">
              <div className="card-title" style={{ color: 'var(--gold)' }}>
                下月至尊线预测
              </div>
              {supreme.insufficient ? (
                <p className="muted" style={{ margin: 0 }}>
                  样本不足，暂无法预测
                </p>
              ) : (
                <div className="grid-stats" style={{ marginBottom: 0 }}>
                  <div>
                    <div className="muted" style={{ fontSize: '0.8rem' }}>
                      预测线
                    </div>
                    <div style={{ fontWeight: 700, fontSize: '1.2rem' }}>
                      <PowerText value={supreme.prediction} />
                    </div>
                  </div>
                  <div>
                    <div className="muted" style={{ fontSize: '0.8rem' }}>
                      S1 战力
                    </div>
                    <PowerText value={supreme.rank_s1_power} />
                  </div>
                  <div>
                    <div className="muted" style={{ fontSize: '0.8rem' }}>
                      线末战力
                    </div>
                    <PowerText value={supreme.rank_end_power} />
                  </div>
                  <div>
                    <div className="muted" style={{ fontSize: '0.8rem' }}>
                      样本 S/A / 总
                    </div>
                    {supreme.s_count}/{supreme.a_count} · {supreme.total}
                  </div>
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* MVP2: 历史曲线 */}
      <section className="section">
        <div className="toolbar">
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
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!!exporting || isLocalOutputsGuild}
            onClick={() => onExport('self')}
          >
            {exporting === 'self' ? '导出中…' : isLocalOutputsGuild ? '暂不支持' : '导出本盟'}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!!exporting || isLocalOutputsGuild}
            onClick={() => onExport('region32')}
          >
            32 合区
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!!exporting || isLocalOutputsGuild}
            onClick={() => onExport('region64')}
          >
            64 合区
          </button>
        </div>
        <div className="card">
          <div className="chart-box">
            {chartData.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData}>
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
                    tickFormatter={(v) => formatPower(String(Math.round(Number(v))))}
                    width={72}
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
                    dataKey="p"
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

      {/* MVP1: 成员表 */}
      <section className="section">
        <div className="toolbar">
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
              离盟 ({departed.length})
            </button>
          </div>
        </div>
        {tab === 'active' ? (
          <MemberTable members={members} onSelect={setSelected} />
        ) : (
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>角色</th>
                  <th className="num">等级</th>
                  <th className="num">最后战力</th>
                  <th>离盟时间</th>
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
                      无离盟记录
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
        <p className="hint">点击在盟成员可查看近 30 日个人战力曲线。</p>
      </section>

      {selected && (
        <>
          <div className="drawer-backdrop" onClick={() => setSelected(null)} />
          <aside className="drawer">
            <div className="toolbar">
              <h3 style={{ margin: 0 }}>{selected.role_name}</h3>
              <div className="spacer" />
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSelected(null)}>
                关闭
              </button>
            </div>
            <dl className="kv">
              <dt>站内 ID</dt>
              <dd>{selected.id}</dd>
              <dt>等级</dt>
              <dd>{formatNumber(selected.role_level)}</dd>
              <dt>战力</dt>
              <dd>
                <PowerText value={selected.latest_power} />
              </dd>
              <dt>增伤 / 减伤</dt>
              <dd>
                {formatAttrPercent(selected.damage_buff)} /{' '}
                {formatAttrPercent(selected.damage_reduction)}
              </dd>
              <dt>强灵 / 弱灵</dt>
              <dd>
                {formatAttrPercent(selected.strong_spirit)} /{' '}
                {formatAttrPercent(selected.weak_spirit)}
              </dd>
              <dt>强疗 / 弱疗</dt>
              <dd>
                {formatAttrPercent(selected.strong_heal)} / {formatAttrPercent(selected.weak_heal)}
              </dd>
            </dl>
            <div className="card-title">近 30 日战力</div>
            <div className="chart-box" style={{ height: 220 }}>
              {memberHistLoading ? (
                <div className="empty">加载中…</div>
              ) : memberChart.length ? (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={memberChart}>
                    <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" />
                    <XAxis dataKey="t" stroke="var(--fg-tertiary)" fontSize={10} minTickGap={20} />
                    <YAxis hide />
                    <Tooltip
                      contentStyle={{
                        background: 'var(--bg-s2)',
                        border: '1px solid var(--border)',
                        borderRadius: 8,
                      }}
                      formatter={(value, _n, item) => {
                        const raw = (item?.payload as { raw?: string })?.raw
                        return [formatPower(raw ?? String(value)), '战力']
                      }}
                    />
                    <Area type="monotone" dataKey="p" stroke="#f0b429" fill="rgba(240,180,41,0.2)" />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <div className="empty">暂无历史</div>
              )}
            </div>
          </aside>
        </>
      )}
    </div>
  )
}
