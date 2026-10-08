import type { CSSProperties } from 'react'
import { Link } from '../router'
import { PowerText } from '../components/PowerText'
import type { LocalRankingRow, LocalRankingSort } from '../localData/types'
import { formatAttrPercent, formatNumber, formatRawAttributeValue } from '../utils/format'
import { PAIRED_RANKING_ATTRIBUTE_MODES, rankingAttributeLabels } from '../localData/rankingAttributes'

type AttributeValue = number | string | null | undefined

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
  if (row.board === 'alliance_avg_bonus' || row.board === 'leader_bonus') {
    const mode = rankingAttributeLabels(row.attributeMode)
    if (row.board === 'leader_bonus' && mode.kind === 'scalar') return row.attributeValue ?? 0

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
  if (row.board !== 'alliance_avg_bonus' && row.board !== 'leader_bonus') return null
  const mode = rankingAttributeLabels(row.attributeMode)
  if (mode.kind === 'scalar') return null

  const selected = side === 'first' ? row.attributeFirst : row.attributeSecond
  if (selected != null) return selected
  if (mode.key !== 'damage') return null
  return legacyDamageValue(row, side === 'first' ? 'buff' : 'reduction')
}

function formatPairedValue(value: AttributeValue, unit: string) {
  return unit === '%' ? formatAttrPercent(value) : formatRawAttributeValue(value)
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
    return (
      <Link to={guildUrl} className="list-row">
        <RankIndex index={index} />
        <GuildIdentity row={row} />
        <div className="ranking-metrics">
          <strong>{formatPairedValue(rankingPrimaryValue(row, sort), pairedLabels.unit)}</strong>
          <span className="metric-buff">平均{pairedLabels.first} {formatPairedValue(pairedAttributeValue(row, 'first'), pairedLabels.unit)}</span>
          <span className="metric-reduction">平均{pairedLabels.second} {formatPairedValue(pairedAttributeValue(row, 'second'), pairedLabels.unit)}</span>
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
          <strong>Lv.{row.avgLevel.toFixed(1)}</strong>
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
          <strong>{formatNumber(row.attributeValue)}{labels.unit}</strong>
          <span>{labels.label}</span>
        </div>
      ) : (
        <div className="ranking-metrics">
          <span className="metric-buff">{pairedLabels.first} {formatPairedValue(pairedAttributeValue(row, 'first'), pairedLabels.unit)}</span>
          <span className="metric-reduction">{pairedLabels.second} {formatPairedValue(pairedAttributeValue(row, 'second'), pairedLabels.unit)}</span>
          <strong>{formatPairedValue(rankingPrimaryValue(row, sort), pairedLabels.unit)}</strong>
        </div>
      )}
    </div>
  )
}
