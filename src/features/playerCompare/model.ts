import type { Member, MemberHistoryRow } from '../../api/types'
import type { LocalGuildData, LocalSearchMember } from '../../localData/types'
import { EXTRA_ATTRIBUTES, type ExtraAttributeGroupId } from '../../localData/attributeCatalog'
import { formatPower } from '../../utils/format'

export const BASE_ATTRIBUTES = [
  { key: 'damage_buff', name: '增伤', percent: true },
  { key: 'damage_reduction', name: '减伤', percent: true },
  { key: 'strong_spirit', name: '强灵', percent: true },
  { key: 'weak_spirit', name: '弱灵', percent: true },
  { key: 'strong_heal', name: '强疗', percent: true },
  { key: 'weak_heal', name: '弱疗', percent: true },
  { key: 'parry', name: '格挡', percent: false },
  { key: 'reduce_parry', name: '抗格挡', percent: false },
  { key: 'breaking_armor', name: '破甲', percent: false },
  { key: 'reduce_breaking_armor', name: '抗破甲', percent: false },
] as const

/**
 * 对比页用相对条与雷达展示属性，只纳入适合横向比较的扩展属性：
 * 44 项百分比/整数战斗属性。攻击/生命/防御/敏捷是超大整数基础值，
 * 已由战力与等级体现，不进入相对对比。
 */
const COMPARED_EXTRA_GROUPS: readonly ExtraAttributeGroupId[] = [
  'combat', 'battle', 'resist', 'ignore', 'dao', 'shield', 'beast', 'gameplay',
]

export const ATTRIBUTES = [
  ...BASE_ATTRIBUTES,
  ...EXTRA_ATTRIBUTES
    .filter((attr) => COMPARED_EXTRA_GROUPS.includes(attr.group))
    .map((attr) => ({ key: attr.key, name: attr.label, percent: attr.format === 'percent' })),
]
export type Attribute = (typeof ATTRIBUTES)[number]
export type AttributeKey = Attribute['key']
export type AttributeValue = number | string | null
export type Values = Record<AttributeKey, AttributeValue>

const extraGroup = <K extends string>(key: K, name: string, group: ExtraAttributeGroupId) => ({
  key, name, keys: EXTRA_ATTRIBUTES.filter((attr) => attr.group === group).map((attr) => attr.key),
})

export const GROUPS = [
  { key: 'common', name: '常用属性', keys: BASE_ATTRIBUTES.map((attr) => attr.key) },
  { key: 'all', name: '全部属性' },
  { key: 'damage', name: '增伤 / 减伤', keys: ['damage_buff', 'damage_reduction'] },
  { key: 'spirit', name: '强灵 / 弱灵', keys: ['strong_spirit', 'weak_spirit'] },
  { key: 'heal', name: '强疗 / 弱疗', keys: ['strong_heal', 'weak_heal'] },
  { key: 'parry', name: '格挡', keys: ['parry', 'reduce_parry'] },
  { key: 'armor', name: '破甲', keys: ['breaking_armor', 'reduce_breaking_armor'] },
  extraGroup('combat', '核心增减', 'combat'),
  extraGroup('battle', '战斗属性', 'battle'),
  extraGroup('resist', '战斗抗性', 'resist'),
  extraGroup('ignore', '无视', 'ignore'),
  extraGroup('dao', '道法', 'dao'),
  extraGroup('shield', '护盾', 'shield'),
  extraGroup('beast', '灵兽内丹', 'beast'),
  extraGroup('gameplay', '玩法专属', 'gameplay'),
  { key: 'focus', name: '我的关注' },
] as const
export type GroupKey = typeof GROUPS[number]['key']
export const COLORS = ['#155e63', '#ad4537', '#4c5c75', '#7a6248'] as const
export const uiColor = (index: number) => `var(--pc-tone-${index})`

export interface ComparePlayer {
  id: string
  playerId: string
  regionId: number
  unionId: string
  serverId: number | null
  server: string
  name: string
  guild: string
  level: number | null
  power: string
  capturedAt: string | null
  colorIndex: number
  values: Values
}
export interface CompareSnapshot extends ComparePlayer {
  playerKey: string
  savedAt: string
}
export interface HistoryPair { base: CompareSnapshot; target: CompareSnapshot }
export interface AttributeRank { attr: Attribute; max: AttributeValue; winnerIds: string[] }
export interface ComparisonView {
  stats: { players: ComparePlayer[]; ranks: AttributeRank[]; wins: Record<string, number> }
  attrs: Attribute[]
  groupName: string
  historyPair: HistoryPair | null
}

