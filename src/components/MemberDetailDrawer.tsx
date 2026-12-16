import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Info,
  X,
} from 'lucide-react'
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  ReferenceLine,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { Member, MemberHistoryRow } from '../api/types'
import {
  ATTRIBUTE_SECTIONS,
  EXTRA_ATTRIBUTE_GROUPS,
  extraAttributesByGroup,
  formatExtraAttributeValue,
} from '../localData/attributeCatalog'
import { Link } from '../router'
import {
  formatAttrPercent,
  formatDate,
  formatNumber,
  formatPower,
  formatRawAttributeValue,
  rateLabel,
  rateTone,
} from '../utils/format'
import { getRealmForLevel } from '../utils/realm'
import { BrandLockup } from './Logo'
import {
  buildMemberBonusChartData,
  buildMemberBonusComparison,
  buildMemberChartData,
  buildLevelAxisDomain,
  buildPowerAxisDomain,
  MEMBER_HISTORY_RANGES,
  nextMemberBonusSelection,
  type MemberBonusSelection,
  type MemberChartPoint,
} from './memberDetailData'

const EMPTY_BONUS_SELECTION: MemberBonusSelection = { startIndex: null, endIndex: null }

function formatSignedBonusValue(value: number | null) {
  if (value == null || !Number.isFinite(value)) return '—'
  const sign = value > 0 ? '+' : ''
  return `${sign}${value.toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: 1 })}%`
}

function extractBonusChartIndex(state: unknown): number | null {
  if (!state || typeof state !== 'object') return null
  const raw = (state as { activeTooltipIndex?: unknown }).activeTooltipIndex
  const index = typeof raw === 'number' ? raw : Number(raw)
  return Number.isInteger(index) && index >= 0 ? index : null
}

const ATTRIBUTES = [
  { key: 'damage_buff', label: '增伤', tone: 'gold', format: 'percent' },
  { key: 'damage_reduction', label: '减伤', tone: 'jade', format: 'percent' },
  { key: 'strong_spirit', label: '强灵', tone: 'violet', format: 'percent' },
  { key: 'weak_spirit', label: '弱灵', tone: 'blue', format: 'percent' },
  { key: 'strong_heal', label: '强疗', tone: 'amber', format: 'percent' },
  { key: 'weak_heal', label: '弱疗', tone: 'teal', format: 'percent' },
  {
    key: 'parry',
    label: '格挡',
    tone: 'gold',
    format: 'raw',
    description: '高于对方抗格挡时，有概率触发格挡，按比例无视对方最终增伤。',
  },
  {
    key: 'reduce_parry',
    label: '抗格挡',
    tone: 'jade',
    format: 'raw',
    description: '用于与对方格挡比较，影响对方格挡效果的触发。',
  },
  {
    key: 'breaking_armor',
    label: '破甲',
    tone: 'violet',
    format: 'raw',
    description: '高于对方抗破甲时，有概率触发破甲，按比例无视对方最终减伤。',
  },
  {
    key: 'reduce_breaking_armor',
    label: '抗破甲',
    tone: 'blue',
    format: 'raw',
    description: '用于与对方破甲比较，影响对方破甲效果的触发。',
  },
] as const

type DisplayAttribute = {
  key: string
  label: string
  tone: string
  value: string
  description?: string
}

function memberAttributeSections(member: Member) {
  const core: DisplayAttribute[] = ATTRIBUTES.map((attr) => ({
    ...attr,
    value: attr.format === 'raw' ? formatRawAttributeValue(member[attr.key]) : formatAttrPercent(member[attr.key]),
  }))
  const groups = EXTRA_ATTRIBUTE_GROUPS.map(({ id, name }) => {
    const attributes: DisplayAttribute[] = []
    for (const attr of extraAttributesByGroup(id)) {
      const value = formatExtraAttributeValue(member.extra_attributes?.[attr.key], attr.format)
      if (value === '—') continue
      attributes.push({ ...attr, value, tone: id === 'battle' ? 'gold' : id === 'resist' ? 'blue' : 'jade' })
    }
    if (id === 'combat') attributes.unshift(...core)
    return { id, name, attributes }
  })
  return ATTRIBUTE_SECTIONS.map(({ id, name, groups: ids }) => ({
    id, name,
    groups: groups.filter(group => group.attributes.length && ids.some(groupId => groupId === group.id)),
  })).filter(section => section.groups.length)
}

