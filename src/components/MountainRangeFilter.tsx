import { useEffect, useRef, useState } from 'react'
import { commitMountainRangeDraft, mountainLabel, updateMountainRange } from './mountainRange'
import type { MountainRangeCatalog, MountainRangeValue } from './mountainRange'

export function MountainRangeFilter({
  heading = '山头范围',
  catalog,
  value,
  onChange,
  onReset,
  disabled = false,
}: {
  heading?: string
  catalog: MountainRangeCatalog
  value: MountainRangeValue
  onChange: (value: MountainRangeValue) => void
  onReset: () => void
  disabled?: boolean
}) {
  const [minDraft, setMinDraft] = useState(() => String(value.minSid))
  const [maxDraft, setMaxDraft] = useState(() => String(value.maxSid))
  const minDraftRef = useRef(minDraft)
  const maxDraftRef = useRef(maxDraft)
  const skipMinBlurRef = useRef(false)
  const skipMaxBlurRef = useRef(false)

  useEffect(() => {
    const next = String(value.minSid)
    skipMinBlurRef.current = false
    minDraftRef.current = next
    setMinDraft(next)
  }, [value.minSid])

  useEffect(() => {
    const next = String(value.maxSid)
    skipMaxBlurRef.current = false
    maxDraftRef.current = next
    setMaxDraft(next)
  }, [value.maxSid])

  const rangeSpan = Math.max(1, catalog.maxSid - catalog.minSid)
  const leftPercent = ((value.minSid - catalog.minSid) / rangeSpan) * 100
  const rightPercent = ((value.maxSid - catalog.minSid) / rangeSpan) * 100
  const update = (source: 'min' | 'max', next: number) => {
    onChange(updateMountainRange(value, catalog, source, next))
  }
  const setDraft = (source: 'min' | 'max', next: string) => {
    if (source === 'min') {
      skipMinBlurRef.current = false
      minDraftRef.current = next
      setMinDraft(next)
    } else {
      skipMaxBlurRef.current = false
      maxDraftRef.current = next
      setMaxDraft(next)
    }
  }
  const commitDraft = (source: 'min' | 'max') => {
    if (source === 'min' && skipMinBlurRef.current) {
      skipMinBlurRef.current = false
      return
    }
    if (source === 'max' && skipMaxBlurRef.current) {
      skipMaxBlurRef.current = false
      return
    }

    const draft = source === 'min' ? minDraftRef.current : maxDraftRef.current
    const result = commitMountainRangeDraft(value, catalog, source, draft)
    setDraft(source, result.draft)
    if (result.changed) onChange(result.value)
  }
  const cancelDraft = (source: 'min' | 'max') => {
    setDraft(source, String(source === 'min' ? value.minSid : value.maxSid))
    if (source === 'min') skipMinBlurRef.current = true
    else skipMaxBlurRef.current = true
  }
  const handleDraftKeyDown = (source: 'min' | 'max', event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      cancelDraft(source)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      event.currentTarget.blur()
    }
  }

  return (
    <div className="distribution-range" aria-label={heading} aria-disabled={disabled || undefined}>
      <div className="distribution-range-heading">
        <span>{heading}</span>
        <button type="button" onClick={onReset} disabled={disabled}>全部</button>
      </div>
      <div className="distribution-slider-wrap">
        <div
          className="distribution-slider-fill"
          aria-hidden="true"
          style={{ left: `${leftPercent}%`, right: `${100 - rightPercent}%` }}
        />
        <input
          className="distribution-slider distribution-slider-min"
          type="range"
          min={catalog.minSid}
          max={catalog.maxSid}
          value={value.minSid}
          disabled={disabled}
          onChange={(event) => update('min', Number(event.target.value))}
          aria-label="起始山头"
        />
        <input
          className="distribution-slider distribution-slider-max"
          type="range"
          min={catalog.minSid}
          max={catalog.maxSid}
          value={value.maxSid}
          disabled={disabled}
          onChange={(event) => update('max', Number(event.target.value))}
          aria-label="结束山头"
        />
      </div>
      <div className="distribution-range-inputs">
        <label>
          <input
            type="number"
            min={catalog.minSid}
            max={catalog.maxSid}
            value={minDraft}
            disabled={disabled}
            onChange={(event) => setDraft('min', event.currentTarget.value)}
            onBlur={() => commitDraft('min')}
            onKeyDown={(event) => handleDraftKeyDown('min', event)}
            aria-label="起始山头编号"
          />
          <span>{mountainLabel(value.minSid, catalog.names)}</span>
        </label>
        <span aria-hidden="true">—</span>
        <label>
          <input
            type="number"
            min={catalog.minSid}
            max={catalog.maxSid}
            value={maxDraft}
            disabled={disabled}
            onChange={(event) => setDraft('max', event.currentTarget.value)}
            onBlur={() => commitDraft('max')}
            onKeyDown={(event) => handleDraftKeyDown('max', event)}
            aria-label="结束山头编号"
          />
          <span>{mountainLabel(value.maxSid, catalog.names)}</span>
        </label>
      </div>
    </div>
  )
}
