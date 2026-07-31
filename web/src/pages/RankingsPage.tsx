import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { PowerText } from '../components/PowerText'
import { fetchLocalCrossSnapshots } from '../localData/client'
import { buildLocalCrossAllianceRankings } from '../localData/normalizers'
import type { LocalCrossAllianceRankingRow } from '../localData/types'
import { formatNumber } from '../utils/format'

export function RankingsPage() {
  const [rows, setRows] = useState<LocalCrossAllianceRankingRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let dead = false
    ;(async () => {
      setLoading(true)
      setError(null)
      try {
        const snapshots = await fetchLocalCrossSnapshots()
        if (!dead) setRows(buildLocalCrossAllianceRankings(snapshots))
      } catch {
        if (!dead) setError('加载排行榜失败')
      } finally {
        if (!dead) setLoading(false)
      }
    })()
    return () => {
      dead = true
    }
  }, [])

  return (
    <div>
      <h1 className="page-title">排行榜</h1>

      {error && <p className="error">{error}</p>}
      {loading ? (
        <div className="empty">加载中…</div>
      ) : (
        <div className="card">
          {rows.map((row, i) => (
            <RankingRow key={`${row.regionId}-${row.unionId || row.id}`} index={i} row={row} />
          ))}
          {!rows.length && <div className="empty">暂无妖盟数据</div>}
        </div>
      )}
    </div>
  )
}

function RankingRow({
  index,
  row,
}: {
  index: number
  row: LocalCrossAllianceRankingRow
}) {
  return (
    <Link to={`/guild/cross/${row.regionId}/${row.unionId}`} className="list-row">
      <span className={`rank-idx ${index < 3 ? 'top' : ''}`}>{index + 1}</span>
      <div className="grow">
        <div className="title">{row.name}</div>
        <div className="sub">
          {row.regionName}
          {row.serverText ? ` · ${row.serverText}` : ''}
          {row.leaderName ? ` · 盟主 ${row.leaderName}` : ''}
          {row.memberCount ? ` · ${formatNumber(row.memberCount)} 人` : ''}
        </div>
      </div>
      <PowerText value={row.totalPower} />
    </Link>
  )
}
