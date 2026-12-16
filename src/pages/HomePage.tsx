import { useEffect, useRef, useState, type FormEvent } from 'react'
import { X } from 'lucide-react'
import { Link, useNavigate } from '../router'
import { useAuth } from '../auth/AuthContext'
import { hasPremiumAccess } from '../auth/access'
import { SITE_NAME, SITE_SLOGAN } from '../brand'
import { LogoMark } from '../components/Logo'
import { MembershipDialog } from '../components/MembershipDialog'
import { PowerText } from '../components/PowerText'
import { RegistrationDiscoveryDialog } from '../components/RegistrationDiscoveryDialog'
import { fetchHomeSummary, fetchLocalRankings } from '../localData/client'
import type {
  LocalAlliancePowerRankingRow,
  LocalStatus,
} from '../localData/types'
import { formatDate, formatNumber } from '../utils/format'

type Feature = {
  to?: string
  action?: 'add-guild'
  title: string
  desc: string
  premiumOnly?: boolean
}

const FEATURES: Feature[] = [
  {
    to: '/cross-servers',
    title: '跨服列表',
    desc: '合区范围与妖盟',
    premiumOnly: true,
  },
  {
    to: '/rankings',
    title: '仙盟问鼎',
    desc: '战力与属性榜单',
  },
  {
    to: '/search',
    title: '以名探道',
    desc: '妖盟、道友、区服',
    premiumOnly: true,
  },
  {
    to: '/guild/self',
    title: '本盟数据',
    desc: '成员战力与属性',
  },
  {
    to: '/jiuyou',
    title: '九幽战场',
    desc: '分组与晋级状态',
    premiumOnly: true,
  },
  {
    to: '/me',
    title: '账号绑定',
    desc: '绑定网站账号',
  },
  {
    to: '/player-compare',
    title: '属性对比',
    desc: '玩家属性对比',
    premiumOnly: true,
  },
  {
    action: 'add-guild',
    title: '添加妖盟',
    desc: '提交妖盟快照',
  },
  {
    to: '/guild/trends',
    title: '妖盟趋势',
    desc: '成员变化趋势',
    premiumOnly: true,
  },
]

const RECENT_SEARCHES_KEY = 'wendingtai.home.recent-searches'
const RECENT_SEARCH_LIMIT = 3

function readRecentSearches(): string[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(RECENT_SEARCHES_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((value): value is string => typeof value === 'string')
      .map((value) => value.trim())
      .filter(Boolean)
      .filter((value, index, values) => values.indexOf(value) === index)
      .slice(0, RECENT_SEARCH_LIMIT)
  } catch {
    return []
  }
}