/** Bounded decimal text, preserving all raw digits without converting through Number. */
export function decimalText(value: unknown): string | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const text = String(value).trim().replaceAll(',', '')
  if (!text || text.length > 100) return null
  const match = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d{1,3}))?$/.exec(text)
  if (!match) return null
  if (!match[3]) return text
  const digits = match[1] + (match[2] || '')
  const point = match[1].length + Number(match[3])
  if (Math.abs(point) + digits.length > 100) return null
  return point <= 0 ? `0.${'0'.repeat(-point)}${digits}` : point >= digits.length
    ? digits + '0'.repeat(point - digits.length) : `${digits.slice(0, point)}.${digits.slice(point)}`
}

function parts(value: Exclude<AttributeValue, null>) {
  const [integer, fraction = ''] = String(value).split('.')
  return { integer: integer.replace(/^0+(?=\d)/, ''), fraction: fraction.replace(/0+$/, '') }
}

export function compareValues(a: AttributeValue, b: AttributeValue): number {
  if (a == null || b == null) return a == null ? b == null ? 0 : -1 : 1
  const x = parts(a), y = parts(b)
  if (x.integer.length !== y.integer.length) return x.integer.length > y.integer.length ? 1 : -1
  if (x.integer !== y.integer) return x.integer > y.integer ? 1 : -1
  const length = Math.max(x.fraction.length, y.fraction.length)
  const xf = x.fraction.padEnd(length, '0'), yf = y.fraction.padEnd(length, '0')
  return xf === yf ? 0 : xf > yf ? 1 : -1
}

export function ratio(value: AttributeValue, maximum: AttributeValue): number {
  if (value == null || maximum == null || Number(maximum) <= 0) return 0
  return Math.max(0, Math.min(1, Number(value) / Number(maximum)))
}

export type NormalizeInput = Partial<Record<AttributeKey, unknown>> & {
  /** Guild/compare/history payload map keyed by attributeCatalog keys. */
  extra_attributes?: Record<string, unknown> | null
  /** Search payload map keyed by attributeCatalog keys. */
  extraAttributes?: Record<string, unknown> | null
}

export function normalizeValues(input: NormalizeInput, apiUnits = false): Values {
  const extraSources = [input.extra_attributes, input.extraAttributes]
    .filter((source): source is Record<string, unknown> => Boolean(source) && typeof source === 'object')
  return Object.fromEntries(ATTRIBUTES.map((attr) => {
    let source: unknown = input[attr.key]
    if (source == null) {
      for (const extra of extraSources) {
        const candidate = extra[attr.key]
        if (candidate != null) { source = candidate; break }
      }
    }
    const raw = decimalText(source)
    const number = raw == null ? null : Number(raw)
    const value = attr.percent ? number != null && Number.isFinite(number) && number <= Number.MAX_SAFE_INTEGER
      ? Number((number / (apiUnits ? 10 : 1)).toFixed(1)) : null : raw
    return [attr.key, value]
  })) as Values
}

export function formatValue(value: AttributeValue, attr: Attribute): string {
  return value == null ? '—' : `${value}${attr.percent ? '%' : ''}`
}

export function captureTime(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 60) return null
  const match = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.exec(value)
  if (!match) return null
  const [, year, month, day, hour, minute, second] = match.map(Number)
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  if (month < 1 || month > 12 || day < 1 || day > [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] || hour > 23 || minute > 59 || second > 59) return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

