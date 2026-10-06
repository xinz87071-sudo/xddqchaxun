import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate } from '../router'
import { useAuth } from '../auth/AuthContext'
import { hasPremiumAccess } from '../auth/access'
import { SITE_NAME, SITE_SLOGAN, SITE_TAGLINE } from '../brand'
import { HeroBackdrop } from '../components/HeroBackdrop'
import { LogoMark } from '../components/Logo'
import { PowerText } from '../components/PowerText'
import { RegistrationDiscoveryDialog } from '../components/RegistrationDiscoveryDialog'
import { fetchLocalRankings, fetchLocalStatus } from '../localData/client'
import type {
  LocalAlliancePowerRankingRow,
  LocalStatus,
} from '../localData/types'
import { formatDate, formatNumber } from '../utils/format'

const FEATURES: Array<{
  to: string
  title: string
  desc: string
  icon: string
  premiumOnly?: boolean
}> = [
  {
    to: '/cross-servers',
    title: '跨服列表',
    desc: '每个合区从哪山到哪山，下属妖盟一览',
    icon: '跨',
    premiumOnly: true,
  },
  {
    to: '/rankings',
    title: '仙盟问鼎',
    desc: '战力 · 等级 · 增减五维榜',
    icon: '鼎',
  },
  {
    to: '/search',
    title: '以名探道',
    desc: '妖盟 / 道友 / 区服瞬寻',
    icon: '觅',
    premiumOnly: true,
  },
  {
    to: '/guild/self',
    title: '本盟数据',
    desc: '成员战力与六维属性',
    icon: '本',
  },
]

