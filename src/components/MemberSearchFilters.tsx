import { useEffect, useRef, useState } from 'react'
import { ListPlus, Plus, X } from 'lucide-react'
import { fetchLocalSearch, fetchPlayerServerOptions, resolvePlayerServerBatchRequest } from '../localData/client'
import { MEMBER_FILTER_FIELDS, MEMBER_FILTER_OPS, type MemberFilterCondition, type MemberSearchFilters as Filters } from '../localData/memberSearchFilters'
import type { PlayerServer, PlayerServerBatchResult } from '../localData/playerServers'
import { MemberFilterSelect } from './MemberFilterSelect'

export function MemberSearchFilters({ value, onChange }: { value: Filters; onChange: (value: Filters) => void }) {
  const [serverQuery, setServerQuery] = useState('')
  const [options, setOptions] = useState<PlayerServer[]>([])
  const [known, setKnown] = useState<PlayerServer[]>([])
  const [guildQuery, setGuildQuery] = useState('')
  const [guilds, setGuilds] = useState<{ id: string; name: string }[]>([])
  const [knownGuilds, setKnownGuilds] = useState<{ id: string; name: string }[]>([])
  const [error, setError] = useState('')
  const [batchOpen, setBatchOpen] = useState(false)
  const [batchText, setBatchText] = useState('')
  const [batchPending, setBatchPending] = useState(false)
  const [batchError, setBatchError] = useState('')
  const [batchReport, setBatchReport] = useState<(PlayerServerBatchResult & { added: number; skipped: number }) | null>(null)
  const latest = useRef(value)
  latest.current = value
  const batchVersion = useRef(0)
  useEffect(() => () => { batchVersion.current++ }, [])
  async function addBatch() {
    const version = ++batchVersion.current
    setBatchPending(true); setBatchError(''); setBatchReport(null)
    try {
      const result = await resolvePlayerServerBatchRequest(batchText)
      if (version !== batchVersion.current) return
      const previous = latest.current.servers || []
      const combined = [...new Set([...previous, ...result.servers.map(row => row.id)])]
      if (combined.length > 200) { setBatchError('最多选择200个区服，请先移除部分已选区服'); return }
      const added = combined.length - previous.length
      setKnown(old => [...new Map([...old, ...result.servers].map(row => [row.id, row])).values()])
      onChange({ ...latest.current, servers: combined })
      setBatchReport({ ...result, added, skipped: result.duplicateCount + result.servers.length - added })
      setBatchText(result.unresolved.map(row => row.input).join('\n'))
    } catch (reason) {
      if (version === batchVersion.current) setBatchError(reason instanceof Error ? reason.message : '批量识别失败')
    } finally { if (version === batchVersion.current) setBatchPending(false) }
  }
  const serverIds = JSON.stringify(value.servers || [])
  useEffect(() => {
    let cancelled = false
    const timer = setTimeout(() => {
      fetchPlayerServerOptions(serverQuery, JSON.parse(serverIds)).then(result => {
        if (cancelled) return
        setOptions(result.servers)
        setKnown(old => [...new Map([...old, ...result.servers, ...(result.selectedServers || [])].map(row => [row.id, row])).values()])
        setError('')
      }).catch(() => { if (!cancelled) setError('区服选项加载失败，请重新输入') })
    }, 250)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [serverQuery, serverIds])
  useEffect(() => {
    let cancelled = false
    if (!guildQuery.trim()) { setGuilds([]); return }
    const timer = setTimeout(() => {
      fetchLocalSearch(guildQuery, 'alliances', 50, undefined, 0, { selection: true }).then(result => {
        if (cancelled) return
        const rows = result.alliances.map(row => ({ id: row.unionId, name: row.name }))
        setGuilds(rows)
        setKnownGuilds(old => [...new Map([...old, ...rows].map(row => [row.id, row])).values()])
      }).catch(() => { if (!cancelled) setError('妖盟选项加载失败，请重新输入') })
    }, 250)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [guildQuery])
  const updateCondition = (index: number, patch: Partial<MemberFilterCondition>) => onChange({ ...value,
    conditions: (value.conditions || []).map((condition, i) => i === index ? { ...condition, ...patch } : condition) })
  return <div className="member-search-filters">
    <div className="member-search-selectors">
      <div className="member-search-selector">
        <label htmlFor="server-search">区服（多选）</label>
        <input id="server-search" value={serverQuery} onChange={e => setServerQuery(e.target.value)} placeholder="蓬莱山1服" autoComplete="off" />
        <button type="button" className="btn btn-sm member-batch-toggle" aria-expanded={batchOpen} onClick={() => setBatchOpen(open => !open)}><ListPlus size={16} />批量添加区服</button>
        {batchOpen && <div className="member-server-batch">
          <textarea aria-label="批量区服列表" value={batchText} disabled={batchPending} maxLength={2000} rows={3} placeholder="蓬莱山1服 蓬莱山2服" onChange={event => { setBatchText(event.target.value); setBatchError(''); setBatchReport(null) }} />
          <button className="btn btn-sm" type="button" disabled={batchPending || !batchText.trim()} onClick={addBatch}><Plus size={16} />{batchPending ? '识别中…' : '识别并添加'}</button>
          {batchError && <div role="alert" className="error">{batchError}</div>}
          {batchReport && <div role="status" className="member-batch-report">
            <span>已添加 {batchReport.added} 个区服{batchReport.skipped ? `，重复 ${batchReport.skipped} 项已跳过` : ''}</span>
            {batchReport.unresolved.length > 0 && <ul>{batchReport.unresolved.map((row, index) => <li key={index}>{row.input}：{row.reason}</li>)}</ul>}
          </div>}
        </div>}
        <div className="member-search-selected">
          {(value.servers || []).map(id => <span key={id}>{known.find(row => row.id === id)?.label || '区服待确认'}<button type="button" title="移除区服" aria-label={`移除区服 ${id}`} onClick={() => onChange({ ...value, servers: value.servers!.filter(item => item !== id) })}><X size={14} /></button></span>)}
        </div>
        {serverQuery && <div className="member-search-options">
          {options.map(row => <label key={row.id}><input type="checkbox" checked={value.servers?.includes(row.id) || false} onChange={e => onChange({ ...value, servers: e.target.checked ? [...(value.servers || []), row.id] : value.servers?.filter(id => id !== row.id) })} />{row.label}</label>)}
          {!options.length && <span className="muted">无匹配区服</span>}
        </div>}
      </div>
      <div className="member-search-selector">
        <label htmlFor="guild-search">妖盟（多选）</label>
        <input id="guild-search" value={guildQuery} onChange={e => setGuildQuery(e.target.value)} placeholder="妖盟名称或编号" autoComplete="off" />
        <div className="member-search-selected">{(value.unions || []).map(id => <span key={id}>{knownGuilds.find(row => row.id === id)?.name || id}<button type="button" title="移除妖盟" aria-label={`移除妖盟 ${id}`} onClick={() => onChange({ ...value, unions: value.unions!.filter(item => item !== id) })}><X size={14} /></button></span>)}</div>
        {guildQuery && <div className="member-search-options">{guilds.map(row => <label key={row.id}><input type="checkbox" checked={value.unions?.includes(row.id) || false} onChange={e => onChange({ ...value, unions: e.target.checked ? [...(value.unions || []), row.id] : value.unions?.filter(id => id !== row.id) })} />{row.name}</label>)}{!guilds.length && <span className="muted">无匹配妖盟</span>}</div>}
      </div>
    </div>
    {error && <div role="alert" className="error">{error}</div>}
    <div className="member-search-conditions">
      {(value.conditions || []).map((condition, index) => <div className="member-search-condition" key={index}>
        <MemberFilterSelect label={`条件${index + 1}字段`} value={condition.field} options={MEMBER_FILTER_FIELDS} onChange={field => updateCondition(index, { field: field as MemberFilterCondition['field'] })} />
        <MemberFilterSelect label={`条件${index + 1}比较方式`} value={condition.op} options={MEMBER_FILTER_OPS} onChange={op => updateCondition(index, { op: op as MemberFilterCondition['op'] })} />
        <div className="member-search-values"><input aria-label={`条件${index + 1}数值`} inputMode="decimal" value={condition.value} onChange={e => updateCondition(index, { value: e.target.value })} placeholder="数值" />
          {condition.op === 'between' && <><span>至</span><input aria-label={`条件${index + 1}上限`} inputMode="decimal" value={condition.max || ''} onChange={e => updateCondition(index, { max: e.target.value })} placeholder="上限" /></>}
          <span>{MEMBER_FILTER_FIELDS.find(field => field.value === condition.field)?.unit}</span></div>
        <button className="member-search-icon" type="button" title="删除条件" aria-label={`删除条件${index + 1}`} onClick={() => onChange({ ...value, conditions: value.conditions?.filter((_, i) => i !== index) })}><X size={17} /></button>
      </div>)}
    </div>
    <button type="button" className="btn btn-sm" disabled={(value.conditions?.length || 0) >= 16} onClick={() => onChange({ ...value, conditions: [...(value.conditions || []), { field: 'power', op: 'gt', value: '' }] })}><Plus size={16} />添加条件</button>
  </div>
}
