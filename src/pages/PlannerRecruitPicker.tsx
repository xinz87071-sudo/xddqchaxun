import { useMemo, useState } from 'react'
import { ChevronRight, X } from 'lucide-react'
import type { PlannerRosterMember } from '../../shared/alliancePlanner'
import { FilterPopover, NamedMemberDialog, RatedMemberName } from '../components/GuildMemberPicker'
import { comparePower, formatPower } from '../utils/format'

export const maxRecruits = 200

function groupCandidates(members: PlannerRosterMember[]) {
  const guilds = new Map<string, { key: string; name: string; region: string; count: number; power: bigint }>()
  for (const member of members) {
    const guild = guilds.get(member.unionId) ?? {
      key: member.unionId, name: member.unionName, region: (member.peer ? '对面 · ' : '') + member.regionLabel, count: 0, power: 0n,
    }
    guild.count++
    guild.power += BigInt(member.power)
    guilds.set(member.unionId, guild)
  }
  return [...guilds.values()]
    .sort((a, b) => a.power === b.power ? a.name.localeCompare(b.name, 'zh-CN') : a.power > b.power ? -1 : 1)
    .map(g => ({ key: g.key, name: g.name, region: g.region, detail: `${g.region} · ${g.count} 个成员` }))
}

type SelectionProps = {
  members: PlannerRosterMember[]
  selectedIds: string[]
  onChange: (ids: string[]) => void
  disabled: boolean
}

function SelectedMembers({ members, protectedList = false, onRemove }: {
  members: PlannerRosterMember[]
  protectedList?: boolean
  onRemove: (id: string) => void
}) {
  if (!members.length) return null
  return <div className="ap-recruits" aria-label={protectedList ? '已保护成员' : '已点名成员'}>
    {members.map(m => {
      const source = protectedList ? m.serverLabel : (m.peer ? '对面 · ' : '') + m.unionName
      return <button key={m.id} type="button" aria-label={`${protectedList ? '取消保护' : '移除'} ${m.name} · ${source}`} onClick={() => onRemove(m.id)}>
        <span><RatedMemberName member={m} /><small>{source} · {formatPower(m.power)}</small></span><X size={14} />
      </button>
    })}
  </div>
}

export function PlannerProtectionPicker({ members, selectedIds, onChange, disabled }: SelectionProps) {
  const [open, setOpen] = useState(false)
  const selected = new Set(selectedIds)
  const protectedMembers = members.filter(m => selected.has(m.id))
  return <div className="ap-recruit ap-roster">
    <button type="button" className="pc-filter-trigger ap-protect-trigger" aria-haspopup="dialog" aria-expanded={open}
      disabled={disabled || !members.length} onClick={() => setOpen(true)}>
      <span>本盟成员保护</span>
      <strong>已保护 {protectedMembers.length} / {members.length} 人</strong>
      <ChevronRight size={16} aria-hidden="true" />
    </button>
    <SelectedMembers members={protectedMembers} protectedList onRemove={id => onChange(selectedIds.filter(key => key !== id))} />
    {open && !disabled && members.length > 0 && <NamedMemberDialog action="保护" title="本盟成员保护"
      detail={`${members[0].unionName} · 受保护的成员不退盟、不安排卡增长。`}
      members={members} selectedIds={selectedIds} onChange={onChange} onClose={() => setOpen(false)} />}
  </div>
}

export function PlannerRecruitPicker({ members, selectedIds, onChange, disabled }: SelectionProps) {
  const candidates = useMemo(() => members.filter(m => !m.own), [members])
  const options = useMemo(() => groupCandidates(candidates), [candidates])
  const selected = new Set(selectedIds)
  const recruits = candidates.filter(m => selected.has(m.id))
  const [guildKeys, setGuildKeys] = useState(() => [...new Set(recruits.map(m => m.unionId))])
  const [open, setOpen] = useState(false)
  const guilds = options.filter(g => guildKeys.includes(g.key))
  const inScope = useMemo(() => {
    const keys = new Set(guildKeys)
    return candidates.filter(m => keys.has(m.unionId)).sort((a, b) => comparePower(b.power, a.power))
  }, [candidates, guildKeys])
  const remove = (id: string) => onChange(selectedIds.filter(value => value !== id))
  const showMembers = () => setOpen(true)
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
    <div className="pc-recruit-summary">
      <span>已点名 {recruits.length} 人</span>
      {guilds.length > 0 && <button type="button" className="btn btn-ghost btn-sm" onClick={showMembers}>继续选人</button>}
    </div>
    <SelectedMembers members={recruits} onRemove={remove} />
    {open && !disabled && <NamedMemberDialog action="点名" maximum={maxRecruits} title={`已选 ${guilds.length} 个妖盟`}
      detail={guilds.map(g => `${g.name} · ${g.region}`).join('、')}
      members={inScope} selectedIds={selectedIds} onChange={onChange} onClose={() => setOpen(false)} />}
  </div>
}
