import type { JiuyouAllianceRow, JiuyouCapture, JiuyouTier } from '../../localData/types.ts'
import { week4Draw, type Week4Method } from './week4.ts'

/**
 * 九幽争霸 第 2-4 周分组预测（管理端预览、批量导出和服务端发布共用）。
 *
 * 规则：
 * 1. 原神威：按快照 power 降序循环分配到下周神威组（组数 = 本周 + 1）；
 *    第 4 周按晋升批次从新到旧连续轮排，优先使用同月同半区前两周历史。
 * 2. 精锐晋升 12 盟：按精锐周榜顺序（周榜积分降序，同分战力降序）取前 12，
 *    按周榜顺序循环分配，独立从神威A起排。
 * 3. 精锐未晋升者：按快照 overallRank 升序（同分战力降序）循环分配到新精锐组
 *    （组数 = 本周 - 1）。
 * 4. 组内种子按战力降序。
 *
 * 兼容两种历史快照形态：
 * - board：快照积分完整，晋升盟 = 精锐周榜前 12；
 * - preslotted：快照中 12 个精锐 score 为 0 且 overallRank 占位重复，
 *   取这 12 个 0 分精锐按 overallRank 占位名次近似排序（真实周榜积分未落库）。
 */

export type JiuyouPredictableHalf = 'upper' | 'lower'
export type JiuyouPredictionPromotionMode = 'board' | 'preslotted'

export interface JiuyouPredictionPromoted {
  rank: number
  unionId: string
  name: string
  power: number
  score: number
  overallRank: number | null
  targetGroup: string
}

export interface JiuyouPredictionMember {
  seed: number
  unionId: string
  name: string
  power: number
  source: '原神威' | '精锐晋升' | '原精锐'
  sourceRank: number
}

export interface JiuyouPredictionGroup {
  label: string
  tier: JiuyouTier
  members: JiuyouPredictionMember[]
}

export interface JiuyouNextWeekPrediction {
  eventMonth: string
  zone: number
  half: JiuyouPredictableHalf
  fromWeek: number
  targetWeek: number
  divineGroupCount: number
  eliteGroupCount: number
  promotionMode: JiuyouPredictionPromotionMode
  divineOffset: number
  week4Method?: Week4Method
  promoted: JiuyouPredictionPromoted[]
  groups: JiuyouPredictionGroup[]
}

export type JiuyouPosterGroup = Omit<JiuyouPredictionGroup, 'members'> & {
  members: (Omit<JiuyouPredictionMember, 'unionId'> & { guildPath?: string })[]
}
export type JiuyouPosterData = Omit<JiuyouNextWeekPrediction, 'promoted' | 'groups'> & { groups: JiuyouPosterGroup[] }
export type JiuyouPublicForecast = JiuyouPosterData & { generatedAt: string }

type PredictionInput = Omit<JiuyouCapture, 'publishedAt'> & { publishedAt?: string | null }

