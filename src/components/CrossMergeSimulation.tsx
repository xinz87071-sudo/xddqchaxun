import { useEffect, useMemo, useRef, useState } from 'react'
import { Pencil, X } from 'lucide-react'
import { parseSimulationLine, simulationLimit, simulationRate, type SimulationAnalysis, type SimulationRoster } from '../../shared/mergeSimulation'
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
  const [lineInput, setLineInput] = useState('')
  const [beforeEdit, setBeforeEdit] = useState<string | null>(null)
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
  const guildSet = new Set(guilds)
  const inScope = (unionId: string, side: number) => guildSet.size ? guildSet.has(unionId) : scope === 'both' || side === scope
  const pool = players.filter(m => inScope(m.unionId, m.side))
  const listed = board.filter(row => inScope(row.guild.unionId, row.side))
    .reduce((count,row) => count + row.guild.memberCount, 0)
  const chosen = new Set(manual)
  const team = manual ? pool.filter(m => chosen.has(m.id)) : pool.slice(0, validTop ? +top : 0)
  const ids = team.map(m => m.id)
  const key = [...ids].sort().join(',')
  const analysis = roster.analysis ?? (paid?.key === key ? paid.data : undefined)
  const editable = Boolean(analysis?.allowCustomLine && pair.sides.every(side => side.size === 32))
  const merged = Boolean((analysis?.forecast || editable) && forecast)
  const customLine = editable ? parseSimulationLine(lineInput) : undefined
  const invalidLine = Boolean(lineInput.trim() && !customLine)
  const systemLine = analysis?.supremeLine ? formatPower(analysis.supremeLine) : ''
  function finishEdit(cancel = false) {
    if (beforeEdit === null) return
    if (cancel || invalidLine) setLineInput(beforeEdit)
    else setLineInput(customLine ? String(Number(lineInput)) : '')
    setBeforeEdit(null)
  }
  const summary = simulationSummary(team, analysis, merged, customLine)
  const aCount = team.filter(m => !m.side).length
  const rateFor = (m: typeof players[number]) => simulationRate(analysis?.values[m.id], m.power, merged, customLine)
  function filterGuilds(keys: string[]) {
    if (keys.length === guilds.length && keys.every(key => guildSet.has(key))) return
    setGuilds(keys)
    select(null)
  }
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
          disabled={busy} aria-pressed={!guilds.length && !manual && scope === side} onClick={() => { setScope(side); setGuilds([]); select(null) }}>
          {side === 'both' ? '双位面合榜' : (side === initialSide ? '当前 ' : '对面 ') + (side ? 'B' : 'A')}
        </button>)}
      </div>
      <label>战力前 <input type="number" min="1" max={simulationLimit} value={top} disabled={busy}
        aria-label="按战力选取人数" aria-invalid={!validTop} onChange={e => { setTop(e.target.value); select(null) }} /> 人</label>
    </div>
    {!validTop && !manual && <p role="alert">请输入 1–{simulationLimit} 的整数。</p>}
    <div className="ms-pick">
      <FilterPopover label="按妖盟选人" emptyLabel="可多选" disabled={busy} options={options} selectedKeys={guilds}
        onApply={filterGuilds} />
      <button className="ms-link" type="button" disabled={busy || !pool.length} onClick={() => setPicking(true)}>点名微调</button>
      <button className="ms-link" type="button" disabled={busy || !team.length} onClick={() => select([])}>清空阵容</button>
    </div>
    {guilds.length > 0 && <div className="ms-guilds">
      <span>仅限</span>
      <div>{board.filter(row => guildSet.has(row.guild.unionId)).map(({guild,side}) =>
        <span key={guild.unionId}><i data-side={side}>{side ? 'B' : 'A'}</i>{guild.name}</span>)}</div>
      <button type="button" className="ms-link" disabled={busy} onClick={() => filterGuilds([])}>清除筛选</button>
    </div>}
    {picking && <NamedMemberDialog title={guilds.length ? '已选 ' + guilds.length + ' 个妖盟' : '当前排名范围'} action="点名" maximum={simulationLimit}
      detail="勾选加入阵容，再点一次移除。"
      members={pool.map(m => ({ ...m, rate: rateFor(m), peer: m.side !== initialSide }))}
      selectedIds={ids} onChange={select} onClose={() => setPicking(false)} />}

    {!manual && validTop && (pool.length < +top || pool.length < listed) && <p role="status">
      该范围已收录 {pool.length}{listed > pool.length && '/' + listed} 人，按已收录成员排名。
    </p>}
    {!team.length ? <div className="ms-feedback" role="status">
      {manual ? '阵容已清空，可点名选人。' : '暂无入选成员。'}
      {manual && validTop && pool.length > 0 && <button disabled={busy} className="ms-link" type="button"
        onClick={() => select(null)}>恢复战力前 {top} 人</button>}
    </div> : <>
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
          {(analysis.forecast || editable) && <div className="ms-switch" role="group" aria-label="评级口径">
            <button type="button" aria-pressed={!merged} onClick={() => { finishEdit(); setForecast(false) }}>本月实采</button>
            <button type="button" aria-pressed={merged} onClick={() => setForecast(true)}>合区预估</button>
          </div>}
        </div>
        {merged && editable && <>
          <div className="ms-line">
            <span>64 合区至尊线</span>
            {beforeEdit === null ? <>
              <button className="ms-line-value" type="button" onClick={() => setBeforeEdit(lineInput)} title="修改至尊线">
                {customLine ? lineInput + '万亿' : systemLine || '点击设置'}<Pencil size={13} aria-hidden="true" />
              </button>
              {customLine ? <button className="ms-link" type="button" aria-label="恢复默认" onClick={() => setLineInput('')}>
                {systemLine ? '恢复 ' + systemLine : '清除'}
              </button> : systemLine && <span className="ms-line-hint">系统预估</span>}
            </> : <>
              <label className="ms-line-editor">
                <input autoFocus aria-label="64 合区至尊线（万亿）" inputMode="decimal" value={lineInput}
                  placeholder={systemLine.endsWith('万亿') ? systemLine.slice(0,-2) : '请输入'} aria-invalid={invalidLine}
                  onFocus={e => e.currentTarget.select()} onChange={e => setLineInput(e.target.value)}
                  onBlur={() => finishEdit()} onKeyDown={e => {
                    if (e.key !== 'Enter' && e.key !== 'Escape') return
                    e.preventDefault()
                    e.stopPropagation()
                    finishEdit(e.key === 'Escape')
                  }} />万亿
              </label>
              <button type="button" className="ms-link" onMouseDown={e => e.preventDefault()}
                onClick={() => finishEdit()}>{invalidLine ? '取消' : '完成'}</button>
            </>}
          </div>
          {invalidLine && <p role="alert" className="ms-line-error">请输入大于 0 的数，最多两位小数。</p>}
          {!systemLine && !customLine && !invalidLine && <p>暂无系统预估，输入至尊线后即可查看评级。</p>}
        </>}
        <div className="ms-grades" aria-label="评级分布">
          {[4,3,2,1,0].map(n => <span className={'badge badge-' + rateTone(n)} key={n}>{rateLabel(n)} {summary.grades[n]}</span>)}
          {summary.unknown > 0 && <span>未定 {summary.unknown}</span>}
        </div>
        {merged && (analysis.forecast || customLine) && <p>{analysis.missingMembers ? `缺 ${analysis.missingMembers} 人，按已核实成员估算。` : '按两个位面当前战力重新排名，不计未来增长。'}{!editable && analysis.supremeLine && '预计至尊线 ' + formatPower(analysis.supremeLine)}</p>}
      </>}
      <div className="ms-roster" aria-label="模拟妖盟成员">
        <div className="ms-heading"><strong>阵容 · {team.length} 人</strong>
          {manual && validTop && <button disabled={busy} className="ms-link" type="button" onClick={() => select(null)}>恢复战力前 {top} 人</button>}
        </div>
        {team.map((m, i) => <div className="ms-member" key={m.id}>
          <span>{i + 1}</span><i data-side={m.side}>{m.side ? 'B' : 'A'}</i>
          <div><RatedMemberName member={{ name: m.name, rate: rateFor(m) }} />
            <small>{m.unionName} · {m.serverLabel}</small></div>
          <span>{formatPower(m.power)}</span>
          <button type="button" disabled={busy} aria-label={'移除 ' + m.name + ' · ' + m.unionName}
            onClick={() => select(ids.filter(id => id !== m.id))}><X size={15} /></button>
        </div>)}
      </div>
    </>}
  </>
}
