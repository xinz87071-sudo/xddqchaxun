import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { fetchSearch } from '../api/endpoints'
import type { SearchResponse } from '../api/types'
import { PowerText } from '../components/PowerText'
import { formatNumber } from '../utils/format'

export function SearchPage() {
  const [params, setParams] = useSearchParams()
  const initial = params.get('q') || ''
  const [input, setInput] = useState(initial)
  const [data, setData] = useState<SearchResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const q = params.get('q') || ''
    setInput(q)
    if (!q.trim()) {
      setData(null)
      return
    }
    let dead = false
    ;(async () => {
      setLoading(true)
      setError(null)
      try {
        const res = await fetchSearch(q.trim())
        if (!dead) setData(res)
      } catch {
        if (!dead) setError('搜索失败')
      } finally {
        if (!dead) setLoading(false)
      }
    })()
    return () => {
      dead = true
    }
  }, [params])

  function onSubmit(e: FormEvent) {
    e.preventDefault()
    const q = input.trim()
    setParams(q ? { q } : {})
  }

  return (
    <div>
      <h1 className="page-title">搜索</h1>
      <p className="page-sub">妖盟 / 成员 / 区服（按角色 ID 数字搜通常无结果）</p>

      <form className="search-box" onSubmit={onSubmit}>
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="例如：钱来、道友、鹿蹄"
          autoFocus
        />
        <button className="btn" type="submit">
          搜索
        </button>
      </form>

      {error && <p className="error">{error}</p>}
      {loading && <div className="empty">搜索中…</div>}

      {data && !loading && (
        <>
          <Section title={`妖盟（${data.alliances.length}）`}>
            {data.alliances.map((a) => (
              <Link key={a.id} to={`/guild/${a.id}`} className="list-row">
                <div className="grow">
                  <div className="title">
                    {a.parent_color && (
                      <span className="parent-dot" style={{ background: a.parent_color }} />
                    )}
                    {a.name}
                  </div>
                  <div className="sub">
                    {a.region_name}
                    {a.parent_alliance ? ` · ${a.parent_alliance}` : ''}
                  </div>
                </div>
                <PowerText value={a.total_power} />
              </Link>
            ))}
            {!data.alliances.length && <div className="empty">无</div>}
          </Section>

          <Section title={`成员（${data.members.length}）`}>
            {data.members.map((m) => (
              <Link key={m.id} to={`/guild/${m.alliance_id}`} className="list-row">
                <div className="grow">
                  <div className="title">{m.role_name}</div>
                  <div className="sub">
                    {m.alliance_name} · {m.region_name} · Lv{formatNumber(m.role_level)}
                  </div>
                </div>
                <PowerText value={m.latest_power || m.power_num} />
              </Link>
            ))}
            {!data.members.length && <div className="empty">无</div>}
          </Section>

          <Section title={`区服（${data.regions.length}）`}>
            {data.regions.map((r) => (
              <div key={r.id} className="list-row">
                <div className="grow">
                  <div className="title">{r.display_name || r.name}</div>
                  <div className="sub">
                    sid {r.min_sid}–{r.max_sid} · 妖盟 {r.alliance_count}
                  </div>
                </div>
              </div>
            ))}
            {!data.regions.length && <div className="empty">无</div>}
          </Section>
        </>
      )}

      {!params.get('q') && !loading && (
        <div className="empty">输入关键词开始搜索</div>
      )}
    </div>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="section">
      <h2>{title}</h2>
      <div className="card">{children}</div>
    </section>
  )
}
