import { useEffect, useState, type FormEvent } from 'react'
import {
  fetchAdminGuildOverviews,
  fetchManagedGuildOptions,
  GuildOverviewApiError,
  setAdminGuildOverviewEnabled,
  type AdminGuildOverviewRow,
  type ManagedGuildOption,
} from '../localData/guildOverview'
import '../components/GuildActivityOverview.css'

function formatUpdatedAt(value: string | null): string {
  if (!value) return '尚未更新'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' }).format(date)
}

function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'name' in error
    && (error as { name?: unknown }).name === 'AbortError'
}

function apiError(error: unknown, fallback: string): string {
  if (error instanceof GuildOverviewApiError) {
    if (error.status === 401 || error.status === 403) return '当前账号无权管理妖盟概览。'
    return error.message
  }
  return fallback
}

function guildKey(regionId: number, unionId: string): string {
  return `${regionId}:${unionId}`
}

export function AdminGuildOverviewsPanel() {
  const [guilds, setGuilds] = useState<AdminGuildOverviewRow[]>([])
  const [managedGuilds, setManagedGuilds] = useState<ManagedGuildOption[]>([])
  const [regionId, setRegionId] = useState('')
  const [unionId, setUnionId] = useState('')
  const [loading, setLoading] = useState(true)
  const [busyKey, setBusyKey] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    setLoading(true)
    void Promise.all([
      fetchAdminGuildOverviews(controller.signal),
      fetchManagedGuildOptions(controller.signal),
    ]).then(([overviewState, availableGuilds]) => {
      if (!active) return
      setGuilds(overviewState.guilds)
      setManagedGuilds(availableGuilds)
      setError(null)
    }).catch((reason: unknown) => {
      if (!active || isAbortError(reason)) return
      setError(apiError(reason, '加载妖盟概览配置失败'))
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => {
      active = false
      controller.abort()
    }
  }, [])

  function selectGuild(key: string) {
    const selected = managedGuilds.find((guild) => guildKey(guild.regionId, guild.unionId) === key)
    if (!selected) return
    setRegionId(String(selected.regionId))
    setUnionId(selected.unionId)
  }

  async function enableGuild(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const parsedRegionId = Number(regionId)
    const normalizedUnionId = unionId.trim()
    if (!Number.isSafeInteger(parsedRegionId) || parsedRegionId <= 0 || !/^\d{6,20}$/.test(normalizedUnionId)) {
      setError('请输入有效的跨服编号和数字妖盟 ID。')
      setMessage(null)
      return
    }
    await updateGuild(parsedRegionId, normalizedUnionId, true)
  }

  async function updateGuild(targetRegionId: number, targetUnionId: string, enabled: boolean) {
    const key = guildKey(targetRegionId, targetUnionId)
    setBusyKey(key)
    setError(null)
    setMessage(null)
    try {
      await setAdminGuildOverviewEnabled(targetRegionId, targetUnionId, enabled)
      const refreshed = await fetchAdminGuildOverviews()
      setGuilds(refreshed.guilds)
      setMessage(enabled ? '妖盟概览已开通。' : '妖盟概览已关闭。')
      if (enabled) {
        setRegionId(String(targetRegionId))
        setUnionId(targetUnionId)
      }
    } catch (reason) {
      setError(apiError(reason, '更新妖盟概览开关失败'))
    } finally {
      setBusyKey('')
    }
  }

  function toggleGuild(row: AdminGuildOverviewRow) {
    if (busyKey) return
    if (row.enabled && !window.confirm(`关闭“${row.guildName}”的妖盟概览？该盟会员将无法进入，历史快照与账号配置会保留。`)) return
    void updateGuild(row.regionId, row.unionId, !row.enabled)
  }

  const currentKey = regionId && unionId ? `${regionId}:${unionId}` : ''
  const selectedAlreadyEnabled = guilds.some((guild) => guildKey(guild.regionId, guild.unionId) === currentKey && guild.enabled)

  return (
    <section className="guild-overview-admin">
      <header className="guild-overview-panel">
        <p className="guild-overview-kicker">GUILD OVERVIEW</p>
        <h2>妖盟概览开通管理</h2>
        <p>管理员可按妖盟单独开启或关闭。开启后仅已绑定该盟的会员及管理员能进入；活动查询与评级、采集共用账号池，在概览页面关联本盟账号。</p>
      </header>

      <section className="guild-overview-panel" aria-labelledby="guild-overview-enable-title">
        <h3 id="guild-overview-enable-title">选择妖盟并开通</h3>
        <form className="guild-overview-admin-form" onSubmit={(event) => void enableGuild(event)}>
          <label>
            <span>已有妖盟（可选）</span>
            <select value={currentKey} onChange={(event) => selectGuild(event.target.value)}>
              <option value="">手动输入编号</option>
              {managedGuilds.map((guild) => (
                <option key={guildKey(guild.regionId, guild.unionId)} value={guildKey(guild.regionId, guild.unionId)}>
                  {guild.regionName} · {guild.allianceName} · #{guild.unionId}{guild.status === 'excluded' ? '（采集已停用）' : ''}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>跨服编号</span>
            <input inputMode="numeric" value={regionId} onChange={(event) => setRegionId(event.target.value.replace(/\D/g, ''))} placeholder="例如 408" />
          </label>
          <label>
            <span>妖盟 ID（union_id）</span>
            <input inputMode="numeric" maxLength={20} value={unionId} onChange={(event) => setUnionId(event.target.value.replace(/\D/g, ''))} placeholder="数字妖盟 ID" />
          </label>
          <button className="btn" type="submit" disabled={Boolean(busyKey) || loading || selectedAlreadyEnabled}>
            {busyKey && busyKey === currentKey ? '处理中…' : selectedAlreadyEnabled ? '已开通' : '开启妖盟概览'}
          </button>
        </form>
        <p className="guild-overview-admin-hint">关闭仅影响概览访问；不会停用妖盟采集、删除历史快照或移除该盟活动账号。</p>
      </section>

      {error && <p className="guild-overview-error" role="alert">{error}</p>}
      {message && <p className="guild-overview-success" role="status">{message}</p>}

      <section className="guild-overview-panel" aria-labelledby="guild-overview-configured-title">
        <div className="guild-overview-section-heading">
          <div>
            <p className="guild-overview-kicker">CONFIGURED ALLIANCES</p>
            <h3 id="guild-overview-configured-title">当前妖盟概览配置</h3>
          </div>
          <span className="guild-overview-admin-status">{guilds.length} 个妖盟</span>
        </div>
        {loading ? (
          <div className="guild-overview-empty" aria-busy="true">正在加载妖盟配置…</div>
        ) : guilds.length ? (
          <div className="guild-overview-admin-list">
            {guilds.map((guild) => (
              <div className="guild-overview-admin-row" key={guildKey(guild.regionId, guild.unionId)}>
                <span>
                  <strong>{guild.guildName || `妖盟 #${guild.unionId}`}</strong>
                  <small>跨服 {guild.regionId} · #{guild.unionId}</small>
                </span>
                <span className={`guild-overview-admin-status ${guild.enabled ? 'is-enabled' : ''}`}>
                  {guild.enabled ? '已开启' : '已关闭'} · 活动账号{guild.accountConfigured ? '已配置' : '未配置'}
                </span>
                <span className="guild-overview-admin-updated">{formatUpdatedAt(guild.updatedAt)}</span>
                <button
                  type="button"
                  className={guild.enabled ? 'btn btn-ghost btn-sm' : 'btn btn-sm'}
                  disabled={Boolean(busyKey)}
                  onClick={() => toggleGuild(guild)}
                >
                  {busyKey === guildKey(guild.regionId, guild.unionId) ? '处理中…' : guild.enabled ? '关闭' : '开启'}
                </button>
              </div>
            ))}
          </div>
        ) : (
          <div className="guild-overview-empty">暂无妖盟概览配置。</div>
        )}
      </section>
    </section>
  )
}
