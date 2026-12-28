import { useEffect, useRef, useState } from 'react'
import { Link2, X } from 'lucide-react'
import { Link } from '../router'
import { ownedAlliancePath } from '../pages/crossServersViewModel'
import { formatPower } from '../utils/format'
import { CrossMergeSimulation } from './CrossMergeSimulation'
import { mergeBoard, type MergePreview } from './mergeSimulationModel'
import './CrossMergePreview.css'

export function CrossMergePreview({ pair, close, initialRegionId, canSimulate = false }: {
  pair: MergePreview; close: () => void; initialRegionId?: number; canSimulate?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [tab, setTab] = useState<'initial' | 'board' | 'simulation'>('initial')
  const simulating = canSimulate && tab === 'simulation'
  useEffect(() => {
    const dialog = ref.current!
    if (dialog.showModal) dialog.showModal()
    else dialog.setAttribute('open','')
    return () => dialog.close?.()
  },[])
  const board = mergeBoard(pair)
  return <dialog className="merge-board" ref={ref} aria-labelledby="merge-board-title"
    onCancel={e => { if (e.target===e.currentTarget) close() }} onClick={e => { if (e.target===e.currentTarget) close() }}>
    <section>
      <header><h2 id="merge-board-title">{pair.label}{!canSimulate && ' · 妖盟战力榜'}</h2>
        <button type="button" aria-label="关闭合区预览" onClick={close}><X size={20}/></button>
      </header>
      <div className="merge-sides">
        {pair.sides.map((r,i) => <span key={r.id}>
          {i===1 && <Link2 size={15} aria-hidden="true"/>}<i data-side={i}>{i ? 'B':'A'}</i>{r.label}
        </span>)}
      </div>
      {canSimulate && <div className="merge-tabs" role="group" aria-label="合区预览内容">
        <button type="button" aria-pressed={!simulating} onClick={() => { if (simulating) setTab('board') }}>妖盟战力榜</button>
        <button type="button" aria-pressed={simulating} onClick={() => setTab('simulation')}>模拟妖盟</button>
      </div>}
      {canSimulate && tab !== 'initial' && <div className="merge-simulation" hidden={!simulating}>
        <CrossMergeSimulation pair={pair} initialSide={initialRegionId === pair.sides[1].id ? 1 : 0} />
      </div>}
      <ol className="merge-ranking" hidden={simulating}>{board.map(({guild,side}, i) => <li key={guild.unionId}>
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
