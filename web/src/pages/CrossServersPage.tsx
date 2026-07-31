import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { getCrossServerDetail, listCrossServers } from '../data/crossServerApi'
import type { CrossServer, CrossServerDetail } from '../data/crossServerTypes'
import { PowerText } from '../components/PowerText'
import { formatNumber } from '../utils/format'

/**
 * 跨服列表框架
 * - /cross-servers          全部跨服
 * - /cross-servers/:id      展开某一跨服（下属妖盟，当前为接口占位）
 */
export function CrossServersPage() {
  const { id: idParam } = useParams()
  const selectedId = idParam != null && idParam !== '' ? Number(idParam) : null
  const nav = useNavigate()

  const [list, setList] = useState<CrossServer[]>([])
  const [detail, setDetail] = useState<CrossServerDetail | null>(null)
  const [q, setQ] = useState('')
  const [loading, setLoading] = useState(true)
  const [detailLoading, setDetailLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let dead = false
    ;(async () => {
      setLoading(true)
      setError(null)
      try {
        const rows = await listCrossServers()
        if (!dead) setList(rows)
      } catch {
        if (!dead) setError('加载跨服列表失败（检查代理 / 网络）')
      } finally {
        if (!dead) setLoading(false)
      }
    })()
    return () => {
      dead = true
    }
  }, [])

  useEffect(() => {
    if (selectedId == null || !Number.isFinite(selectedId)) {
      setDetail(null)
      return
    }
    let dead = false
    setDetailLoading(true)
    ;(async () => {
      try {
        const d = await getCrossServerDetail(selectedId)
        if (!dead) setDetail(d)
      } catch {
        if (!dead) setDetail(null)
      } finally {
        if (!dead) setDetailLoading(false)
      }
    })()
    return () => {
      dead = true
    }
  }, [selectedId])

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase()
    if (!kw) return list
    return list.filter(
      (r) =>
        r.name.toLowerCase().includes(kw) ||
        r.rangeLabel.toLowerCase().includes(kw) ||
        r.from.mountain.toLowerCase().includes(kw) ||
        r.to.mountain.toLowerCase().includes(kw) ||
        String(r.id).includes(kw),
    )
  }, [list, q])

  function openCrossServer(id: number) {
    nav(`/cross-servers/${id}`)
  }

  function closeDetail() {
    nav('/cross-servers')
  }

  return (
    <div>
      <h1 className="page-title">跨服列表</h1>
      <p className="page-sub">
        查看跨服妖盟排行，点击妖盟进入详情页。
      </p>

      <div className="search-box">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="筛跨服名 / 山头，如：鹿蹄、朝歌、钱来…"
        />
      </div>

      {error && <p className="error">{error}</p>}
      {loading ? (
        <div className="empty">加载跨服列表…</div>
      ) : (
        <div className="grid-cross">
          <div className="card">
            <div className="cs-list-head">
              <span>共 {filtered.length} 个跨服</span>
              <span className="muted">点击一行查看下属妖盟</span>
            </div>
            {filtered.map((row) => {
              const active = selectedId === row.id
              return (
                <button
                  type="button"
                  key={row.id}
                  className={`cs-row ${active ? 'active' : ''}`}
                  onClick={() => openCrossServer(row.id)}
                >
                  <div className="cs-row-main">
                    <div className="cs-name">{row.name}</div>
                    <div className="cs-range">{row.rangeLabel}</div>
                  </div>
                  <div className="cs-meta">
                    <span className="muted">妖盟</span>
                    <strong>
                      {row.allianceCount == null ? '—' : formatNumber(row.allianceCount)}
                    </strong>
                  </div>
                </button>
              )
            })}
            {!filtered.length && <div className="empty">无匹配跨服</div>}
          </div>

          <div className="card cs-detail">
            {selectedId == null ? (
              <div className="empty">← 选择左侧跨服</div>
            ) : detailLoading ? (
              <div className="empty">加载中…</div>
            ) : !detail ? (
              <div className="empty">
                未找到跨服 #{selectedId}
                <div style={{ marginTop: 12 }}>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={closeDetail}>
                    返回列表
                  </button>
                </div>
              </div>
            ) : (
              <>
                <div className="toolbar" style={{ marginBottom: '0.75rem' }}>
                  <div>
                    <h2 style={{ margin: 0 }}>{detail.name}</h2>
                    <div className="cs-range" style={{ marginTop: 4 }}>
                      {detail.rangeLabel}
                    </div>
                  </div>
                  <div className="spacer" />
                  <button type="button" className="btn btn-ghost btn-sm" onClick={closeDetail}>
                    收起
                  </button>
                </div>

                <div className="grid-stats" style={{ marginBottom: '1rem' }}>
                  <div className="card" style={{ border: '1px solid var(--border)' }}>
                    <div className="card-body">
                      <div className="card-title">起始</div>
                      <div className="card-value" style={{ fontSize: '1.05rem' }}>
                        {detail.from.mountain}
                        {detail.from.zone != null ? ` ${detail.from.zone} 区` : ''}
                      </div>
                    </div>
                  </div>
                  <div className="card" style={{ border: '1px solid var(--border)' }}>
                    <div className="card-body">
                      <div className="card-title">结束</div>
                      <div className="card-value" style={{ fontSize: '1.05rem' }}>
                        {detail.to.mountain}
                        {detail.to.zone != null ? ` ${detail.to.zone} 区` : ''}
                      </div>
                    </div>
                  </div>
                  <div className="card" style={{ border: '1px solid var(--border)' }}>
                    <div className="card-body">
                      <div className="card-title">下属妖盟</div>
                      <div className="card-value">
                        {detail.alliances.length
                          ? formatNumber(detail.alliances.length)
                          : detail.allianceCount == null
                            ? '—'
                            : formatNumber(detail.allianceCount)}
                      </div>
                    </div>
                  </div>
                </div>

                {detail.alliances.length > 0 ? (
                  <div>
                    {detail.alliances.map((a) => (
                      <Link key={a.id} to={a.detailPath || '#'} className="list-row">
                        <span className={`rank-idx ${(a.rank ?? 99) <= 3 ? 'top' : ''}`}>
                          {a.rank ?? '—'}
                        </span>
                        <div className="grow">
                          <div className="title">
                            {a.name}
                            {a.flagship && (
                              <span className="badge badge-flag" style={{ marginLeft: 6 }}>
                                旗
                              </span>
                            )}
                          </div>
                          <div className="sub">
                            {a.serverText || (a.serverId ? `server ${a.serverId}` : '未知服')}
                            {a.leaderName ? ` · 盟主 ${a.leaderName}` : ''}
                            {a.memberCount ? ` · ${a.memberCount} 人` : ''}
                          </div>
                        </div>
                        {a.total_power != null && <PowerText value={a.total_power} />}
                      </Link>
                    ))}
                  </div>
                ) : (
                  <div className="empty" style={{ borderTop: '1px solid var(--border)' }}>
                    暂无下属妖盟数据
                    <div className="muted" style={{ marginTop: 8, fontSize: '0.85rem' }}>
                      暂无妖盟数据。
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