export function timeLabel(value: string | null): string {
  const valid = captureTime(value)
  return valid ? new Date(Date.parse(valid) + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ') : '采集时间未知'
}

export function dateLabel(value: string | null): string {
  const valid = captureTime(value)
  return valid ? new Date(Date.parse(valid) + 8 * 3600000).toISOString().slice(0, 10) : '采集日期未知'
}

export function playerKey(player: Pick<ComparePlayer, 'playerId' | 'serverId' | 'regionId' | 'unionId'>): string {
  // Public member IDs are opaque and guild-scoped; never decode or substitute a nickname.
  return JSON.stringify([player.playerId, player.serverId ?? `${player.regionId}/${player.unionId}`])
}

export function fromSearchMember(member: LocalSearchMember): ComparePlayer {
  const player = {
    playerId: member.playerId, regionId: member.regionId, unionId: member.unionId,
    serverId: member.serverId, server: member.serverLabel || '区服未知', name: member.name,
    guild: member.unionName, level: member.roleLevel, power: formatPower(member.power),
    capturedAt: captureTime(member.attributesUpdatedAt), colorIndex: 0,
    values: normalizeValues({ damage_buff: member.damageBuff, damage_reduction: member.damageReduction,
      strong_spirit: member.strongSpirit, weak_spirit: member.weakSpirit,
      strong_heal: member.strongHeal, weak_heal: member.weakHeal, parry: member.parry,
      reduce_parry: member.reduceParry, breaking_armor: member.breakingArmor,
      reduce_breaking_armor: member.reduceBreakingArmor,
      extraAttributes: member.extraAttributes }, true),
  }
  return { ...player, id: playerKey(player) }
}

export function fromGuildMember(member: Member, data: LocalGuildData): ComparePlayer {
  const player = {
    playerId: String(member.id), regionId: data.guild.region_id, unionId: String(data.meta.unionId || data.guild.union_id),
    serverId: member.server_id ?? null, server: member.server_label || '区服未知', name: member.role_name,
    guild: data.guild.name, level: member.role_level, power: formatPower(member.latest_power),
    capturedAt: captureTime(data.meta.attrsCreatedAt), colorIndex: 0, values: normalizeValues(member, true),
  }
  return { ...player, id: playerKey(player) }
}

function historyTimestamp(value: string): string | null {
  const direct = captureTime(value)
  if (direct) return direct
  const match = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d(?:\.\d+)?)$/.exec(value)
  return match ? captureTime(`${match[1]}T${match[2]}+08:00`) : null
}

export function fromMemberHistory(player: ComparePlayer, row: MemberHistoryRow, index: number): CompareSnapshot | null {
  const capturedAt = historyTimestamp(row.recorded_at)
  if (!capturedAt) return null
  const values = normalizeValues({
    damage_buff: row.damage_buff,
    damage_reduction: row.damage_reduction,
    strong_spirit: row.strong_spirit,
    weak_spirit: row.weak_spirit,
    strong_heal: row.strong_heal,
    weak_heal: row.weak_heal,
    parry: row.parry,
    reduce_parry: row.reduce_parry,
    breaking_armor: row.breaking_armor,
    reduce_breaking_armor: row.reduce_breaking_armor,
    extra_attributes: row.extra_attributes,
  }, true)
  const id = `db_${player.id}_${capturedAt}_${index}`
  return {
    ...player,
    id,
    playerId: player.playerId,
    name: player.name,
    level: Number.isFinite(row.role_level) ? row.role_level : player.level,
    power: formatPower(row.power || '0'),
    capturedAt,
    savedAt: capturedAt,
    playerKey: player.id,
    values,
  }
}

export function addPlayer(players: ComparePlayer[], incoming: ComparePlayer): ComparePlayer[] {
  if (players.some((player) => player.id === incoming.id) || players.length >= 4) return players
  const colorIndex = [0, 1, 2, 3].find((index) => !players.some((player) => player.colorIndex === index)) ?? 0
  return [...players, { ...incoming, colorIndex }]
}

export function visibleAttributes(group: GroupKey, favorites: AttributeKey[]): Attribute[] {
  if (group === 'focus') return ATTRIBUTES.filter((attr) => favorites.includes(attr.key))
  const config = GROUPS.find((item) => item.key === group)
  return config && 'keys' in config ? ATTRIBUTES.filter((attr) => (config.keys as readonly string[]).includes(attr.key)) : [...ATTRIBUTES]
}

export function calculateStats(players: ComparePlayer[], attrs: Attribute[]) {
  const wins: Record<string, number> = Object.fromEntries(players.map((player) => [player.id, 0]))
  const ranks = attrs.map((attr): AttributeRank => {
    const available = players.filter((player) => player.values[attr.key] != null)
    const max = available.reduce<AttributeValue>((best, player) => compareValues(player.values[attr.key], best) > 0 ? player.values[attr.key] : best, null)
    // One known value cannot beat an unknown opponent.
    const winnerIds = available.length < 2 ? [] : available.filter((player) => compareValues(player.values[attr.key], max) === 0).map((player) => player.id)
    winnerIds.forEach((id) => { wins[id] += 1 })
    return { attr, max, winnerIds }
  })
  return { players, ranks, wins }
}

