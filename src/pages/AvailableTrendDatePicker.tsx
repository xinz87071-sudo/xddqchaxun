import { useEffect, useMemo, useRef, useState } from 'react'
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import {
  formatTrendCalendarMonth,
  getTrendCalendarMonths,
  isSelectableTrendDate,
  listTrendCalendarDays,
  type TrendCalendarEndpoint,
} from './guildTrendCalendar'

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

interface AvailableTrendDatePickerProps {
  label: string
  value: string
  otherDate: string
  endpoint: TrendCalendarEndpoint
  availableDates: string[]
  disabled?: boolean
  open: boolean
  alignEnd?: boolean
  onOpenChange: (open: boolean) => void
  onChange: (date: string) => void
}

export function AvailableTrendDatePicker({
  label,
  value,
  otherDate,
  endpoint,
  availableDates,
  disabled = false,
  open,
  alignEnd = false,
  onOpenChange,
  onChange,
}: AvailableTrendDatePickerProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const selectableMonths = useMemo(
    () => getTrendCalendarMonths(availableDates, otherDate, endpoint),
    [availableDates, endpoint, otherDate],
  )
  const [displayMonth, setDisplayMonth] = useState(value.slice(0, 7))
  const canOpen = !disabled && selectableMonths.length > 0
  const visibleMonth = selectableMonths.includes(displayMonth)
    ? displayMonth
    : selectableMonths.includes(value.slice(0, 7))
      ? value.slice(0, 7)
      : selectableMonths[0] || ''
  const displayedDays = listTrendCalendarDays(visibleMonth)
  const monthIndex = selectableMonths.indexOf(visibleMonth)
  const hasPreviousMonth = monthIndex > 0
  const hasNextMonth = monthIndex >= 0 && monthIndex < selectableMonths.length - 1

  useEffect(() => {
    if (open) setDisplayMonth(value.slice(0, 7))
  }, [open, value])

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) onOpenChange(false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onOpenChange(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [onOpenChange, open])

  function chooseDate(date: string) {
    if (!isSelectableTrendDate(date, availableDates, otherDate, endpoint)) return
    onChange(date)
    onOpenChange(false)
  }

  return (
    <div ref={rootRef} className={`guild-trend-calendar${alignEnd ? ' guild-trend-calendar--end' : ''}`}>
      <span className="sr-only">{label}</span>
      <button
        type="button"
        className="guild-trend-calendar__trigger"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        disabled={!canOpen}
        onClick={() => onOpenChange(!open)}
      >
        <CalendarDays size={16} aria-hidden="true" />
        <span>{value || label}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && visibleMonth && (
        <div className="guild-trend-calendar__popover" role="dialog" aria-label={`${label}月历`}>
          <div className="guild-trend-calendar__toolbar">
            {hasPreviousMonth ? (
              <button
                type="button"
                className="guild-trend-calendar__month-nav"
                aria-label="上一个有数据的月份"
                title="上一个有数据的月份"
                onClick={() => setDisplayMonth(selectableMonths[monthIndex - 1])}
              >
                <ChevronLeft size={17} aria-hidden="true" />
              </button>
            ) : <span className="guild-trend-calendar__month-nav-spacer" aria-hidden="true" />}
            <strong>{formatTrendCalendarMonth(visibleMonth)}</strong>
            {hasNextMonth ? (
              <button
                type="button"
                className="guild-trend-calendar__month-nav"
                aria-label="下一个有数据的月份"
                title="下一个有数据的月份"
                onClick={() => setDisplayMonth(selectableMonths[monthIndex + 1])}
              >
                <ChevronRight size={17} aria-hidden="true" />
              </button>
            ) : <span className="guild-trend-calendar__month-nav-spacer" aria-hidden="true" />}
          </div>
          <div className="guild-trend-calendar__weekdays" aria-hidden="true">
            {WEEKDAYS.map((weekday) => <span key={weekday}>{weekday}</span>)}
          </div>
          <div className="guild-trend-calendar__days">
            {displayedDays.map((date) => {
              const inCurrentMonth = date.startsWith(`${visibleMonth}-`)
              const selectable = inCurrentMonth && isSelectableTrendDate(date, availableDates, otherDate, endpoint)
              const recorded = availableDates.includes(date)
              const disabledTitle = recorded
                ? endpoint === 'start' ? '开始日期必须早于结束日期' : '结束日期必须晚于开始日期'
                : '当天没有有效采集记录'
              return (
                <button
                  key={date}
                  type="button"
                  className={`guild-trend-calendar__day${date === value ? ' is-selected' : ''}${selectable ? ' is-available' : ''}${inCurrentMonth ? '' : ' is-outside'}`}
                  aria-label={date}
                  aria-pressed={date === value}
                  disabled={!selectable}
                  title={selectable ? `${date} 已采集` : disabledTitle}
                  onClick={() => chooseDate(date)}
                >
                  {Number(date.slice(-2))}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
