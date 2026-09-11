import { useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'

export function MemberFilterSelect({ label, value, options, onChange }: {
  label: string
  value: string
  options: readonly { value: string; label: string }[]
  onChange: (value: string) => void
}) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const items = useRef<(HTMLButtonElement | null)[]>([])
  const [open, setOpen] = useState(false)
  const selectedIndex = Math.max(0, options.findIndex(option => option.value === value))
  useEffect(() => {
    if (!open) return
    items.current[selectedIndex]?.focus()
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open, selectedIndex])
  function close() { setOpen(false); trigger.current?.focus() }
  return <div ref={root} className="jiuyou-filter-field member-filter-select" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false)
  }}>
    <button ref={trigger} type="button" className="jiuyou-filter-trigger" aria-label={label}
      aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => setOpen(current => !current)} onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true) }
        if (event.key === 'Escape') close()
      }}>
      <span>{options[selectedIndex]?.label}</span><ChevronDown size={16} aria-hidden="true" />
    </button>
    {open && <div id={id} role="listbox" aria-label={label} className="jiuyou-filter-menu">
      {options.map((option, index) => <button key={option.value} type="button" role="option"
        ref={node => { items.current[index] = node }} aria-selected={option.value === value}
        className={option.value === value ? 'is-selected' : undefined}
        onClick={() => { onChange(option.value); close() }} onKeyDown={event => {
          const key = event.key
          if (key === 'Escape') { event.preventDefault(); close() }
          if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) {
            event.preventDefault()
            const next = key === 'Home' ? 0 : key === 'End' ? options.length - 1 : (index + (key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
            items.current[next]?.focus()
          }
        }}><span>{option.label}</span>{option.value === value && <Check size={15} aria-hidden="true" />}</button>)}
    </div>}
  </div>
}
