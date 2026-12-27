import { useEffect, useRef } from 'react'
import { Link2, X } from 'lucide-react'
import { Link } from '../router'
import type { OwnedCrossRegion } from '../localData/ownedCrossRegions'
import { ownedAlliancePath } from '../pages/crossServersViewModel'
import { comparePower, formatPower } from '../utils/format'
import './CrossMergePreview.css'

export type MergePreview = { label: string; sides: [OwnedCrossRegion, OwnedCrossRegion] }

// Use the complete, already permission-filtered response, never the search results.
export function mergePreviews(rows: OwnedCrossRegion[]) {
  const pairs = new Map<number, MergePreview>()
  const byId = new Map(rows.map(r => [r.id,r]))
  const counts = new Map<number,number>()
  for (const row of rows) {
    if (!row.nextRegionId || pairs.has(row.id) || !row.size) continue
    const other = byId.get(row.nextRegionId)
    if (!other || other===row || other.nextRegionId !== row.id || other.size !== row.size) continue
    const number = (counts.get(row.size) ?? 0) + 1
    counts.set(row.size,number)
    const pair: MergePreview = { label: row.size * 2 + '合预览 · ' + String(number).padStart(2,'0'), sides:[row,other] }
    pairs.set(row.id,pair)
    pairs.set(other.id,pair)
  }
  return pairs
}

export function mergeBoard(pair: MergePreview) {
  const sorted = pair.sides.flatMap((r,i) => r.alliances.map(g => ({guild:g,side:i})))
    .sort((a,b) => comparePower(b.guild.totalPower,a.guild.totalPower) || a.guild.unionId.localeCompare(b.guild.unionId))
  const seen = new Set<string>()
  return sorted.filter(({guild}) => {
    if (seen.has(guild.unionId)) return false
    seen.add(guild.unionId)
    return true
  })
}

export function CrossMergePreview({ pair, close }: {pair:MergePreview; close:()=>void}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    if (dialog.showModal) dialog.showModal()
    else dialog.setAttribute('open','')
    return () => dialog.close?.()
  },[])
  const board = mergeBoard(pair)
  return <dialog className="merge-board" ref={ref} aria-labelledby="merge-board-title"
    onCancel={close} onClick={e => { if (e.target===e.currentTarget) close() }}>
    <section>
      <header><h2 id="merge-board-title">{pair.label} · 妖盟战力榜</h2>
        <button type="button" aria-label="关闭合区预览" onClick={close}><X size={20}/></button>
      </header>
      <div className="merge-sides">
        {pair.sides.map((r,i) => <span key={r.id}>
          {i===1 && <Link2 size={15} aria-hidden="true"/>}<i data-side={i}>{i ? 'B':'A'}</i>{r.label}
        </span>)}
      </div>
      <p>按两个位面当前战力合榜 · 共 {board.length} 个妖盟 · 仅为预测</p>
      <ol>{board.map(({guild,side}, i) => <li key={guild.unionId}>
        <Link to={ownedAlliancePath(guild)} onClick={close}>
          <span className={i<3?'merge-top':''}>{i+1}</span>
          <i data-side={side}>{side ? 'B':'A'}</i>
          <strong>{guild.name}</strong>
          <small>{guild.memberCount ? guild.memberCount+' 人':'—'}</small>
          <b>{formatPower(guild.totalPower)}</b>
        </Link>
      </li>)}</ol>
    </section>
  </dialog>
}
