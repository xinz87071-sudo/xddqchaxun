import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { formatPower, rateTone, rateLabel } from '../utils/format'
import { X } from 'lucide-react'
import './GuildMemberPicker.css'

export type FilterOption = {
  key: string
  name: string
  detail?: string
  count?: number
  color?: string
}

function toggleFilterKey(selected: string[], key: string, exclusiveKey?: string) {
  if (key === exclusiveKey) return selected.includes(key) ? [] : [key]
  const next = selected.filter((item) => item !== exclusiveKey)
  return next.includes(key) ? next.filter((item) => item !== key) : [...next, key]
}

export function FilterPopover({
  label,
  exclusiveKey,
  emptyLabel = '全部',
  disabled,
  options,
  selectedKeys,
  onApply,
}: {
  label: string
  exclusiveKey?: string
  emptyLabel?: string
  disabled?: boolean
  options: FilterOption[]
  selectedKeys: string[]
  onApply: (keys: string[]) => void
}) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(selectedKeys)
  const panelRef = useRef<HTMLDivElement>(null)
  const selectedNames = options.filter((option) => selectedKeys.includes(option.key)).map((option) => option.name)
  const summary = selectedNames.length === 0 ? '请选择' : selectedNames.length === 1 ? selectedNames[0] : `已选 ${selectedNames.length} 项`

  useEffect(() => {
    if (!open) return
    function closeOnOutside(event: MouseEvent) {
      if (panelRef.current && !panelRef.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', closeOnOutside)
    return () => document.removeEventListener('mousedown', closeOnOutside)
  }, [open])

  return <div className="pc-filter-control" ref={panelRef} onKeyDown={event => {
    if (!open || event.key !== 'Escape') return
    event.preventDefault()
    setOpen(false)
    panelRef.current?.querySelector('button')?.focus()
  }}>
    <button type="button" className="pc-filter-trigger" aria-label={label} aria-expanded={open} disabled={disabled} onClick={() => { setDraft(selectedKeys); setOpen(true) }}>
      <span>{label}</span><strong>{summary}</strong>
    </button>
    {open && !disabled && <div className="pc-filter-popover" role="dialog" aria-label={`${label}面板`}>
      <div className="pc-filter-popover-heading"><strong>{label}</strong><span>{draft.length ? `已选 ${draft.length} 项` : emptyLabel}</span></div>
      <div className="pc-filter-options" role="group" aria-label={`${label}选项`}>
        {options.map((option) => <label className="pc-filter-option" data-filter-option-key={option.key} key={option.key}>
          <input type="checkbox" checked={draft.includes(option.key)} onChange={() => setDraft((current) => toggleFilterKey(current, option.key, exclusiveKey))} />
          <span className="pc-filter-option-copy"><strong>{option.name}</strong>{option.detail && <small>{option.detail}</small>}</span>
        </label>)}
        {!options.length && <div className="pc-empty-mini">暂无可选项</div>}
      </div>
      <div className="pc-filter-actions"><button type="button" className="pc-filter-clear" onClick={() => setDraft([])}>清空</button><span /><button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>取消</button><button type="button" className="btn btn-sm" onClick={() => { onApply(draft); setOpen(false) }}>确定</button></div>
    </div>}
  </div>
}

export function GuildMemberDialog({ title, detail, busy, filter, onFilterChange, onClose, children, footer }: {
  title: string
  detail: string
  busy?: boolean
  filter: string
  onFilterChange: (value: string) => void
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
}) {
  const headingId = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = dialogRef.current!
    const previous = document.body.style.overflow
    if (dialog.showModal) dialog.showModal()
    else dialog.setAttribute('open', '')
    document.body.style.overflow = 'hidden'
    return () => {
      dialog.close?.()
      document.body.style.overflow = previous
    }
  }, [])

  return <dialog ref={dialogRef} className="pc-member-dialog" role="dialog" aria-modal="true" aria-labelledby={headingId}
    onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    <div className="pc-member-dialog-body">
      <header className="pc-member-dialog-heading">
        <div><span className="pc-muted">妖盟成员</span><h2 id={headingId}>{title}</h2><p>{detail}</p></div>
        <button type="button" className="pc-member-dialog-close" aria-label="关闭妖盟成员名单" onClick={onClose}><X size={18} /></button>
      </header>
      {busy ? <p className="pc-muted" role="status">读取中…</p> : <>
        <input type="search" aria-label="筛选妖盟成员" placeholder="筛选成员昵称" value={filter}
          onChange={event => onFilterChange(event.target.value)} maxLength={100} />
        <div className="pc-member-grid" aria-label="妖盟内成员名单">{children}</div>
        {footer}
      </>}
    </div>
  </dialog>
}

const batchSize = 100
type SelectableMember = {
  id: string; name: string; power: string; rate?: number | null
  peer?: boolean; serverLabel: string; unionName: string
}

export function RatedMemberName({ member }: { member: Pick<SelectableMember, 'name' | 'rate'> }) {
  return <span className="pc-member-name">
    <strong>{member.name || '未命名成员'}</strong>
    {member.rate != null && <span className={`badge badge-${rateTone(member.rate)}`}>{rateLabel(member.rate)}</span>}
  </span>
}

export function NamedMemberDialog({ members, selectedIds, onChange, action, title, detail, onClose, maximum = members.length }: {
  members: SelectableMember[]
  selectedIds: string[]
  onChange: (ids: string[]) => void
  maximum?: number
  action: '保护' | '点名'
  title: string
  detail: string
  onClose: () => void
}) {
  const [filter, setFilter] = useState('')
  const [limit, setLimit] = useState(batchSize)
  const selected = new Set(selectedIds)
  const needle = filter.trim().toLocaleLowerCase()
  const visible = members.filter(m => !needle || `${m.name} ${m.serverLabel} ${m.unionName}`.toLocaleLowerCase().includes(needle))
  return <GuildMemberDialog title={title} detail={detail} filter={filter} onClose={onClose}
    onFilterChange={value => { setFilter(value); setLimit(batchSize) }}
    footer={<div className="pc-recruit-summary">
      <span role="status">已{action} {selectedIds.length} / {maximum} 人 · 匹配 {visible.length} 人</span>
      <button type="button" className="btn btn-sm" onClick={onClose}>完成</button>
    </div>}>
    {visible.slice(0, limit).map(m => {
      const chosen = selected.has(m.id)
      return <button key={m.id} type="button" className="pc-member-card" aria-pressed={chosen}
        disabled={!chosen && selectedIds.length >= maximum}
        onClick={() => onChange(chosen ? selectedIds.filter(id => id !== m.id) : [...selectedIds, m.id])}>
        <span><RatedMemberName member={m} /><small>{m.peer && '对面 · '}{m.serverLabel} · {m.unionName}</small></span>
        <span>{formatPower(m.power)}<small>{chosen ? `已${action} ✓` : `${action} ＋`}</small></span>
      </button>
    })}
    {!visible.length && <div className="pc-empty-mini">没有匹配成员</div>}
    {visible.length > limit && <button type="button" className="btn btn-ghost pc-recruit-more"
      onClick={() => setLimit(n => n + batchSize)}>显示更多成员</button>}
  </GuildMemberDialog>
}
