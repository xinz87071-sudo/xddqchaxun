import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useSearchParams } from '../router'
import { PowerText } from '../components/PowerText'
import { fetchLocalSearchProgressive } from '../localData/client'
import { applyLocalSearchChunk } from '../localData/searchProgress'
import type { LocalSearchResponse, LocalSearchScope } from '../localData/types'
import { formatDate, formatNumber } from '../utils/format'
import { formatAttrPercent } from '../utils/format'
import { ArrowUpDown, ChevronLeft, ChevronRight, RotateCcw, Search } from 'lucide-react'
import { MemberSearchFilters } from '../components/MemberSearchFilters'
import { parseMemberSearchFilters, type MemberSearchFilters as Filters } from '../localData/memberSearchFilters'

const SCOPES: Array<{ value: LocalSearchScope; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'alliances', label: '妖盟' },
  { value: 'members', label: '成员' },
]

function readScope(value: string | null): LocalSearchScope {
  return SCOPES.some((scope) => scope.value === value) ? value as LocalSearchScope : 'all'
}

export function SearchPage() {
  const [params, setParams] = useSearchParams()
  const query = params.get('q') || ''
  const scope = readScope(params.get('scope'))
  const rawFilters = params.get('filters') || '{}'
  const offset = Math.max(0, Number(params.get('offset')) || 0)
  const submitted = params.has('run') || Boolean(query.trim()) || rawFilters !== '{}'
  const [filters, setFilters] = useState<Filters>(() => { try { return parseMemberSearchFilters(rawFilters) } catch { return {} } })
  const [filterResetVersion, setFilterResetVersion] = useState(0)
  const [input, setInput] = useState(query)
  const [data, setData] = useState<LocalSearchResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retryCount, setRetryCount] = useState(0)
  const [alliancesReady, setAlliancesReady] = useState(false)

  useEffect(() => {
    setInput(query)
    if (!submitted) {
      setData(null)
      setError(null)
      setLoading(false)
      return
    }
    let cancelled = false
    const controller = new AbortController()
    setLoading(true)
    setData(null)
    setAlliancesReady(false)
    setError(null)
    let parsed: Filters
    try { parsed = parseMemberSearchFilters(rawFilters); setFilters(parsed) }
    catch (reason) { setLoading(false); setError(reason instanceof Error ? reason.message : '筛选条件无效'); return }
    fetchLocalSearchProgressive(query.trim(), scope, 50, parsed, offset, (chunk) => {
      if (cancelled) return
      setData(previous => applyLocalSearchChunk(previous, chunk))
      if (chunk.type === 'alliances') setAlliancesReady(true)
    }, controller.signal)
      .catch((reason: unknown) => {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : '本机搜索失败')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [query, retryCount, scope, rawFilters, offset, submitted])

  function setSearchParams(nextQuery: string, nextScope: LocalSearchScope, nextFilters = filters, nextOffset = 0) {
    try { parseMemberSearchFilters(JSON.stringify(nextFilters)) }
    catch (reason) { setError(reason instanceof Error ? reason.message : '筛选条件无效'); return }
    const next = new URLSearchParams()
    next.set('run', '1')
    if (nextQuery) next.set('q', nextQuery)
    if (nextScope !== 'all') next.set('scope', nextScope)
    next.set('filters', JSON.stringify(nextFilters))
    if (nextOffset) next.set('offset', String(nextOffset))
    setParams(next)
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    const hasFilters = filters.servers?.length || filters.unions?.length || filters.conditions?.length
    setSearchParams(input.trim(), hasFilters ? 'members' : scope)
  }

  function cycleSort(field: NonNullable<Filters['sort']>) {
    const next: Filters = filters.sort !== field
      ? { ...filters, sort: field, direction: 'asc' }
      : filters.direction === 'asc'
        ? { ...filters, direction: 'desc' }
        : { ...filters, sort: 'default', direction: 'desc' }
    setSearchParams(query, scope, next)
  }

  const resultCount = data
    ? data.alliances.length + (data.memberTotal ?? data.members.length)
    : 0

  return (
    <div className="search-page">
      <div className="search-page-head">
        <div>
          <h1 className="page-title">搜索</h1>
        </div>
        {data && !loading && <span className="search-result-count">命中 {formatNumber(resultCount)} 项</span>}
      </div>

      <form className="member-search-form" onSubmit={onSubmit}>
        <div className="search-box">
        <input
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="妖盟、成员、服号或山头"
          aria-label="搜索本机采集数据"
          autoFocus
        />
        <button className="btn" type="submit">
          <Search size={17} />搜索
        </button>
        <button type="button" className="member-search-icon" title="重置全部筛选" aria-label="重置全部筛选" onClick={() => { setInput(''); setFilters({}); setFilterResetVersion(version => version + 1); setParams(new URLSearchParams()) }}><RotateCcw size={18} /></button>
        </div>
        {(scope === 'all' || scope === 'members') && <MemberSearchFilters key={filterResetVersion} value={filters} onChange={setFilters} />}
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
      {loading && <div className="empty" role="status">{data?.members.length || alliancesReady
        ? '已显示先到达的结果，正在获取后续批次…' : '搜索中…'}</div>}

      {data && (
        <div className="search-results">
          {(scope === 'all' || scope === 'alliances') && (
            <ResultSection title={alliancesReady ? `妖盟 (${data.alliances.length})` : '妖盟（查询中…）'}>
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
              {alliancesReady && !data.alliances.length && <div className="empty">未找到匹配妖盟</div>}
            </ResultSection>
          )}

          {(scope === 'all' || scope === 'members') && (
            <ResultSection title={data.memberTotal == null ? `成员（已获取 ${data.members.length} 条，总数统计中…）` : `成员 (${data.memberTotal})`}>
              <div className="member-search-table-wrap"><table className="member-search-table"><thead><tr>
                {([{ key: 'name', label: '玩家' }, { key: null, label: '区服 / 妖盟' }, { key: 'power', label: '战力' }, { key: 'level', label: '等级' }, { key: 'damage_buff', label: '增伤' }, { key: 'damage_reduction', label: '减伤' }] as const).map(column => <th key={column.label}>{column.key ? <button type="button" onClick={() => cycleSort(column.key)}>{column.label}<ArrowUpDown size={13} />{filters.sort === column.key ? filters.direction === 'asc' ? '↑' : '↓' : ''}</button> : column.label}</th>)}
                </tr></thead><tbody>
              {data.members.map((member) => (
                <tr key={member.playerId}>
                  <td><Link to={`/guild/cross/${member.regionId}/${member.unionId}?member=${encodeURIComponent(member.playerId)}`}>{member.name}</Link></td>
                  <td><span>{member.serverLabel}</span><small>{member.unionName}</small>{(member.universeLevel != null || member.divineSpinalLevel != null) && <small>{member.universeLevel != null ? `小世界 ${formatNumber(member.universeLevel)}级` : ''}{member.universeLevel != null && member.divineSpinalLevel != null ? ' · ' : ''}{member.divineSpinalLevel != null ? `神脊 ${formatNumber(member.divineSpinalLevel)}阶` : ''}</small>}</td>
                  <td><PowerText value={member.power} /></td><td>{formatNumber(member.roleLevel)}</td>
                  <td title={`属性采集：${member.attributesUpdatedAt || '未知'}`}>{formatAttrPercent(member.damageBuff)}</td>
                  <td title={`属性采集：${member.attributesUpdatedAt || '未知'}`}>{formatAttrPercent(member.damageReduction)}</td>
                </tr>
              ))}
              </tbody></table></div>
              {data.memberTotal != null && !data.members.length && <div className="empty">未找到匹配成员</div>}
              {(data.memberTotal || 0) > 50 && <div className="member-search-pagination"><button type="button" title="上一页" aria-label="上一页" className="member-search-icon" disabled={loading || !offset} onClick={() => setSearchParams(query, scope, filters, Math.max(0, offset - 50))}><ChevronLeft size={18} /></button><span>{Math.floor(offset / 50) + 1} / {Math.ceil((data.memberTotal || 0) / 50)}</span><button type="button" title="下一页" aria-label="下一页" className="member-search-icon" disabled={loading || offset + 50 >= (data.memberTotal || 0)} onClick={() => setSearchParams(query, scope, filters, offset + 50)}><ChevronRight size={18} /></button></div>}
            </ResultSection>
          )}

        </div>
      )}

      {!submitted && !loading && <div className="empty">暂无搜索结果</div>}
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
