import type { GuildSupremeLinesData, SupremeLineValue } from '../../shared/supremeLines'
import { formatPower } from '../utils/format'
import './GuildSupremeLines.css'

function hasPositiveDecimalPower(line: SupremeLineValue) {
  const power = line.power
  return line.status === 'estimated'
    && typeof power === 'string'
    && /^\d+$/.test(power)
    && /[1-9]/.test(power)
}

function hasBothEstimates(data: GuildSupremeLinesData | null): data is GuildSupremeLinesData {
  return Boolean(data && hasPositiveDecimalPower(data.today) && hasPositiveDecimalPower(data.nextMonth))
}

function getNextMonthLabel(targetDate: string) {
  const month = targetDate.match(/^\d{4}-(0[1-9]|1[0-2])-01$/)?.[1]
  return month ? `${Number(month)}月1日预测` : '下月1日预测'
}

function Line({ label, line }: { label: string; line: SupremeLineValue }) {
  return (
    <article className="guild-supreme-lines__card">
      <h3>{label}</h3>
      <span className="guild-supreme-lines__value">{formatPower(line.power)}</span>
    </article>
  )
}

export function GuildSupremeLines({
  data = null,
  loading = false,
  error = null,
}: {
  data?: GuildSupremeLinesData | null
  loading?: boolean
  error?: string | null
}) {
  if (loading || error !== null || !hasBothEstimates(data)) return null

  return (
    <section className="section guild-section guild-supreme-lines" aria-label="至尊线">
      <div className="guild-supreme-lines__grid">
        <Line label={data.dailyFallback ? '昨日至尊线' : '今日至尊线'} line={data.today} />
        <Line label={getNextMonthLabel(data.nextMonth.targetDate)} line={data.nextMonth} />
      </div>
      {data.dailyFallback ? (
        <p className="guild-supreme-lines__fallback-note">
          暂显示 {data.asOfDay} 结果，等待今日更新
        </p>
      ) : null}
    </section>
  )
}
