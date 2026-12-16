import { uiColor, deltaSign, formatDelta, formatValue, historyDelta, ratio, type ComparisonView } from './model'

function ComparisonChart({ view, focusId }: { view: ComparisonView; focusId: string }) {
  const { players, ranks } = view.stats
  // 属性过多时雷达标签会互相重叠，改用相对条图展示同样精确的数值。
  if (view.attrs.length < 3 || view.attrs.length > 12) return <div className="pc-small-chart" role="img" aria-label="属性相对条图，精确数值见下表">
    {ranks.map((row) => <div className="pc-bar-row" key={row.attr.key}><strong>{row.attr.name}</strong><div>
      {players.map((player) => player.values[row.attr.key] == null ? <div className="pc-missing-bar" key={player.id}>—</div>
        : <div className={`pc-bar-track ${focusId === player.id ? '' : 'pc-dim'}`} key={player.id} title={player.name}>
          <span style={{ width: `${ratio(player.values[row.attr.key], row.max) * 100}%`, background: uiColor(player.colorIndex) }} />
        </div>)}
    </div></div>)}
  </div>
  const point = (index: number, scale: number): [number, number] => {
    const angle = -Math.PI / 2 + index * 2 * Math.PI / view.attrs.length
    return [180 + Math.cos(angle) * 118 * scale, 160 + Math.sin(angle) * 118 * scale]
  }
  const pointString = (points: [number, number][]) => points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  const drawingOrder = [...players.filter((player) => player.id !== focusId), ...players.filter((player) => player.id === focusId)]
  return <div className="pc-radar"><svg viewBox="0 0 360 330" role="img" aria-label={`${view.attrs.length}项属性雷达图；缺失项不补零`}>
    {[1, .75, .5, .25].map((scale) => <polygon key={scale} points={pointString(view.attrs.map((_, index) => point(index, scale)))} fill={scale === 1 ? 'var(--bg-s2)' : 'none'} stroke="var(--border)" />)}
    {view.attrs.map((attr, index) => {
      const [x, y] = point(index, 1), [tx, ty] = point(index, 1.22)
      return <g key={attr.key}><line x1="180" y1="160" x2={x} y2={y} stroke="var(--border)" />
        <text x={tx} y={ty + 5} textAnchor="middle" fill="var(--fg-secondary)" fontSize="13">{attr.name}</text></g>
    })}
    {drawingOrder.map((player) => {
      const points = ranks.map((row, index) => player.values[row.attr.key] == null ? null : point(index, ratio(player.values[row.attr.key], row.max)))
      const known = points.filter((p): p is [number, number] => p != null)
      const path = points.map((current, index) => {
        const previous = points[(index + points.length - 1) % points.length]
        return current && previous ? `M ${pointString([previous])} L ${pointString([current])}` : ''
      }).join(' ')
      return <g className="pc-radar-series" key={player.id} opacity={player.id === focusId ? 1 : .28} style={{ color: uiColor(player.colorIndex) }}>
        {known.length === view.attrs.length ? <polygon points={pointString(known)} fill="currentColor" fillOpacity=".13" stroke="currentColor" strokeWidth="2" />
          : <path d={path} fill="none" stroke="currentColor" strokeWidth="2" />}
        {known.map(([x, y], index) => <circle key={index} cx={x} cy={y} r="3" fill="currentColor" />)}
      </g>
    })}
  </svg></div>
}

export function ComparisonPanel({ view, focusId, onFocus }: { view: ComparisonView; focusId: string; onFocus: (id: string) => void }) {
  const { players, ranks, wins } = view.stats
  return <section className="pc-panel pc-comparison" aria-label="玩家属性综合对比">
    <div className="pc-legend" role="group" aria-label="高亮对比玩家">
      {players.map((player) => <button type="button" key={player.id} onClick={() => onFocus(player.id)} aria-pressed={focusId === player.id}>
        <i style={{ background: uiColor(player.colorIndex) }} aria-hidden="true" />
        <span>{player.name}</span>{!view.historyPair && <small>领先 {wins[player.id]} 项</small>}
      </button>)}
    </div>
    <ComparisonChart view={view} focusId={focusId} />
    <div className="pc-table-scroll" role="region" aria-label="属性数值对比" tabIndex={0}>
      <table className="pc-table"><thead><tr><th scope="col">属性</th>
        {players.map((player) => <th scope="col" key={player.id}><button type="button" aria-pressed={focusId === player.id} onClick={() => onFocus(player.id)}>{player.name}</button></th>)}
        {view.historyPair && <th scope="col">变化 B − A</th>}
      </tr></thead><tbody>{ranks.map((row) => <tr key={row.attr.key}><th scope="row">{row.attr.name}</th>
        {players.map((player) => {
          const value = player.values[row.attr.key], winner = !view.historyPair && row.winnerIds.includes(player.id)
          return <td key={player.id} className={focusId === player.id ? 'pc-cell-focus' : 'pc-cell-dim'} style={{ color: uiColor(player.colorIndex) }}>
            <span>{formatValue(value, row.attr)}{winner && <span className="pc-star" aria-label="本项最高（含并列）"> ★</span>}</span>
            {!view.historyPair && value != null && <span className="pc-cell-meter" aria-hidden="true"><i style={{ width: `${ratio(value, row.max) * 100}%`, background: uiColor(player.colorIndex) }} /></span>}
          </td>
        })}
        {view.historyPair && <td className={`pc-delta pc-delta-${deltaSign(historyDelta(view.historyPair, row.attr))}`}>{formatDelta(historyDelta(view.historyPair, row.attr), row.attr)}</td>}
      </tr>)}</tbody>{!view.historyPair && <tfoot><tr><th scope="row">领先项数</th>{players.map((player) => <td key={player.id}>{wins[player.id]} / {view.attrs.length}</td>)}</tr></tfoot>}</table>
    </div>
  </section>
}
