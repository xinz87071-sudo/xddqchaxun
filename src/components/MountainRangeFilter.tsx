import { mountainLabel, updateMountainRange } from './mountainRange'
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
  const rangeSpan = Math.max(1, catalog.maxSid - catalog.minSid)
  const leftPercent = ((value.minSid - catalog.minSid) / rangeSpan) * 100
  const rightPercent = ((value.maxSid - catalog.minSid) / rangeSpan) * 100
  const update = (source: 'min' | 'max', next: number) => {
    onChange(updateMountainRange(value, catalog, source, next))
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
            value={value.minSid}
            disabled={disabled}
            onChange={(event) => update('min', Number(event.target.value))}
            onBlur={(event) => update('min', Number(event.target.value))}
          />
          <span>{mountainLabel(value.minSid, catalog.names)}</span>
        </label>
        <span aria-hidden="true">—</span>
        <label>
          <input
            type="number"
            min={catalog.minSid}
            max={catalog.maxSid}
            value={value.maxSid}
            disabled={disabled}
            onChange={(event) => update('max', Number(event.target.value))}
            onBlur={(event) => update('max', Number(event.target.value))}
          />
          <span>{mountainLabel(value.maxSid, catalog.names)}</span>
        </label>
      </div>
    </div>
  )
}