export interface JiuyouPredictionSource {
  capture: PredictionInput | null
  message: string
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

export function jiuyouAlliancePower(alliance: Pick<JiuyouAllianceRow, 'power'>): number {
  const parsed = Number(alliance.power ?? 0)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

export function formatJiuyouPredictionPower(power: number): string {
  if (!Number.isFinite(power) || power <= 0) return '—'
  if (power >= 1e12) return `${(power / 1e12).toFixed(2)}万亿`
  if (power >= 1e8) return `${(power / 1e8).toFixed(2)}亿`
  return String(Math.round(power))
}

function tierGroups(capture: JiuyouCapture, tier: JiuyouTier) {
  return capture.groups
    .filter((group) => group.tier === tier)
    .slice()
    .sort((left, right) => left.groupLabel.localeCompare(right.groupLabel))
}

function tierAlliances(capture: JiuyouCapture, tier: JiuyouTier): JiuyouAllianceRow[] {
  return tierGroups(capture, tier).flatMap((group) => group.alliances)
}

function groupPrefix(capture: JiuyouCapture, tier: JiuyouTier, fallback: string): string {
  for (const group of tierGroups(capture, tier)) {
    const match = /^(.*?)([A-Z]+)$/.exec(group.groupLabel)
    if (match && match[1]) return match[1]
  }
  return fallback
}

// 同战力时按 ID 破平局，避免浏览器语言和离线脚本的排序不同。
function byPower(left: { power: string | number | null; unionId: string }, right: typeof left): number {
  return Number(right.power) - Number(left.power)
    || (left.unionId < right.unionId ? -1 : left.unionId > right.unionId ? 1 : 0)
}

export function pickJiuyouPromoted(
  capture: JiuyouCapture,
): { promoted: JiuyouAllianceRow[]; mode: JiuyouPredictionPromotionMode } {
  const elite = tierAlliances(capture, 'elite')
  if (elite.length < 12 || elite.some((row) => row.score == null || !Number.isInteger(row.score) || row.score < 0)) {
    throw new Error('精锐周榜积分不完整，无法确认晋升名单')
  }
  const zeroScore = elite.filter((row) => row.score === 0)
  const ranked = new Set(elite.filter(row => row.score !== 0).map(row => row.overallRank))
  const overlaps = new Set(zeroScore.map(row => row.overallRank).filter(rank => rank != null && rank > 0 && ranked.has(rank)))
  if (zeroScore.length === 12 && overlaps.size === 12) {
    return { promoted: zeroScore.sort((a, b) => a.overallRank! - b.overallRank!), mode: 'preslotted' }
  }
  if (overlaps.size || elite.length - zeroScore.length < 12) {
    throw new Error('周榜占位数据不完整，无法可靠识别晋升的 12 个妖盟')
  }
  elite.sort((a, b) => b.score! - a.score! || byPower(a, b))
  return { promoted: elite.slice(0, 12), mode: 'board' }
}

/**
 * 用第 W 周采集快照预测第 W+1 周分组。
 */
export function predictJiuyouNextWeek(
  input: PredictionInput, targetWeek?: number, history: PredictionInput[] = [],
): JiuyouNextWeekPrediction {
  const capture: JiuyouCapture = { ...input, publishedAt: input.publishedAt ?? null }
  if (capture.half !== 'upper' && capture.half !== 'lower') {
    throw new Error('只有上下半区常规周采集可以做下周分组预测')
  }
  const half: JiuyouPredictableHalf = capture.half
  const week = capture.weekIndex
  const target = targetWeek ?? week + 1
  if (capture.status !== 'confirmed' || !capture.hasSettledScores) throw new Error('请选择已确认且已结算的常规周快照')
  if (!Number.isInteger(week) || week < 1 || week >= 4 || target !== week + 1) {
    throw new Error(capture.eventMonth + ' 第 ' + week + ' 周没有下一周常规赛可预测')
  }
  const divine = tierAlliances(capture, 'divine')
  const elite = tierAlliances(capture, 'elite')
  if (!divine.length || !elite.length) {
    throw new Error('采集快照缺少神威或精锐分组')
  }

  const all = [...divine, ...elite]
  if (all.some(a => !a.unionId?.trim() || !jiuyouAlliancePower(a)) || new Set(all.map(a => a.unionId)).size !== all.length) {
    throw new Error('快照中存在重复妖盟或缺失战力，请核对采集数据')
  }
  if (capture.groups.some(group => !group.groupLabel || !group.alliances.length) ||
      new Set(capture.groups.map(group => group.groupLabel)).size !== capture.groups.length) {
    throw new Error('快照含空分组或重复分组，请核对采集数据')
  }
  const divineGroupCount = tierGroups(capture, 'divine').length + 1
  const eliteGroupCount = tierGroups(capture, 'elite').length - 1
  if (divineGroupCount !== week + 2 || eliteGroupCount < 1 || eliteGroupCount > LETTERS.length) {
    throw new Error('采集快照分组数量异常')
  }

  const divinePrefix = groupPrefix(capture, 'divine', '神威')
  const elitePrefix = groupPrefix(capture, 'elite', '精锐')
  if (divinePrefix === elitePrefix) throw new Error('神威与精锐组名前缀冲突，请核对采集数据')
  const divineLabels = Array.from({ length: divineGroupCount }, (_, index) => `${divinePrefix}${LETTERS[index]}`)
  const eliteLabels = Array.from({ length: eliteGroupCount }, (_, index) => `${elitePrefix}${LETTERS[index]}`)

  const { promoted, mode } = pickJiuyouPromoted(capture)
  const promotedIds = new Set(promoted.map((alliance) => alliance.unionId))
  const buckets = new Map<string, JiuyouPredictionMember[]>()
  for (const label of [...divineLabels, ...eliteLabels]) buckets.set(label, [])

  // sourceRank 仍是原神威战力名次，落组位置另由第 4 周分批模型计算。
  const divineOffset = target === 4 ? 1 : 0
  const oldDivine = divine.sort(byPower)
  const draw = target === 4 ? week4Draw(capture, history, oldDivine) : null
  oldDivine.forEach((alliance, index) => {
    const label = divineLabels[draw ? draw.positions.get(alliance.unionId)! : index % divineGroupCount]
    buckets.get(label)!.push({
      seed: 0,
      unionId: alliance.unionId,
      name: alliance.name,
      power: jiuyouAlliancePower(alliance),
      source: '原神威',
      sourceRank: index + 1,
    })
  })

  // 晋升 12 盟：周榜顺序循环，独立从神威A起排。
  const promotedOut: JiuyouPredictionPromoted[] = []
  promoted.forEach((alliance, index) => {
    const label = divineLabels[index % divineGroupCount]
    buckets.get(label)!.push({
      seed: 0,
      unionId: alliance.unionId,
      name: alliance.name,
      power: jiuyouAlliancePower(alliance),
      source: '精锐晋升',
      sourceRank: index + 1,
    })
    promotedOut.push({
      rank: index + 1,
      unionId: alliance.unionId,
      name: alliance.name,
      power: jiuyouAlliancePower(alliance),
      score: alliance.score ?? 0,
      overallRank: alliance.overallRank,
      targetGroup: label,
    })
  })

  if (draw && divineLabels.some(label => buckets.get(label)!.length !== 12)) {
    throw new Error('第 4 周神威分组人数异常，已停止生成')
  }
  // 精锐未晋升者：overallRank 升序（同分战力降序）循环。
  const remainingElite = elite.filter(alliance => !promotedIds.has(alliance.unionId))
  if (remainingElite.length < eliteGroupCount || remainingElite.some(row => !Number.isInteger(row.overallRank) || row.overallRank! < 1)) {
    throw new Error('未晋升精锐人数不足或排名缺失，无法计算下周分组')
  }
  remainingElite.sort((a, b) => a.overallRank! - b.overallRank! || byPower(a, b))
  remainingElite.forEach((alliance, index) => {
    const label = eliteLabels[index % eliteGroupCount]
    buckets.get(label)!.push({
      seed: 0,
      unionId: alliance.unionId,
      name: alliance.name,
      power: jiuyouAlliancePower(alliance),
      source: '原精锐',
      sourceRank: index + 1,
    })
  })

  const groups: JiuyouPredictionGroup[] = [
    ...divineLabels.map((label) => ({ label, tier: 'divine' as const })),
    ...eliteLabels.map((label) => ({ label, tier: 'elite' as const })),
  ].map(({ label, tier }) => {
    const members = (buckets.get(label) ?? [])
      .sort(byPower)
      .map((member, index) => ({ ...member, seed: index + 1 }))
    return { label, tier, members }
  })

  return {
    eventMonth: capture.eventMonth,
    zone: capture.zone,
    half,
    fromWeek: week,
    targetWeek: target,
    divineGroupCount,
    eliteGroupCount,
    promotionMode: mode,
    divineOffset,
    ...(draw && { week4Method: draw.method }),
    promoted: promotedOut,
    groups,
  }
}

function halfLabel(half: JiuyouPredictableHalf): string {
  return half === 'upper' ? '上半区' : '下半区'
}

/**
 * 从管理页已加载的采集列表里选出某个（月份、战区、半区）用于预测的最新快照。
 * 最新已结算的是第 4 周时，说明常规赛已结束，不再给出下周预测。
 */
export function resolveJiuyouPredictionSource(
  captures: PredictionInput[],
  input: { eventMonth: string; zone: number | null; half: JiuyouPredictableHalf },
): JiuyouPredictionSource {
  if (!input.eventMonth || input.zone == null) {
    return { capture: null, message: '先在上方筛选中选择月份和战区' }
  }
  const settled = captures.filter((capture) => (
    capture.eventMonth === input.eventMonth
    && capture.zone === input.zone
    && capture.half === input.half
    && (capture.half === 'upper' || capture.half === 'lower')
    && capture.status === 'confirmed'
    && capture.hasSettledScores
    && capture.weekIndex >= 1
    && capture.weekIndex <= 4
  ))
  const label = halfLabel(input.half)
  if (!settled.length) {
    return { capture: null, message: `${input.eventMonth} 第 ${input.zone} 战区${label}暂无已确认且已结算的常规周快照` }
  }
  const latestWeek = Math.max(...settled.map((capture) => capture.weekIndex))
  if (latestWeek >= 4) {
    return { capture: null, message: `${input.eventMonth} 第 ${input.zone} 战区${label}常规赛已结束（已到第 4 周），无可预测的下一周` }
  }
  const candidates = settled
    .filter((capture) => capture.weekIndex === latestWeek)
    .sort((left, right) => (
      Number(right.resultWeekIndex === right.weekIndex) - Number(left.resultWeekIndex === left.weekIndex)
      || right.groups.length - left.groups.length
      || (right.createdAt || '').localeCompare(left.createdAt || '')
    ))
  const capture = candidates[0]
  return {
    capture,
    message: `将用第 ${capture.weekIndex} 周快照预测第 ${capture.weekIndex + 1} 周（${input.eventMonth} 第 ${input.zone} 战区${label}）`,
  }
}

export function predictionNotes(prediction: JiuyouPosterData): string[] {
  const notes: string[] = []
  if (prediction.promotionMode === 'preslotted') notes.push('周榜积分缺失，晋升顺序按占位名次估算，落组仅供参考。')
  if (prediction.week4Method === 'balanced') notes.push('第 4 周历史不足，已预留晋升名额，按战力均衡分组。')
  if (prediction.week4Method === 'seed') notes.push('第 4 周分批轮排，部分晋升积分缺失，按组内种子估算。')
  if (prediction.week4Method === 'cohorts') notes.push('第 4 周按晋升批次和积分推算，神威每组 12 盟。')
  if (prediction.fromWeek === 1) notes.push('首周排名可能受上月结算影响。')
  return notes
}

export function jiuyouPredictionFilename(prediction: JiuyouPosterData): string {
  return `九幽预测_${prediction.eventMonth}_第${prediction.targetWeek}周_区${prediction.zone}_${prediction.half === 'upper' ? '上半区' : '下半区'}.png`
}
