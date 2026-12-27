import { useEffect, useRef, useState } from 'react'
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { beijingCalendarDate } from '../../shared/guildOverviewRecords'
import {
  formatGuildOverviewRecordMonth,
  getGuildOverviewRecordInitialMonth,
  isSelectableGuildOverviewRecordDate,
  isValidGuildOverviewRecordDate,
  listGuildOverviewRecordCalendarDays,
  shiftGuildOverviewRecordMonth,
  type GuildOverviewRecordDateEndpoint,
} from './guildOverviewRecordCalendar'

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']

export function GuildOverviewRecordCalendarGrid({
  month,
  value,
  otherDate,
  endpoint,
  maxDate,
  onChange,
}: {
  month: string
  value: string
  otherDate: string
  endpoint: GuildOverviewRecordDateEndpoint
  maxDate?: string
  onChange: (date: string) => void
}) {
  const days = listGuildOverviewRecordCalendarDays(month)
  return (
    <div className="guild-trend-calendar__days">
      {days.map((date) => {
        const inCurrentMonth = date.startsWith(`${month}-`)
        const selectable = inCurrentMonth
          && isSelectableGuildOverviewRecordDate(date, month, otherDate, endpoint, maxDate)
        const blockedByMaxDate = maxDate !== undefined
          && isValidGuildOverviewRecordDate(maxDate)
          && date > maxDate
          && inCurrentMonth
        const blockedByRange = Boolean(otherDate) && !selectable && inCurrentMonth && !blockedByMaxDate
        const disabledTitle = blockedByMaxDate
          ? `最晚可选至 ${maxDate}`
          : blockedByRange
            ? endpoint === 'start' ? '开始日期不能晚于结束日期' : '结束日期不能早于开始日期'
            : '请从当前月份选择日期'
        return (
          <button
            key={date}
            type="button"
            className={`guild-trend-calendar__day${date === value ? ' is-selected' : ''}${selectable ? ' is-available' : ''}${inCurrentMonth ? '' : ' is-outside'}`}
            aria-label={date}
            aria-pressed={date === value}
            disabled={!selectable}
            title={selectable ? `${date}（手动设置）` : disabledTitle}
            onClick={() => onChange(date)}
          >
            {Number(date.slice(-2))}
          </button>
        )
      })}
    </div>
  )
}

export function GuildOverviewRecordDatePicker({
  label,
  value,
  otherDate,
  endpoint,
  maxDate,
  showHint = true,
  disabled = false,
  alignEnd = false,
  onChange,
}: {
  label: string
  value: string
  otherDate: string
  endpoint: GuildOverviewRecordDateEndpoint
  maxDate?: string
  showHint?: boolean
  disabled?: boolean
  alignEnd?: boolean
  onChange: (date: string) => void
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const today = beijingCalendarDate()
  const [displayMonth, setDisplayMonth] = useState(() => getGuildOverviewRecordInitialMonth(value, today))
  const visibleMonth = listGuildOverviewRecordCalendarDays(displayMonth).length
    ? displayMonth
    : getGuildOverviewRecordInitialMonth(value, today)
  const previousMonth = shiftGuildOverviewRecordMonth(visibleMonth, -1)
  const earliestMonth = endpoint === 'end' && isValidGuildOverviewRecordDate(otherDate) ? otherDate.slice(0,7) : ''
  const nextMonth = shiftGuildOverviewRecordMonth(visibleMonth, 1)
  const validMaxDate = maxDate && isValidGuildOverviewRecordDate(maxDate) ? maxDate : undefined
  const maxDateMonth = validMaxDate?.slice(0, 7)
  const canNavigateNext = Boolean(nextMonth && (!maxDateMonth || nextMonth <= maxDateMonth))

  useEffect(() => {
    if (open) setDisplayMonth(getGuildOverviewRecordInitialMonth(value, today))
  }, [open, today, value])

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  function chooseDate(date: string) {
    if (!isSelectableGuildOverviewRecordDate(date, visibleMonth, otherDate, endpoint, maxDate)) return
    onChange(date)
    setOpen(false)
  }

  return (
    <div ref={rootRef} className={`guild-trend-calendar guild-overview-record-calendar${alignEnd ? ' guild-trend-calendar--end' : ''}`}>
      <span className="sr-only">{label}</span>
      <button
        type="button"
        className="guild-trend-calendar__trigger"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
      >
        <CalendarDays size={16} aria-hidden="true" />
        <span>{value || `选择${label}`}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div className="guild-trend-calendar__popover" role="dialog" aria-label={`${label}月历`}>
          <div className="guild-trend-calendar__toolbar">
            {previousMonth && previousMonth >= earliestMonth ? (
              <button
                type="button"
                className="guild-trend-calendar__month-nav"
                aria-label="上一个月"
                title="上一个月"
                onClick={() => setDisplayMonth(previousMonth)}
              ><ChevronLeft size={17} aria-hidden="true" /></button>
            ) : <span className="guild-trend-calendar__month-nav-spacer" aria-hidden="true" />}
            <strong>{formatGuildOverviewRecordMonth(visibleMonth)}</strong>
            {nextMonth ? (
              <button
                type="button"
                className="guild-trend-calendar__month-nav"
                aria-label="下一个月"
                title={canNavigateNext ? '下一个月' : `最晚可浏览至 ${maxDateMonth ? formatGuildOverviewRecordMonth(maxDateMonth) : formatGuildOverviewRecordMonth(visibleMonth)}`}
                disabled={!canNavigateNext}
                onClick={() => setDisplayMonth(nextMonth)}
              ><ChevronRight size={17} aria-hidden="true" /></button>
            ) : <span className="guild-trend-calendar__month-nav-spacer" aria-hidden="true" />}
          </div>
          <div className="guild-trend-calendar__weekdays" aria-hidden="true">
            {WEEKDAYS.map((weekday) => <span key={weekday}>{weekday}</span>)}
          </div>
          <GuildOverviewRecordCalendarGrid
            month={visibleMonth}
            value={value}
            otherDate={otherDate}
            endpoint={endpoint}
            maxDate={maxDate}
            onChange={chooseDate}
          />
          {showHint && <p className="guild-overview-record-calendar__hint">
            {validMaxDate
              ? `最晚可选至 ${validMaxDate}；日期不代表已有采集数据。`
              : '可手动选择任何历史或未来日期；日期不代表已有采集数据。'}
          </p>}
        </div>
      )}
    </div>
  )
}
