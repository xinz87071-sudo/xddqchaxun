import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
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

  return <div className="pc-filter-control" ref={panelRef}>
    <button type="button" className="pc-filter-trigger" aria-label={label} aria-expanded={open} disabled={disabled} onClick={() => { setDraft(selectedKeys); setOpen(true) }}>
      <span>{label}</span><strong>{summary}</strong>
    </button>
    {open && !disabled && <div className="pc-filter-popover" onKeyDown={e => { if (e.key === 'Escape') setOpen(false) }} role="dialog" aria-label={`${label}面板`}>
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