export function HomePage() {
  const { user } = useAuth()
  const premiumAllowed = hasPremiumAccess(user?.role)
  const dataAccess = premiumAllowed || user?.personalPointsAvailable === true
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [localStatus, setLocalStatus] = useState<Pick<LocalStatus, 'catalog'> | null>(null)
  const [localRanking, setLocalRanking] = useState<LocalAlliancePowerRankingRow[]>([])
  const [err, setErr] = useState<string | null>(null)
  const [summaryLoading, setSummaryLoading] = useState(true)
  const [rankingLoading, setRankingLoading] = useState(true)
  const [discoveryOpen, setDiscoveryOpen] = useState(false)
  const [membershipOpen, setMembershipOpen] = useState(false)
  const [summaryNotice, setSummaryNotice] = useState<string | null>(null)
  const [summaryRefreshFailed, setSummaryRefreshFailed] = useState(false)
  const [summaryRefreshing, setSummaryRefreshing] = useState(false)
  const [recentSearches, setRecentSearches] = useState<string[]>(readRecentSearches)
  const homeMounted = useRef(false)
  const summaryRequestId = useRef(0)

  async function refreshLocalSummary(announce = false) {
    const requestId = ++summaryRequestId.current
    if (announce) {
      setSummaryRefreshing(true)
      setSummaryNotice('正在更新…')
      setSummaryRefreshFailed(false)
    }
    const statusRequest = fetchHomeSummary().then((status) => {
      if (homeMounted.current && requestId === summaryRequestId.current) setLocalStatus(status)
      return true
    }).catch(() => false).finally(() => {
      if (homeMounted.current && requestId === summaryRequestId.current) setSummaryLoading(false)
    })
    const rankingRequest = fetchLocalRankings({ board: 'alliance_power', preview: true }).then((ranking) => {
      if (homeMounted.current && requestId === summaryRequestId.current) {
        setLocalRanking(ranking.rows.filter(
          (row): row is LocalAlliancePowerRankingRow => row.board === 'alliance_power',
        ))
      }
      return true
    }).catch(() => false).finally(() => {
      if (homeMounted.current && requestId === summaryRequestId.current) setRankingLoading(false)
    })
    try {
      const [statusOk, rankingOk] = await Promise.all([statusRequest, rankingRequest])
      if (!homeMounted.current || requestId !== summaryRequestId.current) return false
      const succeeded = statusOk && rankingOk
      setErr(succeeded ? null : '数据加载失败，请稍后重试')
      if (announce) {
        setSummaryNotice(succeeded ? '妖盟已添加' : '妖盟已添加，页面更新失败，请重试')
        setSummaryRefreshFailed(!succeeded)
      }
      return succeeded
    } finally {
      if (homeMounted.current && requestId === summaryRequestId.current) {
        setSummaryLoading(false)
        setRankingLoading(false)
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

  function saveRecentSearches(next: string[]) {
    const normalized = next
      .map((value) => value.trim())
      .filter(Boolean)
      .filter((value, index, values) => values.indexOf(value) === index)
      .slice(0, RECENT_SEARCH_LIMIT)
    setRecentSearches(normalized)
    try {
      window.localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(normalized))
    } catch {
      // Private browsing and disabled storage should not block searching.
    }
  }

  function runSearch(term: string) {
    const kw = term.trim()
    if (!kw) return
    setQ(kw)
    saveRecentSearches([kw, ...recentSearches])
    nav(`/search?q=${encodeURIComponent(kw)}`)
  }

  function onSearch(e: FormEvent) {
    e.preventDefault()
    if (!dataAccess) {
      setMembershipOpen(true)
      return
    }
    runSearch(q)
  }

  function removeRecentSearch(term: string) {
    saveRecentSearches(recentSearches.filter((item) => item !== term))
  }

  function clearRecentSearches() {
    saveRecentSearches([])
  }

  function handleFeatureClick(feature: Feature) {
    if (feature.action === 'add-guild') {
      setDiscoveryOpen(true)
      return
    }
    if (feature.premiumOnly && !dataAccess) {
      setMembershipOpen(true)
      return
    }
    if (feature.to) nav(feature.to)
  }

  const latestLocalAt = localStatus?.catalog.lastUpdated
    || localRanking.map((row) => row.recordedAt).filter(Boolean).sort().at(-1)

  return (
    <div className="home">
      <section className="hero hero-xian">
        <div className="hero-inner anim-fade-up">
          <h1 className="hero-site-name anim-fade-up delay-1">{SITE_NAME}</h1>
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

          {dataAccess && recentSearches.length > 0 && (
            <div className="hero-recent-searches anim-fade-up delay-5" aria-label="最近搜索">
              <span className="hero-recent-label">最近:</span>
              <div className="hero-recent-list">
                {recentSearches.map((term) => (
                  <span className="hero-recent-item" key={term}>
                    <button
                      type="button"
                      className="hero-recent-query"
                      onClick={() => runSearch(term)}
                    >
                      {term}
                    </button>
                    <button
                      type="button"
                      className="hero-recent-remove"
                      aria-label={`删除最近搜索 ${term}`}
                      title={`删除最近搜索 ${term}`}
                      onClick={() => removeRecentSearch(term)}
                    >
                      <X size={12} strokeWidth={2} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
              <button type="button" className="hero-recent-clear" onClick={clearRecentSearches}>
                清空
              </button>
            </div>
          )}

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
        {FEATURES.map((f, idx) => {
          return (
            <button
              key={f.title}
              type="button"
              className={`feature-card anim-fade-up delay-${Math.min(idx + 2, 5)}`}
              data-feature-title={f.title}
              data-feature-action={f.action}
              data-requires-membership={f.premiumOnly || undefined}
              aria-haspopup={f.premiumOnly ? 'dialog' : undefined}
              onClick={() => handleFeatureClick(f)}
            >
              <div>
                <div className="feature-title">{f.title}</div>
                <div className="feature-desc">{f.desc}</div>
              </div>
            </button>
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
          {rankingLoading && <div className="loading">正在加载十强…</div>}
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
          {!rankingLoading && !localRanking.length && !err && <div className="empty">暂无妖盟数据</div>}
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

      {membershipOpen && (
        <MembershipDialog
          active={premiumAllowed}
          onClose={() => setMembershipOpen(false)}
        />
      )}
    </div>
  )
}
