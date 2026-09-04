import type { JiuyouCapture, JiuyouHalf, JiuyouTier } from './jiuyou.ts'

export type JiuyouMatchExportScope = 'zone' | JiuyouHalf

export interface JiuyouMatchExportRequest {
  eventMonth: string
  weekIndex: number
  zone: number
  scope: JiuyouMatchExportScope
}

export interface JiuyouMatchExportPayload {
  eventMonth: string
  weekIndex: number
  zone: number
  halves: Array<{
    half: JiuyouHalf
    groups: Array<{
      groupLabel: string
      tier: JiuyouTier
      alliances: Array<{
        seedRank: number
        name: string
        power: string
        score: number
      }>
    }>
  }>
}

function requestedHalves(scope: JiuyouMatchExportScope): JiuyouHalf[] {
  if (scope === 'zone') return ['upper', 'lower']
  if (scope === 'upper' || scope === 'lower' || scope === 'final') return [scope]
  throw new Error('导出范围无效')
}

function latestCapturesByHalf(captures: JiuyouCapture[]): Map<JiuyouHalf, JiuyouCapture> {
  const latest = new Map<JiuyouHalf, JiuyouCapture>()
  for (const capture of captures) {
    const previous = latest.get(capture.half)
    if (!previous || capture.createdAt > previous.createdAt) latest.set(capture.half, capture)
  }
  return latest
}

function validPower(value: string | null): value is string {
  return typeof value === 'string' && /^\d+$/.test(value)
}

function scoreForExport(value: number | null, weekIndex: number): number {
  if (value == null && weekIndex === 1) return 0
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error('存在缺失积分，无法导出对阵表')
  }
  return value
}

export function buildJiuyouMatchExportPayload(
  captures: JiuyouCapture[],
  request: JiuyouMatchExportRequest,
): JiuyouMatchExportPayload {
  if (!/^\d{4}-\d{2}$/.test(request.eventMonth)) throw new Error('活动月份无效')
  if (!Number.isInteger(request.weekIndex) || request.weekIndex < 1 || request.weekIndex > 4) {
    throw new Error('周次无效')
  }
  if (!Number.isInteger(request.zone) || request.zone < 1) throw new Error('战区无效')

  const wantedHalves = requestedHalves(request.scope)
  const scoped = captures.filter((capture) => (
    capture.eventMonth === request.eventMonth
    && capture.weekIndex === request.weekIndex
    && capture.zone === request.zone
    && wantedHalves.includes(capture.half)
  ))
  const selected = latestCapturesByHalf(scoped)
  const halves = wantedHalves.map((half) => {
    const capture = selected.get(half)
    if (!capture) throw new Error(`缺少${half === 'upper' ? '上半区' : half === 'lower' ? '下半区' : '九幽决赛'}分组记录`)
    return {
      half,
      groups: capture.groups.map((group) => ({
        groupLabel: group.groupLabel,
        tier: group.tier,
        alliances: group.alliances.map((alliance) => {
          if (!alliance.name.trim()) throw new Error('存在缺失妖盟名，无法导出对阵表')
          const power = alliance.power
          if (!validPower(power)) throw new Error('存在缺失妖力，无法导出对阵表')
          return {
            seedRank: alliance.seedRank,
            name: alliance.name,
            power,
            score: scoreForExport(alliance.score, request.weekIndex),
          }
        }),
      })),
    }
  })

  return {
    eventMonth: request.eventMonth,
    weekIndex: request.weekIndex,
    zone: request.zone,
    halves,
  }
}

export function jiuyouMatchExportFilename(request: JiuyouMatchExportRequest) {
  const scope = request.scope === 'zone'
    ? '整战区'
    : request.scope === 'upper'
      ? '上半区'
      : request.scope === 'lower'
        ? '下半区'
        : '九幽决赛'
  return `九幽对阵表-${request.eventMonth}-第${request.weekIndex}周-第${request.zone}战区-${scope}.xlsx`
}
