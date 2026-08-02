import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { PowerText } from '../components/PowerText'
import { fetchLocalSearch } from '../localData/client'
import type { LocalSearchResponse, LocalSearchScope } from '../localData/types'
import { formatDate, formatNumber } from '../utils/format'

const SCOPES: Array<{ value: LocalSearchScope; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'alliances', label: '妖盟' },
  { value: 'members', label: '成员' },
  { value: 'regions', label: '跨服' },
]

function readScope(value: string | null): LocalSearchScope {
  return SCOPES.some((scope) => scope.value === value) ? value as LocalSearchScope : 'all'
}

export function SearchPage() {
  const [params, setParams] = useSearchParams()
  const query = params.get('q') || ''
  const scope = readScope(params.get('scope'))
  const [input, setInput] = useState(query)
  const [data, setData] = useState<LocalSearchResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retryCount, setRetryCount] = useState(0)

  useEffect(() => {
    setInput(query)
    if (!query.trim()) {
      setData(null)
      setError(null)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    fetchLocalSearch(query.trim(), scope)
      .then((result) => {
        if (!cancelled) setData(result)
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setData(null)
          setError(reason instanceof Error ? reason.message : '本机搜索失败')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [query, retryCount, scope])

  function setSearchParams(nextQuery: string, nextScope: LocalSearchScope) {
    const next = new URLSearchParams()
    if (nextQuery) next.set('q', nextQuery)
    if (nextScope !== 'all') next.set('scope', nextScope)
    setParams(next)
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    setSearchParams(input.trim(), scope)
  }

  const resultCount = data
    ? data.alliances.length + data.members.length + data.regions.length
    : 0

  return (
    <div className="search-page">
      <div className="search-page-head">
        <div>
          <h1 className="page-title">搜索</h1>
        </div>
        {data && !loading && <span className="search-result-count">命中 {formatNumber(resultCount)} 项</span>}
      </div>

      <form className="search-box" onSubmit={onSubmit}>
        <input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="妖盟、成员、服号或山头"
          aria-label="搜索本机采集数据"
          autoFocus
        />
        <button className="btn" type="submit" disabled={!input.trim()}>
          搜索
        </button>
      </form>

      <div className="search-scope-tabs" role="tablist" aria-label="搜索范围">
        {SCOPES.map((item) => (
          <button
            key={item.value}
            type="button"
            role="tab"
            aria-selected={scope === item.value}
            className={scope === item.value ? 'active' : undefined}
            onClick={() => setSearchParams(query.trim(), item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="search-message error">
          <span>{error}</span>
          <button className="btn btn-sm" type="button" onClick={() => setRetryCount((count) => count + 1)}>
            重试
          </button>
        </div>
      )}
      {loading && <div className="empty">搜索中…</div>}

      {data && !loading && (
        <div className="search-results">
          {(scope === 'all' || scope === 'alliances') && (
            <ResultSection title={`妖盟 (${data.alliances.length})`}>
              {data.alliances.map((alliance) => (
                <Link
                  key={`${alliance.regionId}-${alliance.unionId}`}
                  to={`/guild/cross/${alliance.regionId}/${alliance.unionId}`}
                  className="list-row"
                >
                  <div className="grow">
                    <div className="title">
                      {alliance.rank ? <span className="search-rank">#{alliance.rank}</span> : null}
                      {alliance.name}
                    </div>
                    <div className="sub">
                      {alliance.regionName}
                      {alliance.serverId ? ` · ${alliance.serverId}` : ''}
                      {alliance.leaderName ? ` · 盟主 ${alliance.leaderName}` : ''}
                      {alliance.memberCount ? ` · ${formatNumber(alliance.memberCount)} 人` : ''}
                      {` · ${formatDate(alliance.recordedAt, true)}`}
                    </div>
                  </div>
                  <PowerText value={alliance.totalPower} />
                </Link>
              ))}
              {!data.alliances.length && <div className="empty">未找到匹配妖盟</div>}
            </ResultSection>
          )}

          {(scope === 'all' || scope === 'members') && (
            <ResultSection title={`成员 (${data.members.length})`}>
              {data.members.map((member) => (
                <Link
                  key={`${member.regionId}-${member.unionId}-${member.playerId}`}
                  to={`/guild/cross/${member.regionId}/${member.unionId}`}
                  className="list-row"
                >
                  <div className="grow">
                    <div className="title">{member.name}</div>
                    <div className="sub">
                      {member.unionName} · {member.regionName}
                      {member.serverId ? ` · ${member.serverId}` : ''}
                      {` · Lv${formatNumber(member.roleLevel)} · ${formatDate(member.recordedAt, true)}`}
                    </div>
                  </div>
                  <PowerText value={member.power} />
                </Link>
              ))}
              {!data.members.length && <div className="empty">未找到匹配成员</div>}
            </ResultSection>
          )}

          {(scope === 'all' || scope === 'regions') && (
            <ResultSection title={`跨服 (${data.regions.length})`}>
              {data.regions.map((region) => (
                <Link key={region.id} to={`/cross-servers/${region.id}`} className="list-row">
                  <div className="grow">
                    <div className="title">{region.displayName}</div>
                    <div className="sub">
                      {region.bid != null && region.eid != null ? `${region.bid}–${region.eid}` : '服段未记录'}
                      {` · ${formatDate(region.recordedAt, true)}`}
                    </div>
                  </div>
                </Link>
              ))}
              {!data.regions.length && <div className="empty">未找到匹配跨服</div>}
            </ResultSection>
          )}
        </div>
      )}

      {!query.trim() && !loading && <div className="empty">输入关键词开始搜索</div>}
    </div>
  )
}

function ResultSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="section search-result-section">
      <h2>{title}</h2>
      <div className="card">{children}</div>
    </section>
  )
}