function MemberAttributePanel({ member }: { member: Member }) {
  const sections = useMemo(() => memberAttributeSections(member), [member])
  const [selection, setSelection] = useState<string>('core')
  const active = sections.find(section => section.id === selection) ?? sections[0]
  const count = sections.flatMap(section => section.groups)
    .reduce((total, group) => total + group.attributes.filter(attr => attr.value !== '—').length, 0)

  return (
    <section className="member-detail-section member-attribute-panel" aria-label="角色属性">
      <div className="member-detail-section__title">
        <span>属性</span>
        {count > 0 && <small className="member-attribute-count">{count} 项</small>}
      </div>
      {sections.length > 1 && (
        <div className="member-attribute-tabs" role="group" aria-label="属性分类">
          {sections.map(section => (
            <button key={section.id} type="button" aria-pressed={active.id === section.id}
              onClick={() => setSelection(section.id)}>
              {section.name}
            </button>
          ))}
        </div>
      )}
      <div data-category={active.id}>
        {active.groups.map(group => (
          <div className="member-attribute-group" key={group.id}>
            {(active.id === 'battle' || active.id === 'arts') && (
              <h3 className="member-attribute-group__title">{group.name}</h3>
            )}
            <div className="member-attribute-grid">
              {group.attributes.map(({ key, label, tone, value, description }) => (
                <div className="member-attribute-card" data-tone={tone} key={key} title={description}>
                  <div className="member-attribute-card__label"><span>{label}</span></div>
                  <strong className="member-attribute-card__value--raw">{value}</strong>
                  {description && <span className="sr-only">{description}</span>}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

export function MemberDetailDrawer({
  member,
  history,
  loading,
  days,
  showRating,
  onDaysChange,
  onClose,
  compareHref,
}: {
  member: Member
  history: MemberHistoryRow[]
  loading: boolean
  days: number
  showRating: boolean
  onDaysChange: (days: number) => void
  onClose: () => void
  compareHref?: string
}) {
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const chartData = useMemo(() => buildMemberChartData(history), [history])
  const bonusChartData = useMemo(() => buildMemberBonusChartData(history), [history])
  const [bonusSelection, setBonusSelection] = useState<MemberBonusSelection>(EMPTY_BONUS_SELECTION)
  const powerAxisDomain = useMemo(() => buildPowerAxisDomain(chartData), [chartData])
  const levelAxisDomain = useMemo(
    () => buildLevelAxisDomain(chartData, powerAxisDomain),
    [chartData, powerAxisDomain],
  )
  const ratingTone = rateTone(member.rate)
  const lastUpdatedAt = chartData.at(-1)?.recordedAt
  const currentRealm = getRealmForLevel(member.role_level)
  const bonusComparison = useMemo(() => {
    const { startIndex, endIndex } = bonusSelection
    if (startIndex == null || endIndex == null) return null
    const start = bonusChartData[startIndex]
    const end = bonusChartData[endIndex]
    return start && end ? buildMemberBonusComparison(start, end) : null
  }, [bonusChartData, bonusSelection])

  useEffect(() => {
    setBonusSelection(EMPTY_BONUS_SELECTION)
  }, [bonusChartData])

  function handleBonusChartClick(state: unknown) {
    const index = extractBonusChartIndex(state)
    if (index == null || index >= bonusChartData.length) return
    setBonusSelection((current) => nextMemberBonusSelection(current, index))
  }

  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeButtonRef.current?.focus()

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }

    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  return (
    <div className="drawer-backdrop member-detail-backdrop" role="presentation" onMouseDown={onClose}>
      <aside
        className="drawer guild-member-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="member-detail-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="member-detail-drawer__header">
          <BrandLockup compact />
          <button
            ref={closeButtonRef}
            type="button"
            className="member-detail-drawer__close"
            aria-label="关闭成员详情"
            title="关闭"
            onClick={onClose}
          >
            <X aria-hidden="true" size={22} strokeWidth={1.8} />
          </button>
        </header>

        <div className="member-detail-drawer__scroll">
          <section className="member-detail-identity">
            <div>
              <span className="member-detail-eyebrow">成员信息</span>
              <h2 id="member-detail-title">{member.role_name}</h2>
              {member.server_label && <div className="member-detail-server">{member.server_label}</div>}
            </div>
            <div className="member-detail-actions">
              {showRating && member.rate != null && member.rate !== '' && (
                <span className={`badge member-detail-rating badge-${ratingTone || 'd'}`}>
                  {rateLabel(member.rate)}
                </span>
              )}
              {compareHref && <Link className="btn btn-ghost btn-sm" to={compareHref}>加入属性对比</Link>}
            </div>
          </section>

          <section className="member-detail-section member-detail-power">
            <div className="member-detail-section__title"><span>当前战力</span></div>
            <div className="member-detail-power__row">
              <strong title={String(member.latest_power)}>{formatPower(member.latest_power)}</strong>
              <div className="member-detail-level-stack">
                <span className="member-detail-level">LV {formatNumber(member.role_level)}</span>
                <span className="member-detail-realm">
                  {currentRealm?.displayName || '境界未知'}
                </span>
              </div>
            </div>
            {(member.universe_level != null || member.divine_spinal_level != null) && (
              <div className="member-detail-world-levels" aria-label="小世界与神脊等级">
                {member.universe_level != null && (
                  <span>小世界：{formatNumber(member.universe_level)}级</span>
                )}
                {member.divine_spinal_level != null && (
                  <span>神脊：{formatNumber(member.divine_spinal_level)}阶</span>
                )}
              </div>
            )}
          </section>

          <MemberAttributePanel key={member.id} member={member} />

          <section className="member-detail-section member-history-section">
            <div className="member-history-ranges" aria-label="历史数据时间范围">
              {MEMBER_HISTORY_RANGES.map((range) => (
                <button
                  key={range}
                  type="button"
                  className={days === range ? 'active' : ''}
                  aria-pressed={days === range}
                  onClick={() => onDaysChange(range)}
                >
                  {range}天
                </button>
              ))}
            </div>

            <div className="member-history-charts">
              <div className="member-history-chart-panel">
                <div className="member-detail-section__title"><span>战力 &amp; 等级变化</span></div>
                <div className="member-history-legend" aria-hidden="true">
                  <span><i className="member-history-legend__power" />战力（万亿）</span>
                  <span><i className="member-history-legend__level" />等级</span>
                </div>

                <div className="member-history-chart" aria-live="polite">
                  {loading ? (
                    <div className="member-history-state">正在加载历史数据…</div>
                  ) : chartData.length < 2 ? (
                    <div className="member-history-state">
                      <strong>{chartData.length === 1 ? '历史样本不足' : '暂无历史数据'}</strong>
                      <span>{chartData.length === 1 ? '至少需要两个不同日期的数据点才能绘制变化趋势。' : '完成每日成员采集后，这里将展示战力与等级变化。'}</span>
                    </div>
                  ) : (
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart
                        data={chartData}
                        margin={{ top: 8, right: 2, bottom: 0, left: 0 }}
                        accessibilityLayer={false}
                      >
                        <CartesianGrid stroke="var(--member-chart-grid)" strokeDasharray="4 4" vertical={false} />
                        <XAxis
                          dataKey="label"
                          stroke="var(--fg-tertiary)"
                          axisLine={{ stroke: 'var(--member-chart-axis)' }}
                          tickLine={false}
                          fontSize={11}
                          minTickGap={20}
                        />
                        <YAxis
                          yAxisId="power"
                          stroke="var(--fg-secondary)"
                          axisLine={false}
                          tickLine={false}
                          width={48}
                          fontSize={11}
                          domain={powerAxisDomain}
                          tickCount={4}
                          tickFormatter={(value) => Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 1 })}
                        />
                        <YAxis
                          yAxisId="level"
                          orientation="right"
                          stroke="var(--member-chart-line)"
                          axisLine={false}
                          tickLine={false}
                          width={52}
                          fontSize={11}
                          domain={levelAxisDomain}
                          tickCount={4}
                          allowDecimals={false}
                          tickFormatter={(value) => formatNumber(Number(value))}
                        />
                        <Tooltip
                          cursor={{ fill: 'var(--member-chart-hover)' }}
                          contentStyle={{
                            background: 'var(--bg-s1)',
                            border: '1px solid var(--border-strong)',
                            borderRadius: 14,
                            boxShadow: '0 12px 28px rgba(0, 0, 0, 0.2)',
                          }}
                          labelFormatter={(_label, payload) => {
                            const point = payload?.[0]?.payload as MemberChartPoint | undefined
                            return point ? formatDate(point.recordedAt, true) : ''
                          }}
                          formatter={(_value, name, item) => {
                            const point = item.payload as MemberChartPoint
                            return name === 'power'
                              ? [formatPower(point.rawPower), '战力']
                              : [`LV ${formatNumber(point.level)}`, '等级']
                          }}
                        />
                        <Bar
                          yAxisId="power"
                          dataKey="power"
                          name="power"
                          fill="var(--member-chart-bar)"
                          radius={[5, 5, 0, 0]}
                          maxBarSize={28}
                        />
                        <Line
                          yAxisId="level"
                          type="monotone"
                          dataKey="level"
                          name="level"
                          stroke="var(--member-chart-line)"
                          strokeWidth={2.25}
                          dot={{ r: 3.5, fill: 'var(--member-chart-dot)', strokeWidth: 1.5 }}
                          activeDot={{ r: 5 }}
                        />
                      </ComposedChart>
                    </ResponsiveContainer>
                  )}
                </div>
              </div>

              <div className="member-history-chart-panel member-history-chart-panel--bonus">
                <div className="member-detail-section__title"><span>增伤 &amp; 减伤变化</span></div>
                {bonusSelection.startIndex != null && (
                  <div className="member-bonus-comparison" aria-live="polite">
                    <div className="member-bonus-comparison__metrics">
                      {([
                        ['增伤', 'buff', bonusComparison?.damageBuff],
                        ['减伤', 'reduction', bonusComparison?.damageReduction],
                      ] as const).map(([label, tone, metric]) => (
                        <div className="member-bonus-comparison__metric" data-tone={tone} key={label}>
                          <span>{label}</span>
                          <strong>
                            {!bonusComparison
                              ? '待选择终点'
                              : metric?.delta == null
                                ? '暂无完整数据'
                                : formatSignedBonusValue(metric.delta)}
                          </strong>
                        </div>
                      ))}
                    </div>
                    <button
                      type="button"
                      className="member-bonus-comparison__clear"
                      aria-label="清除选点"
                      title="清除选点"
                      onClick={() => setBonusSelection(EMPTY_BONUS_SELECTION)}
                    >
                      <X aria-hidden="true" size={14} strokeWidth={1.8} />
                    </button>
                  </div>
                )}
                <div className="member-history-legend member-history-bonus-legend" aria-hidden="true">
                  <span><i className="member-history-legend__buff" />增伤</span>
                  <span><i className="member-history-legend__reduction" />减伤</span>
                </div>

                <div className="member-history-chart member-history-bonus-chart" aria-live="polite">
                  {loading ? (
                    <div className="member-history-state">正在加载历史数据…</div>
                  ) : bonusChartData.length < 2 ? (
                    <div className="member-history-state">
                      <strong>{bonusChartData.length === 1 ? '历史属性样本不足' : '暂无增伤/减伤历史数据'}</strong>
                      <span>{bonusChartData.length === 1 ? '至少需要两个不同日期包含增伤或减伤有效值的数据点才能绘制变化趋势。' : '完成每日成员属性采集后，这里将展示增伤与减伤变化。'}</span>
                    </div>
                  ) : (
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart
                        data={bonusChartData}
                        margin={{ top: 8, right: 2, bottom: 0, left: 0 }}
                        accessibilityLayer={false}
                        onClick={handleBonusChartClick}
                      >
                        <CartesianGrid stroke="var(--member-chart-grid)" strokeDasharray="4 4" vertical={false} />
                        <XAxis
                          dataKey="label"
                          stroke="var(--fg-tertiary)"
                          axisLine={{ stroke: 'var(--member-chart-axis)' }}
                          tickLine={false}
                          fontSize={11}
                          minTickGap={20}
                        />
                        <YAxis
                          stroke="var(--fg-secondary)"
                          axisLine={false}
                          tickLine={false}
                          width={52}
                          fontSize={11}
                          domain={['auto', 'auto']}
                          tickCount={4}
                          tickFormatter={(value) => `${Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 1 })}%`}
                        />
                        <Tooltip
                          cursor={{ fill: 'var(--member-chart-hover)' }}
                          contentStyle={{
                            background: 'var(--bg-s1)',
                            border: '1px solid var(--border-strong)',
                            borderRadius: 14,
                            boxShadow: '0 12px 28px rgba(0, 0, 0, 0.2)',
                          }}
                          labelFormatter={(_label, payload) => {
                            const point = payload?.[0]?.payload as MemberChartPoint | undefined
                            return point ? formatDate(point.recordedAt, true) : ''
                          }}
                          formatter={(_value, name, item) => {
                            const point = item.payload as MemberChartPoint
                            const value = name === 'damageBuff' ? point.damageBuff : point.damageReduction
                            return [value == null ? '—' : formatAttrPercent(value * 10), name === 'damageBuff' ? '增伤' : '减伤']
                          }}
                        />
                        {bonusSelection.startIndex != null && bonusChartData[bonusSelection.startIndex] && (
                          <ReferenceLine
                            x={bonusChartData[bonusSelection.startIndex].label}
                            stroke="var(--member-chart-buff)"
                            strokeDasharray="4 4"
                          />
                        )}
                        {bonusSelection.endIndex != null && bonusChartData[bonusSelection.endIndex] && (
                          <ReferenceLine
                            x={bonusChartData[bonusSelection.endIndex].label}
                            stroke="var(--member-chart-reduction)"
                            strokeDasharray="4 4"
                          />
                        )}
                        <Line
                          type="monotone"
                          dataKey="damageBuff"
                          name="damageBuff"
                          stroke="var(--member-chart-buff)"
                          strokeWidth={2.25}
                          dot={{ r: 3.5, fill: 'var(--member-chart-buff)', strokeWidth: 1.5 }}
                          activeDot={{ r: 5 }}
                          connectNulls={false}
                        />
                        <Line
                          type="monotone"
                          dataKey="damageReduction"
                          name="damageReduction"
                          stroke="var(--member-chart-reduction)"
                          strokeWidth={2.25}
                          dot={{ r: 3.5, fill: 'var(--member-chart-reduction)', strokeWidth: 1.5 }}
                          activeDot={{ r: 5 }}
                          connectNulls={false}
                        />
                      </ComposedChart>
                    </ResponsiveContainer>
                  )}
                </div>

              </div>
            </div>
          </section>
        </div>

        <footer className="member-detail-drawer__footer">
          <Info aria-hidden="true" size={16} />
          <span>{lastUpdatedAt ? `数据更新于 ${formatDate(lastUpdatedAt, true)}` : '等待首次历史数据采集'}</span>
        </footer>
      </aside>
    </div>
  )
}
