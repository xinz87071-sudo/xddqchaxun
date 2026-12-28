import { useEffect, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { simulationLimit, type SimulationAnalysis, type SimulationRoster } from '../../shared/mergeSimulation'
import { analyzeMergeSimulation, fetchMergeSimulation } from '../localData/client'
import { formatPower, rateLabel, rateTone } from '../utils/format'
import { FilterPopover, NamedMemberDialog, RatedMemberName } from './GuildMemberPicker'
import { mergeBoard, simulationPlayers, simulationSummary, type MergePreview } from './mergeSimulationModel'
import './CrossMergeSimulation.css'

type Props = { pair: MergePreview; initialSide: 0 | 1 }
const attributeNames = { damageBuff: '平均增伤', damageReduction: '平均减伤', strongHeal: '平均强疗', weakHeal: '平均弱疗' }
const percentages = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const errorText = (error: unknown) => error instanceof Error ? error.message : '加载失败，请稍后再试。'

export function CrossMergeSimulation({ pair, initialSide }: Props) {
  const [left, right] = pair.sides.map(side => side.id)
  const [roster, setRoster] = useState<SimulationRoster>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const reload = () => { setRoster(undefined); setError(''); setAttempt(n => n + 1) }
  useEffect(() => {
    const controller = new AbortController()
    fetchMergeSimulation(left, right, controller.signal).then(data => {
      if (!controller.signal.aborted) setRoster(data)
    }).catch(e => {
      if (!controller.signal.aborted) setError(errorText(e))
    })
    return () => controller.abort()
  }, [left, right, attempt])

  if (error || (roster && !roster.members.length)) return <div className="ms-feedback" role="status">
    {error || '两个位面暂时没有可用的在盟成员。'}
    <button className="btn btn-ghost btn-sm" type="button" onClick={reload}>重新载入名单</button>
  </div>
  if (!roster) return <p role="status">正在读取两个位面的成员…</p>
  return <SimulationTeam pair={pair} initialSide={initialSide} roster={roster} reload={reload} />
}

function SimulationTeam({ pair, initialSide, roster, reload }: Props & { roster: SimulationRoster; reload: () => void }) {
  const [scope, setScope] = useState<0 | 1 | 'both'>(initialSide)
  const [top, setTop] = useState('65')
  const [manual, setManual] = useState<string[] | null>(null)
  const [guilds, setGuilds] = useState<string[]>([])
  const [picking, setPicking] = useState(false)
  const [forecast, setForecast] = useState(false)
  const [paid, setPaid] = useState<{ key: string; data: SimulationAnalysis }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  const players = useMemo(() => simulationPlayers(pair, roster.members), [pair, roster])
  const board = useMemo(() => mergeBoard(pair), [pair])
  const options = useMemo(() => {
    const counts = new Map<string, number>()
    for (const m of players) counts.set(m.unionId, (counts.get(m.unionId) ?? 0) + 1)
    return board.flatMap(({ guild, side }) => {
      const count = counts.get(guild.unionId)
      return count ? [{ key: guild.unionId, name: guild.name, detail: (side ? 'B' : 'A') + ' 位面 · ' + count + ' 人' }] : []
    })
  }, [board, players])
  const validTop = Number.isInteger(+top) && +top >= 1 && +top <= simulationLimit
  const pool = players.filter(m => scope === 'both' || m.side === scope)
  const listed = board.filter(row => scope === 'both' || row.side === scope)
    .reduce((count,row) => count + row.guild.memberCount, 0)
  const chosen = new Set(manual)
  const team = manual ? players.filter(m => chosen.has(m.id)) : pool.slice(0, validTop ? +top : 0)
  const ids = team.map(m => m.id)
  const key = [...ids].sort().join(',')
  const analysis = roster.analysis ?? (paid?.key === key ? paid.data : undefined)
  const merged = Boolean(analysis?.forecast && forecast)
  const summary = simulationSummary(team, analysis, merged)
  const aCount = team.filter(m => !m.side).length
  const guildSet = new Set(guilds)
  const rateFor = (id: string) => merged ? analysis?.values[id]?.mergedRate : analysis?.values[id]?.rate
  function select(next: string[] | null) {
    setManual(next)
    setError('')
  }
  // The only billable action. Never post from an effect, a filter, or a tab change.
  async function analyze() {
    if (request.current || analysis || !ids.length) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError('')
    try {
      const data = await analyzeMergeSimulation(pair.sides[0].id, pair.sides[1].id, roster.version, ids, controller.signal)
      if (!controller.signal.aborted) setPaid({ key, data })
    } catch (e) {
      if (!controller.signal.aborted) setError(errorText(e))
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return <>
    <div className="ms-controls">
      <div className="ms-switch" role="group" aria-label="战力排名范围">
        {([initialSide, initialSide ? 0 : 1, 'both'] as const).map(side => <button type="button" key={side}
          disabled={busy} aria-pressed={!manual && scope === side} onClick={() => { setScope(side); select(null) }}>
          {side === 'both' ? '双位面合榜' : (side === initialSide ? '当前 ' : '对面 ') + (side ? 'B' : 'A')}
        </button>)}
      </div>
      <label>战力前 <input type="number" min="1" max={simulationLimit} value={top} disabled={busy}
        aria-label="按战力选取人数" aria-invalid={!validTop} onChange={e => { setTop(e.target.value); select(null) }} /> 人</label>
    </div>
    {!validTop && !manual && <p role="alert">请输入 1–{simulationLimit} 的整数。</p>}
    <div className="ms-pick">
      <FilterPopover label="按妖盟选人" emptyLabel="可多选" disabled={busy} options={options} selectedKeys={guilds}
        onApply={keys => { setGuilds(keys); if (keys.length) setPicking(true) }} />
      {guilds.length > 0 && <button className="ms-link" type="button" disabled={busy} onClick={() => setPicking(true)}>继续选人</button>}
      <button className="ms-link" type="button" disabled={busy || !team.length} onClick={() => select([])}>清空阵容</button>
    </div>
    {picking && <NamedMemberDialog title={'已选 ' + guilds.length + ' 个妖盟'} action="点名" maximum={simulationLimit}
      detail="勾选加入阵容，再点一次移除。其他妖盟已选成员会保留。"
      members={players.filter(m => guildSet.has(m.unionId)).map(m => ({ ...m, rate: rateFor(m.id), peer: m.side !== initialSide }))}
      selectedIds={ids} onChange={select} onClose={() => setPicking(false)} />}

    {!manual && validTop && (pool.length < +top || pool.length < listed) && <p role="status">
      该范围已收录 {pool.length}{listed > pool.length && '/' + listed} 人，按已收录成员排名。
    </p>}
    {!team.length ? <p role="status">请选择妖盟点名，或按战力选取成员。</p> : <>
      <div className="ms-heading">
        <strong>{manual ? '自选阵容' : '战力前 ' + team.length + ' 人'}</strong>
        <span>A {aCount} 人 · B {team.length - aCount} 人</span>
        <time>{roster.day}</time>
      </div>
      {!analysis ? <div className="ms-feedback">
        <button type="button" className="btn btn-sm" disabled={busy} onClick={analyze}>
          {busy ? '计算中…' : '查看模拟结果 · 1 积分'}
        </button>
        <span>同一阵容 5 分钟内重复查看免扣</span>
        {error && <span role="alert">{error} <button type="button" className="ms-link" onClick={reload}>重新载入名单</button></span>}
      </div> : <>
        <dl className="ms-metrics" aria-label="模拟妖盟属性">
          <div><dt>总战力</dt><dd>{formatPower(summary.total)}</dd></div>
          <div><dt>人均战力</dt><dd>{formatPower(summary.average)}</dd></div>
          {summary.averages.map(item => <div key={item.key}>
            <dt>{attributeNames[item.key]}</dt>
            <dd>{item.mean == null ? '—' : percentages.format(item.mean) + '%'}</dd>
            {item.count < team.length && <small>{item.count}/{team.length} 人有数据</small>}
          </div>)}
        </dl>
        <div className="ms-grade-heading">
          <strong>成员评级</strong>
          {analysis.forecast && <div className="ms-switch" role="group" aria-label="评级口径">
            <button type="button" aria-pressed={!merged} onClick={() => setForecast(false)}>本月实采</button>
            <button type="button" aria-pressed={merged} onClick={() => setForecast(true)}>合区预估</button>
          </div>}
        </div>
        <div className="ms-grades" aria-label="评级分布">
          {[4,3,2,1,0].map(n => <span className={'badge badge-' + rateTone(n)} key={n}>{rateLabel(n)} {summary.grades[n]}</span>)}
          {summary.unknown > 0 && <span>未定 {summary.unknown}</span>}
        </div>
        {merged && <p>{analysis.missingMembers ? `缺 ${analysis.missingMembers} 人，按双位面已核实成员估算。` : '按两个位面当前战力重新排名，不计未来增长。'}{analysis.supremeLine && '预计至尊线 ' + formatPower(analysis.supremeLine)}</p>}
        {!analysis.forecast && <p>合区参考数据不足，仅显示本月实采评级。</p>}
      </>}
      <div className="ms-roster" aria-label="模拟妖盟成员">
        <div className="ms-heading"><strong>阵容 · {team.length} 人</strong>
          {manual && validTop && <button disabled={busy} className="ms-link" type="button" onClick={() => select(null)}>恢复战力前 {top} 人</button>}
        </div>
        {team.map((m, i) => <div className="ms-member" key={m.id}>
          <span>{i + 1}</span><i data-side={m.side}>{m.side ? 'B' : 'A'}</i>
          <div><RatedMemberName member={{ name: m.name, rate: rateFor(m.id) }} />
            <small>{m.unionName} · {m.serverLabel}</small></div>
          <span>{formatPower(m.power)}</span>
          <button type="button" disabled={busy} aria-label={'移除 ' + m.name + ' · ' + m.unionName}
            onClick={() => select(ids.filter(id => id !== m.id))}><X size={15} /></button>
        </div>)}
      </div>
    </>}
  </>
}
