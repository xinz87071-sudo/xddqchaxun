import type { CSSProperties } from 'react'
import { Link } from '../router'
import { PowerText } from '../components/PowerText'
import type { LocalRankingRow, LocalRankingSort } from '../localData/types'
import { PAIRED_RANKING_ATTRIBUTE_MODES, rankingAttributeLabels } from '../localData/rankingAttributes'

type AttributeValue = number | string | null | undefined

// Shift percentages before rounding. Keep large attributes out of floating point.
function formatRankingValue(value: AttributeValue, unit = '', signed = false) {
  const parts = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(String(value ?? '').trim().replace(/,/g, ''))
  if (!parts) return '—'
  const percent = unit === '%'
  const whole = percent ? parts[2].slice(0, -1) || '0' : parts[2]
  const fraction = ((percent ? parts[2].slice(-1) : '') + (parts[3] || '')).padEnd(3, '0')
  const cents = BigInt(whole + fraction.slice(0, 2)) + (fraction[2] >= '5' ? 1n : 0n)
  const sign = cents === 0n ? '' : parts[1] === '-' ? '-' : signed ? '+' : ''
  const integer = String(cents / 100n)
  const digits = percent ? integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',') : integer
  const decimals = String(cents % 100n).padStart(2, '0').replace(/0+$/, '')
  return sign + digits + (decimals ? '.' + decimals : '') + unit
}

function legacyDamageValue(row: LocalRankingRow, sort: LocalRankingSort): AttributeValue {
  if (row.board === 'alliance_avg_bonus') {
    if (sort === 'buff') return row.avgDamageBuff
    if (sort === 'reduction') return row.avgDamageReduction
    return row.avgBonusSum
  }
  if (row.board === 'leader_bonus') {
    if (sort === 'buff') return row.damageBuff ?? 0
    if (sort === 'reduction') return row.damageReduction ?? 0
    return row.bonusSum ?? 0
  }
  return null
}

function rankingPrimaryValue(row: LocalRankingRow, sort: LocalRankingSort): AttributeValue {
  if (row.board === 'alliance_avg_bonus' || row.board === 'alliance_avg_bonus_growth' || row.board === 'leader_bonus') {
    const mode = rankingAttributeLabels(row.attributeMode)
    if (mode.kind === 'scalar') return row.attributeValue ?? 0
    if (mode.kind === 'extra') return row.attributeValue ?? ''

    const selected = sort === 'buff'
      ? row.attributeFirst
      : sort === 'reduction'
        ? row.attributeSecond
        : row.attributeSum
    if (selected != null) return selected

    // Legacy aliases describe damage only. Never present them as missing parry,
    // armor, healing, or spirit values.
    return mode.key === 'damage' ? legacyDamageValue(row, sort) : null
  }
  return null
}

function pairedAttributeValue(row: LocalRankingRow, side: 'first' | 'second'): AttributeValue {
  if (row.board !== 'alliance_avg_bonus' && row.board !== 'alliance_avg_bonus_growth' && row.board !== 'leader_bonus') return null
  const mode = rankingAttributeLabels(row.attributeMode)
  if (mode.kind === 'scalar') return null

  const selected = side === 'first' ? row.attributeFirst : row.attributeSecond
  if (selected != null) return selected
  if (mode.key !== 'damage') return null
  return legacyDamageValue(row, side === 'first' ? 'buff' : 'reduction')
}

function RankIndex({ index }: { index: number }) {
  return <span className={`rank-idx ${index < 3 ? 'top' : ''}`}>{index + 1}</span>
}

function GuildIdentity({ row }: { row: LocalRankingRow }) {
  return (
    <div className="grow">
      <div className="title guild-rank-name">
        <span>{row.allianceName}</span>
        {row.allianceTag && (
          <span
            className="distribution-alliance-tag"
            style={{ '--tag-color': row.allianceTag.color } as CSSProperties}
          >
            {row.allianceTag.name}
          </span>
        )}
      </div>
      <div className="sub">
        {row.regionName}
        {row.memberCount > 0 ? ` · ${row.memberCount} 人` : ''}
      </div>
    </div>
  )
}

