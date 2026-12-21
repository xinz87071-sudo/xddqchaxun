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

/** Three published snapshots. W1/W2 promotion points are cleared, W3 board is complete. */
export function week4Inputs(): JiuyouCapture[] {
  return [1, 2, 3].map(n => {
    const groups: JiuyouGroupCapture[] = []
    const count = n + 1
    for (let j = 0; j < count; j++) {
      const rows = Array.from({ length: 12 }, (_, seed) => {
        const id = seed * count + j
        return alliance(id, { seedRank: seed + 1, power: String(5000 - id) })
      })
      groups.push(group('divine', '神威' + LETTERS[j], rows))
    }
    for (let j = 0; j < 12 - count; j++) {
      const rows = Array.from({ length: 12 }, (_, seed) => {
        const index = seed * (12 - count) + j
        const id = count * 12 + index
        const promoted = n < 3 && index < 12
        return alliance(id, { seedRank: seed + 1, power: String(5000 - id), score: promoted ? 0 :
          n === 1 ? 11 : n === 2 ? 10 : index < 12 ? 22 : 8,
          weeklyPoints: promoted ? null : 12 - seed, overallRank: index + 1 })
      })
      groups.push(group('elite', '精锐' + LETTERS[j], rows))
    }
    return capture({ id: 'w' + n, weekIndex: n, resultWeekIndex: n, publishedAt: '2026-12-0' + n + 'T00:00:00Z',
      hasSettledScores: n !== 1, groups })
  })
}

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
