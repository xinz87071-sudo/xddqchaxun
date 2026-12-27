import { useMemo, useState } from 'react'
import { X } from 'lucide-react'
import type { PlannerRosterMember } from '../../shared/alliancePlanner'
import { FilterPopover, GuildMemberDialog } from '../components/GuildMemberPicker'
import { comparePower, formatPower, rateLabel, rateTone } from '../utils/format'

const batchSize = 100
export const maxRecruits = 200

export function PlannerMemberName({ member }: { member: PlannerRosterMember }) {
  return <span className="ap-member-name">
    <strong>{member.name || '未命名成员'}</strong>
    <span className={`badge badge-${rateTone(member.rate)}`}>{rateLabel(member.rate)}</span>
  </span>
}

function groupCandidates(members: PlannerRosterMember[]) {
  const guilds = new Map<string, { key: string; name: string; region: string; count: number; power: bigint }>()
  for (const member of members) {
    const guild = guilds.get(member.unionId) ?? {
      key: member.unionId, name: member.unionName, region: member.regionLabel, count: 0, power: 0n,
    }
    guild.count++
    guild.power += BigInt(member.power)
    guilds.set(member.unionId, guild)
  }
  return [...guilds.values()]
    .sort((a, b) => a.power === b.power ? a.name.localeCompare(b.name, 'zh-CN') : a.power > b.power ? -1 : 1)
    .map(g => ({ key: g.key, name: g.name, region: g.region, detail: `${g.region} · ${g.count} 个成员` }))
}

export function PlannerRecruitPicker({ members, selectedIds, onChange, disabled }: {
  members: PlannerRosterMember[]
  selectedIds: string[]
  onChange: (ids: string[]) => void
  disabled: boolean
}) {
  const candidates = useMemo(() => members.filter(m => !m.own), [members])
  const options = useMemo(() => groupCandidates(candidates), [candidates])
  const selected = new Set(selectedIds)
  const recruits = candidates.filter(m => selected.has(m.id))
  const [guildKeys, setGuildKeys] = useState(() => [...new Set(recruits.map(m => m.unionId))])
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [limit, setLimit] = useState(batchSize)
  const guilds = options.filter(g => guildKeys.includes(g.key))
  const inScope = useMemo(() => {
    const keys = new Set(guildKeys)
    return candidates.filter(m => keys.has(m.unionId)).sort((a, b) => comparePower(b.power, a.power))
  }, [candidates, guildKeys])
  const needle = filter.trim().toLocaleLowerCase()
  const visible = inScope.filter(m => !needle || `${m.name} ${m.serverLabel} ${m.unionName}`.toLocaleLowerCase().includes(needle))
  const remove = (id: string) => onChange(selectedIds.filter(value => value !== id))
  const showMembers = () => { setFilter(''); setLimit(batchSize); setOpen(true) }
  const applyGuilds = (keys: string[]) => {
    setGuildKeys(keys)
    // Only a confirmed change of scope can remove recruits. Text searches never do.
    const retained = new Set(recruits.filter(m => keys.includes(m.unionId)).map(m => m.id))
    onChange(selectedIds.filter(id => retained.has(id)))
    if (keys.length) showMembers()
  }

  if (!options.length) return <p className="ap-note">{members.length ? '当前跨服没有其他可选妖盟。' : '成员数据预检通过后可选人。'}</p>
  return <div className="ap-recruit">
    <FilterPopover label="按妖盟筛选" emptyLabel="未选择" disabled={disabled} options={options} selectedKeys={guildKeys} onApply={applyGuilds} />
    <div className="ap-recruit-summary">
      <span>已点名 {recruits.length} 人</span>
      {guilds.length > 0 && <button type="button" className="btn btn-ghost btn-sm" onClick={showMembers}>继续选人</button>}
    </div>
    {recruits.length > 0 && <div className="ap-recruits" aria-label="已点名成员">
      {recruits.map(m => <button key={m.id} type="button" aria-label={`移除 ${m.name} · ${m.unionName}`} onClick={() => remove(m.id)}>
        <span><PlannerMemberName member={m} /><small>{m.unionName} · {formatPower(m.power)}</small></span><X size={14} />
      </button>)}
    </div>}
    {open && <GuildMemberDialog title={`已选 ${guilds.length} 个妖盟`}
      detail={guilds.map(g => `${g.name} · ${g.region}`).join('、')}
      filter={filter} onFilterChange={value => { setFilter(value); setLimit(batchSize) }} onClose={() => setOpen(false)}
      footer={<div className="ap-recruit-summary">
        <span role="status">已点名 {selectedIds.length} / {maxRecruits} 人 · 匹配 {visible.length} 人</span>
        <button type="button" className="btn btn-sm" onClick={() => setOpen(false)}>完成</button>
      </div>}>
      {visible.slice(0, limit).map(m => {
        const chosen = selected.has(m.id)
        return <button key={m.id} type="button" className="pc-member-card" aria-pressed={chosen}
          disabled={!chosen && selectedIds.length >= maxRecruits}
          onClick={() => chosen ? remove(m.id) : onChange([...selectedIds, m.id])}>
          <span><PlannerMemberName member={m} /><small>{m.serverLabel} · {m.unionName}</small></span>
          <span>{formatPower(m.power)}<small>{chosen ? '已点名 ✓' : '点名 ＋'}</small></span>
        </button>
      })}
      {!visible.length && <div className="pc-empty-mini">没有匹配成员</div>}
      {visible.length > limit && <button type="button" className="btn btn-ghost ap-recruit-more"
        onClick={() => setLimit(n => n + batchSize)}>显示更多成员</button>}
    </GuildMemberDialog>}
  </div>
}