export function RankingRow({ index, row, sort }: { index: number; row: LocalRankingRow; sort: LocalRankingSort }) {
  const guildUrl = `/guild/cross/${row.regionId}/${row.unionId}`
  const labels = rankingAttributeLabels('attributeMode' in row ? row.attributeMode : 'damage')
  const pairedLabels = labels.kind === 'paired' ? labels : PAIRED_RANKING_ATTRIBUTE_MODES[0]

  if (row.board === 'alliance_power') {
    return (
      <Link to={guildUrl} className="list-row">
        <RankIndex index={index} />
        <GuildIdentity row={row} />
        <PowerText value={row.totalPower} className="ranking-power" />
      </Link>
    )
  }

  if (row.board === 'alliance_avg_bonus') {
    if (labels.kind === 'extra') {
      return (
        <Link to={guildUrl} className="list-row">
          <RankIndex index={index} />
          <GuildIdentity row={row} />
          <div className="ranking-metrics">
            <strong>{formatRankingValue(rankingPrimaryValue(row, sort), labels.unit)}</strong>
            <span className="metric-buff">平均{labels.label}</span>
          </div>
        </Link>
      )
    }
    return (
      <Link to={guildUrl} className="list-row">
        <RankIndex index={index} />
        <GuildIdentity row={row} />
        <div className="ranking-metrics">
          <strong>{formatRankingValue(rankingPrimaryValue(row, sort), pairedLabels.unit)}</strong>
          <span className="metric-buff">平均{pairedLabels.first} {formatRankingValue(pairedAttributeValue(row, 'first'), pairedLabels.unit)}</span>
          <span className="metric-reduction">平均{pairedLabels.second} {formatRankingValue(pairedAttributeValue(row, 'second'), pairedLabels.unit)}</span>
        </div>
      </Link>
    )
  }

  if (row.board === 'alliance_avg_bonus_growth') {
    const primary = rankingPrimaryValue(row, sort)
    const growthDays = row.growthDays || 30
    if (labels.kind === 'paired') {
      return (
        <Link to={guildUrl} className="list-row">
          <RankIndex index={index} />
          <GuildIdentity row={row} />
          <div className="ranking-metrics">
            <strong>{formatRankingValue(primary, labels.unit, true)}</strong>
            <span className="metric-buff">近{growthDays}日 平均{labels.first}增幅 {formatRankingValue(row.attributeFirst, labels.unit, true)}</span>
            <span className="metric-reduction">平均{labels.second}增幅 {formatRankingValue(row.attributeSecond, labels.unit, true)}</span>
          </div>
        </Link>
      )
    }
    const primaryText = formatRankingValue(primary, labels.unit, true)
    return (
      <Link to={guildUrl} className="list-row">
        <RankIndex index={index} />
        <GuildIdentity row={row} />
        <div className="ranking-metrics">
          <strong>{primaryText}</strong>
          <span className="metric-buff">近{growthDays}日 平均{labels.label}增幅</span>
        </div>
      </Link>
    )
  }

  if (row.board === 'alliance_avg_level') {
    return (
      <Link to={guildUrl} className="list-row">
        <RankIndex index={index} />
        <GuildIdentity row={row} />
        <div className="ranking-level">
          <strong>Lv.{formatRankingValue(row.avgLevel)}</strong>
          <span>最高 Lv.{Math.round(row.maxLevel)}</span>
        </div>
      </Link>
    )
  }

  return (
    <div className="list-row ranking-member-row">
      <RankIndex index={index} />
      <div className="grow">
        <div className="title">{row.playerName}</div>
        <div className="sub">
          <Link to={guildUrl}>{row.allianceName}</Link>
          {row.allianceTag && (
            <span
              className="distribution-alliance-tag ranking-member-alliance-tag"
              style={{ '--tag-color': row.allianceTag.color } as CSSProperties}
            >
              {row.allianceTag.name}
            </span>
          )}
          <span> · {row.regionName}</span>
          {row.roleLevel > 0 && <span> · Lv.{row.roleLevel}</span>}
        </div>
      </div>
      {row.board === 'leader_power' ? (
        <PowerText value={row.power} className="ranking-power" />
      ) : labels.kind === 'scalar' ? (
        <div className="ranking-level">
          <strong>{formatRankingValue(row.attributeValue, labels.unit)}</strong>
          <span>{labels.label}</span>
        </div>
      ) : labels.kind === 'extra' ? (
        <div className="ranking-level">
          <strong>{formatRankingValue(row.attributeValue, labels.unit)}</strong>
          <span>{labels.label}</span>
        </div>
      ) : (
        <div className="ranking-metrics">
          <span className="metric-buff">{pairedLabels.first} {formatRankingValue(pairedAttributeValue(row, 'first'), pairedLabels.unit)}</span>
          <span className="metric-reduction">{pairedLabels.second} {formatRankingValue(pairedAttributeValue(row, 'second'), pairedLabels.unit)}</span>
          <strong>{formatRankingValue(rankingPrimaryValue(row, sort), pairedLabels.unit)}</strong>
        </div>
      )}
    </div>
  )
}
