import type { JiuyouAllianceRow, JiuyouCapture, JiuyouGroupCapture, JiuyouTier } from '../../localData/types.ts'

export function alliance(index: number, overrides: Partial<JiuyouAllianceRow> = {}): JiuyouAllianceRow {
  return {
    seedRank: index + 1,
    unionId: `u${index}`,
    name: `妖盟${index}`,
    leaderName: '盟主',
    power: String(1_000_000_000_000 + index * 1_000_000_000),
    score: 10,
    overallRank: index + 1,
    ...overrides,
  }
}

export function group(tier: JiuyouTier, label: string, alliances: JiuyouAllianceRow[]): JiuyouGroupCapture {
  return { gameType: tier === 'divine' ? 2 : 1, groupId: 1, groupLabel: label, tier, alliances, factions: [] }
}

export const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

export function capture(overrides: Partial<JiuyouCapture> = {}): JiuyouCapture {
  return {
    id: 'capture-1',
    eventMonth: '2026-12',
    weekIndex: 1,
    resultWeekIndex: 1,
    createdAt: '2026-12-04T16:00:00Z',
    publishedAt: null,
    reviewedAt: null,
    status: 'confirmed',
    zone: 1,
    half: 'lower',
    detectedZone: 1,
    detectedHalf: 'lower',
    primaryGameType: 1,
    primaryGroupId: 200001,
    hasSettledScores: true,
    groups: [],
    ...overrides,
  }
}

/** 构造 week1 形态快照：24 神威（2 组）、108 精锐（9 组，前 12 名积分最高）。 */
export function cleanWeek1Capture(): JiuyouCapture {
  const divine: JiuyouAllianceRow[] = []
  for (let i = 0; i < 24; i += 1) divine.push(alliance(1000 + i, { name: `神威原${i}`, power: String((500 - i) * 1e12) }))
  const elite: JiuyouAllianceRow[] = []
  for (let i = 0; i < 108; i += 1) {
    // 前 12 名周榜积分最高（20 分递减，同分时按战力）；其余 13..108 名依次降低。
    const score = i < 12 ? 20 - Math.floor(i / 2) : 6 - Math.floor((i - 12) / 20)
    elite.push(alliance(2000 + i, {
      name: `精锐${i}`,
      score,
      power: String((300 - i) * 1e12 + (i < 12 ? (12 - i) * 1e9 : 0)),
      overallRank: i < 12 ? null : i - 11,
    }))
  }
  const groups: JiuyouGroupCapture[] = []
  for (let g = 0; g < 2; g += 1) groups.push(group('divine', `神威${LETTERS[g]}`, divine.slice(g * 12, g * 12 + 12)))
  for (let g = 0; g < 9; g += 1) groups.push(group('elite', `精锐${LETTERS[g]}`, elite.slice(g * 12, g * 12 + 12)))
  return capture({ groups })
}
