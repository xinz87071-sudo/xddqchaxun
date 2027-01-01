import { Fragment, useEffect, useRef, useState } from 'react'
import { SlidersHorizontal } from 'lucide-react'
import type { MemberAttributeGroup } from '../utils/memberAttributes'
import './MemberAttributePicker.css'

export function MemberAttributePicker({
  groups,
  selected,
  onToggle,
}: {
  groups: readonly MemberAttributeGroup[]
  selected: ReadonlySet<string>
  onToggle: (key: string) => void
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setOpen(false)
      trigger.current?.focus()
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  return (
    <div ref={root} className="member-attribute-picker">
      <button
        ref={trigger}
        type="button"
        className="member-attribute-picker__trigger"
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen(current => !current)}
      >
        <SlidersHorizontal size={15} aria-hidden="true" />
        <span>显示属性</span>
        <span className="muted">{selected.size} 项</span>
      </button>
      {open && (
        <div className="member-attribute-picker__options" role="group" aria-label="显示属性">
          {groups.map(group => (
            <Fragment key={group.id}>
              <strong className="member-attribute-picker__group-title">{group.name}</strong>
              {group.options.map(option => (
                <label key={option.key}>
                  <input
                    type="checkbox"
                    aria-label={option.label}
                    checked={selected.has(option.key)}
                    onChange={() => onToggle(option.key)}
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </Fragment>
          ))}
        </div>
      )}
    </div>
  )
}