export function HomePage() {
  const { user } = useAuth()
  const premiumAllowed = hasPremiumAccess(user?.role)
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [localStatus, setLocalStatus] = useState<LocalStatus | null>(null)
  const [localRanking, setLocalRanking] = useState<LocalAlliancePowerRankingRow[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [summaryLoading, setSummaryLoading] = useState(true)
  const [discoveryOpen, setDiscoveryOpen] = useState(false)
  const [summaryNotice, setSummaryNotice] = useState<string | null>(null)
  const [summaryRefreshFailed, setSummaryRefreshFailed] = useState(false)
  const [summaryRefreshing, setSummaryRefreshing] = useState(false)
  const homeMounted = useRef(false)
  const summaryRequestId = useRef(0)

  async function refreshLocalSummary(announce = false) {
    const requestId = ++summaryRequestId.current
    if (announce) {
      setSummaryRefreshing(true)
      setSummaryNotice('正在更新…')
      setSummaryRefreshFailed(false)
    }
    try {
      const [localS, ranking] = await Promise.all([
        fetchLocalStatus(),
        fetchLocalRankings({ board: 'alliance_power' }),
      ])
      if (!homeMounted.current || requestId !== summaryRequestId.current) return false
      setLocalStatus(localS)
      setLocalRanking(ranking.rows.filter(
        (row): row is LocalAlliancePowerRankingRow => row.board === 'alliance_power',
      ))
      setErr(null)
      if (announce) {
        setSummaryNotice('妖盟已添加')
        setSummaryRefreshFailed(false)
      }
      return true
    } catch {
      if (!homeMounted.current || requestId !== summaryRequestId.current) return false
      if (announce) {
        setSummaryNotice('妖盟已添加，页面更新失败，请重试')
        setSummaryRefreshFailed(true)
      } else {
        setErr('数据加载失败，请稍后重试')
      }
      return false
    } finally {
      if (homeMounted.current && requestId === summaryRequestId.current) {
        setSummaryLoading(false)
        if (announce) setSummaryRefreshing(false)
      }
    }
  }

  useEffect(() => {
    homeMounted.current = true
    void refreshLocalSummary()
    return () => {
      homeMounted.current = false
      summaryRequestId.current += 1
    }
  }, [])

  async function onHomeRestart() {
    setDiscoveryOpen(false)
    await refreshLocalSummary(true)
  }

  function onSearch(e: FormEvent) {
    e.preventDefault()
    const kw = q.trim()
    if (kw) nav(`/search?q=${encodeURIComponent(kw)}`)
  }

  const latestLocalAt = localStatus?.catalog.lastUpdated
    || localRanking.map((row) => row.recordedAt).filter(Boolean).sort().at(-1)
    || localStatus?.guild.lastUpdated

  return (
    <div className="home">
      <section className="hero hero-xian">
        <HeroBackdrop />
        <div className="hero-inner anim-fade-up">
          <div className="hero-badge anim-fade-up delay-1">
            <LogoMark size={22} animated />
            <span>{SITE_SLOGAN}</span>
          </div>
          <h1 className="hero-title anim-fade-up delay-2">
            <span className="hero-title-gold shimmer-text">{SITE_NAME}</span>
            <span className="hero-title-sub">{SITE_TAGLINE}</span>
          </h1>
          <p className="hero-lead anim-fade-up delay-3">
            观合区版图，察妖盟消长，推至尊一线。
            {user ? (
              <>
                {' '}
                {user.alliance_id > 0 ? (
                  <>
                    道友 <Link to={user.region_id && user.union_id ? `/guild/cross/${user.region_id}/${user.union_id}` : '/me'}>{user.role_name}</Link>
                  </>
                ) : (
                  <span>{user.role_name}</span>
                )}
                <span className="muted"> · {user.alliance_name}</span>
              </>
            ) : (
              <>
                {' '}
                <Link to="/login">登录旗舰身份</Link>
                ，洞悉本盟虚实。
              </>
            )}
          </p>

          {premiumAllowed && (
            <form className="hero-search anim-fade-up delay-4" onSubmit={onSearch}>
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="输入妖盟、道号或山头…"
                aria-label="搜索"
              />
              <button className="btn hero-search-btn" type="submit">
                探道
              </button>
            </form>
          )}

          <div className="hero-cta anim-fade-up delay-5">
            <Link to="/rankings" className="btn btn-gold-pulse">
              仙盟榜
            </Link>
            <button type="button" className="btn btn-ghost" onClick={() => setDiscoveryOpen(true)}>
              添加妖盟
            </button>
            {premiumAllowed && (
              <Link to="/cross-servers" className="btn btn-ghost">
                跨服列表
              </Link>
            )}
            {user ? (
              <Link to={user.region_id && user.union_id ? `/guild/cross/${user.region_id}/${user.union_id}` : '/me'} className="btn btn-ghost">
                本盟观战
              </Link>
            ) : (
              <Link to="/login" className="btn btn-ghost">
                登台
              </Link>
            )}
          </div>
        </div>
      </section>

      {err && <p className="error">{err}</p>}

      {summaryNotice && (
        <p className={summaryRefreshFailed ? 'error' : 'hint'} role="status">
          {summaryNotice}
          {summaryRefreshFailed && (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => void refreshLocalSummary(true)}
              disabled={summaryRefreshing}
            >
              {summaryRefreshing ? '刷新中…' : '重试刷新'}
            </button>
          )}
        </p>
      )}

      {localStatus ? (
        <p className="home-data-summary anim-fade-up delay-3">
          <span className="home-data-summary__catalog">已收录 <strong>{formatNumber(localStatus.catalog.allianceCount)}</strong> 妖盟</span>
          <span className="home-data-summary__members">成员 <strong>{formatNumber(localStatus.catalog.memberCount)}</strong></span>
          <span className="home-data-summary__updated">数据更新于 <strong>{formatDate(latestLocalAt, true)}</strong></span>
        </p>
      ) : (
        <p
          className="home-data-summary home-data-summary--loading"
          aria-busy={summaryLoading}
        >
          <span className="sr-only">{summaryLoading ? '数据摘要加载中' : '数据摘要暂不可用'}</span>
          <span className="home-data-summary__skeleton home-data-summary__skeleton--catalog" aria-hidden="true" />
          <span className="home-data-summary__skeleton home-data-summary__skeleton--members" aria-hidden="true" />
          <span className="home-data-summary__skeleton home-data-summary__skeleton--updated" aria-hidden="true" />
        </p>
      )}

      <section className="feature-grid">
        {FEATURES.filter((f) => !f.premiumOnly || premiumAllowed).map((f, idx) => {
          return (
            <Link
              key={f.title}
              to={f.to}
              className={`feature-card anim-fade-up delay-${Math.min(idx + 2, 5)}`}
            >
              <span className="feature-icon">{f.icon}</span>
              <div>
                <div className="feature-title">{f.title}</div>
                <div className="feature-desc">{f.desc}</div>
              </div>
              <span className="feature-arrow">→</span>
            </Link>
          )
        })}
      </section>

      <section className="section home-top">
        <div className="toolbar">
          <div>
            <h2 className="section-heading">妖盟战力 · 十强</h2>
          </div>
          <div className="spacer" />
          <Link to="/rankings" className="btn btn-ghost btn-sm">
            完整榜单 →
          </Link>
        </div>
        <div className="card top-card">
          {localRanking.slice(0, 10).map((row, i) => (
            <Link key={`${row.regionId}-${row.unionId}`} to={`/guild/cross/${row.regionId}/${row.unionId}`} className="list-row top-row">
              <span className={`rank-idx ${i < 3 ? 'top' : ''}`}>
                {i === 0 ? '冠' : i === 1 ? '亚' : i === 2 ? '季' : i + 1}
              </span>
              <div className="grow">
                <div className="title guild-rank-name">{row.allianceName}</div>
                <div className="sub">{row.regionName}</div>
              </div>
              <PowerText value={row.totalPower} className="num power-gold" />
            </Link>
          ))}
          {!localRanking.length && !err && <div className="empty">暂无妖盟数据</div>}
        </div>
      </section>

      <footer className="home-foot muted">
        <div className="home-foot-brand">
          <LogoMark size={18} animated />
          <span>{SITE_NAME} · {SITE_SLOGAN}</span>
        </div>
        <div className="home-foot-copy">© 2026 寻道战力查询</div>
        <div className="home-foot-record">粤ICP备2026118072号</div>
      </footer>

      {discoveryOpen && (
        <RegistrationDiscoveryDialog
          context="home"
          onClose={() => setDiscoveryOpen(false)}
          onRestart={onHomeRestart}
        />
      )}
    </div>
  )
}
