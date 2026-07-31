import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { SITE_NAME, SITE_SLOGAN, SITE_TAGLINE } from '../brand'
import { HeroBackdrop } from '../components/HeroBackdrop'
import { LogoMark } from '../components/Logo'
import { PowerText } from '../components/PowerText'
import { fetchLocalCrossSnapshots, fetchLocalStatus } from '../localData/client'
import { buildLocalCrossAllianceRankings } from '../localData/normalizers'
import type {
  LocalCrossAllianceRankingRow,
  LocalCrossSnapshot,
  LocalStatus,
} from '../localData/types'
import { formatDate, formatNumber } from '../utils/format'

const FEATURES: Array<{
  to: string
  title: string
  desc: string
  icon: string
  needAuth?: boolean
}> = [
  {
    to: '/cross-servers',
    title: '跨服列表',
    desc: '每个合区从哪山到哪山，下属妖盟一览',
    icon: '跨',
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
  },
  {
    to: '/guild/local',
    title: '本盟数据',
    desc: '成员战力与六维属性',
    icon: '本',
  },
]

export function HomePage() {
  const { user } = useAuth()
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [localStatus, setLocalStatus] = useState<LocalStatus | null>(null)
  const [localSnapshots, setLocalSnapshots] = useState<LocalCrossSnapshot[]>([])
  const [localRanking, setLocalRanking] = useState<LocalCrossAllianceRankingRow[]>([])
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    let dead = false
    ;(async () => {
      setErr(null)
      try {
        const [localS, snapshots] = await Promise.all([
          fetchLocalStatus(),
          fetchLocalCrossSnapshots(),
        ])
        if (dead) return
        setLocalStatus(localS)
        setLocalSnapshots(snapshots)
        setLocalRanking(buildLocalCrossAllianceRankings(snapshots))
      } catch {
        if (!dead) setErr('数据加载失败，请稍后重试')
      }
    })()
    return () => {
      dead = true
    }
  }, [])

  function onSearch(e: FormEvent) {
    e.preventDefault()
    const kw = q.trim()
    if (kw) nav(`/search?q=${encodeURIComponent(kw)}`)
  }

  const localMemberCount = localSnapshots.reduce(
    (sum, snapshot) => sum + (snapshot.output.memberCount || 0),
    0,
  )
  const latestLocalAt =
    localSnapshots
      .map((snapshot) => snapshot.output.createdAt)
      .filter((value): value is string => Boolean(value))
      .sort()
      .at(-1) || localStatus?.guild.lastUpdated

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
                    道友 <Link to={`/guild/${user.alliance_id}`}>{user.role_name}</Link>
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

          <div className="hero-cta anim-fade-up delay-5">
            <Link to="/rankings" className="btn btn-gold-pulse">
              仙盟榜
            </Link>
            <Link to="/cross-servers" className="btn btn-ghost">
              跨服列表
            </Link>
            {user ? (
              <Link to={`/guild/${user.alliance_id}`} className="btn btn-ghost">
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

      {localStatus && (
        <section className="stats-strip anim-fade-up delay-3">
          <StatTile label="收录妖盟" value={formatNumber(localRanking.length)} />
          <StatTile label="成员数据" value={formatNumber(localMemberCount)} />
          <StatTile label="跨服覆盖" value={`${localStatus.coverage.covered}/${localStatus.coverage.total}`} />
          <StatTile label="最近更新" value={formatDate(latestLocalAt, true)} small />
        </section>
      )}

      <section className="feature-grid">
        {FEATURES.map((f, idx) => {
          const to = f.needAuth && !user ? '/login' : f.to
          return (
            <Link
              key={f.title}
              to={to}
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
            <Link key={`${row.regionId}-${row.unionId || row.id}`} to={`/guild/cross/${row.regionId}/${row.unionId}`} className="list-row top-row">
              <span className={`rank-idx ${i < 3 ? 'top' : ''}`}>
                {i === 0 ? '冠' : i === 1 ? '亚' : i === 2 ? '季' : i + 1}
              </span>
              <div className="grow">
                <div className="title">{row.name}</div>
                <div className="sub">
                  {row.regionName}
                  {row.serverText ? ` · ${row.serverText}` : ''}
                </div>
              </div>
              <PowerText value={row.totalPower} className="num power-gold" />
            </Link>
          ))}
          {!localRanking.length && !err && <div className="empty">暂无妖盟数据</div>}
        </div>
      </section>

      <footer className="home-foot muted">
        <LogoMark size={18} animated />
        <span>
          {SITE_NAME} · {SITE_SLOGAN}
        </span>
      </footer>
    </div>
  )
}

function StatTile({
  label,
  value,
  small,
}: {
  label: string
  value: string
  small?: boolean
}) {
  return (
    <div className="stat-tile">
      <div className="stat-label">{label}</div>
      <div className={`stat-value ${small ? 'small' : ''}`}>{value}</div>
    </div>
  )
}
