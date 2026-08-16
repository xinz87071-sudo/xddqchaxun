import { useEffect, useState } from 'react'
import { fetchJiuyouGuildSnapshot } from '../localData/client'
import type { JiuyouGuildSnapshot } from '../localData/types'
import { Link, useParams } from '../router'
import { formatPower } from '../utils/format'

function halfLabel(value: JiuyouGuildSnapshot['half']) {
  return value === 'lower' ? '下半区' : '上半区'
}

function tierLabel(value: JiuyouGuildSnapshot['tier']) {
  return value === 'elite' ? '精锐' : '神威'
}

function metric(value: number | null | undefined) {
  return value == null ? '暂无' : String(value)
}

export function JiuyouGuildPage() {
  const { unionId } = useParams()
  const [snapshot, setSnapshot] = useState<JiuyouGuildSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!unionId) {
      setError('无效妖盟标识')
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    fetchJiuyouGuildSnapshot(unionId)
      .then((data) => {
        if (!cancelled) setSnapshot(data)
      })
      .catch((reason: unknown) => {
        if (cancelled) return
        const status = (reason as { status?: number })?.status
        setError(status === 404 ? '该妖盟暂无已发布的九幽活动快照' : '加载九幽活动快照失败')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [unionId])

  if (loading) return <div className="empty" aria-busy="true">加载中…</div>
  if (error || !snapshot) {
    return (
      <div className="empty">
        <p className="error" role="alert">{error || '未找到九幽活动快照'}</p>
        <p><Link to="/jiuyou">返回九幽</Link></p>
      </div>
    )
  }

  return (
    <main className="page jiuyou-guild-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">九幽活动快照</p>
          <h1>{snapshot.name || '未命名妖盟'}</h1>
          <p>仅展示该妖盟在已发布九幽分组中的活动记录。</p>
        </div>
        <Link to="/jiuyou" className="button secondary">返回九幽</Link>
      </header>

      <section className="jiuyou-guild-snapshot" aria-label="九幽活动快照详情">
        <dl className="jiuyou-guild-snapshot__grid">
          <div><dt>盟主</dt><dd>{snapshot.leaderName || '暂无'}</dd></div>
          <div><dt>妖盟战力</dt><dd>{snapshot.power ? formatPower(snapshot.power) : '暂无'}</dd></div>
          <div><dt>九幽战区</dt><dd>{snapshot.zone} 区 {halfLabel(snapshot.half)}</dd></div>
          <div><dt>活动期次</dt><dd>{snapshot.eventMonth} 第 {snapshot.weekIndex} 周</dd></div>
          <div><dt>分组</dt><dd>{snapshot.groupLabel || '未命名分组'}（{tierLabel(snapshot.tier)}）</dd></div>
          <div><dt>初始排名</dt><dd>{metric(snapshot.seedRank)}</dd></div>
          <div><dt>分组积分</dt><dd>{metric(snapshot.score)}</dd></div>
          <div><dt>总榜排名</dt><dd>{metric(snapshot.overallRank)}</dd></div>
          <div><dt>结束排名</dt><dd>{metric(snapshot.finalRank)}</dd></div>
          <div><dt>本周加分</dt><dd>{metric(snapshot.weeklyPoints)}</dd></div>
        </dl>
        <p className="jiuyou-guild-snapshot__notice">数据以该期已发布的九幽活动快照为准。</p>
      </section>
    </main>
  )
}