export function historyDelta(pair: HistoryPair, attr: Attribute): string | null {
  const a = pair.base.values[attr.key], b = pair.target.values[attr.key]
  if (a == null || b == null) return null
  if (attr.percent) return String(Number((Number(b) - Number(a)).toFixed(1)))
  const x = parts(a), y = parts(b), precision = Math.max(x.fraction.length, y.fraction.length)
  const difference = BigInt(y.integer + y.fraction.padEnd(precision, '0')) - BigInt(x.integer + x.fraction.padEnd(precision, '0'))
  const digits = (difference < 0n ? -difference : difference).toString().padStart(precision + 1, '0')
  const integer = precision ? digits.slice(0, -precision) : digits
  const fraction = precision ? digits.slice(-precision).replace(/0+$/, '') : ''
  return `${difference < 0n ? '-' : ''}${integer}${fraction ? `.${fraction}` : ''}`
}

export function formatDelta(value: string | null, attr: Attribute): string {
  return value == null ? '—' : `${value !== '0' && !value.startsWith('-') ? '+' : ''}${value}${attr.percent ? ' 个百分点' : ''}`
}
export function deltaSign(value: string | null): number { return value == null || value === '0' ? 0 : value.startsWith('-') ? -1 : 1 }

export function createView(players: ComparePlayer[], attrs: Attribute[], groupName: string, pair: HistoryPair | null = null): ComparisonView {
  const compared = pair ? [pair.base, pair.target].map((record, index) => ({ ...record,
    id: `history_${record.id}`, name: `${index ? 'B · 对比' : 'A · 基准'} ${record.name}`, colorIndex: index })) : players
  return { stats: calculateStats(compared, attrs), attrs, groupName, historyPair: pair }
}

export function fingerprint(record: CompareSnapshot): string {
  return JSON.stringify([record.playerKey, record.capturedAt, ATTRIBUTES.map((attr) => {
    const value = record.values[attr.key]
    if (value == null) return null
    const { integer, fraction } = parts(value)
    return `${integer}${fraction ? `.${fraction}` : ''}`
  })])
}
export function makeSnapshot(player: ComparePlayer, now = new Date().toISOString()): CompareSnapshot {
  const id = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`
  return { ...player, id: `s_${id}`, playerKey: player.id, savedAt: now, values: { ...player.values } }
}
export function boundSnapshots(records: CompareSnapshot[]): CompareSnapshot[] {
  const counts = new Map<string, number>(), seen = new Set<string>(), ids = new Set<string>()
  return [...records].sort((a, b) => b.savedAt.localeCompare(a.savedAt)).filter((record) => {
    const key = fingerprint(record), count = counts.get(record.playerKey) || 0
    if (seen.has(key) || ids.has(record.id) || count >= 60) return false
    seen.add(key); ids.add(record.id); counts.set(record.playerKey, count + 1); return true
  }).slice(0, 200)
}
export function mergeSnapshots(current: CompareSnapshot[], incoming: CompareSnapshot[]) {
  const seen = new Set(current.map(fingerprint))
  const additions = incoming.filter((record) => {
    const key = fingerprint(record); if (seen.has(key)) return false
    seen.add(key); return true
  })
  return { snapshots: boundSnapshots([...current, ...additions]), added: additions.length }
}
export function historyRecords(records: CompareSnapshot[], identity: string) {
  return records.filter((record) => record.playerKey === identity).sort((a, b) =>
    (a.capturedAt || a.savedAt).localeCompare(b.capturedAt || b.savedAt) || a.savedAt.localeCompare(b.savedAt) || a.id.localeCompare(b.id))
}
export function recordLabel(record: CompareSnapshot) { return record.capturedAt ? dateLabel(record.capturedAt) : `日期未知 / 保存于 ${dateLabel(record.savedAt)}` }

export function comparePath(regionId: number, unionId: string, memberId: string) {
  return `/player-compare?${new URLSearchParams({ region: String(regionId), union: unionId, member: memberId })}`
}
export function readCompareSeed(params: URLSearchParams) {
  const region = params.get('region'), union = params.get('union'), member = params.get('member')
  if (!region && !union && !member) return null
  if (!region || !/^\d{1,9}$/.test(region) || Number(region) < 1 || !union?.trim() || union.length > 100 || !member?.trim() || member.length > 150) throw new Error('无效的玩家对比入口')
  return { regionId: Number(region), unionId: union, memberId: member }
}
