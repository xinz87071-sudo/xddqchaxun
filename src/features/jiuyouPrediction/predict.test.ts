import { describe, expect, it } from 'vitest'
import type { JiuyouAllianceRow, JiuyouCapture, JiuyouGroupCapture } from '../../localData/types'
import { alliance, capture, cleanWeek1Capture, group, LETTERS, week4Inputs } from './fixtures.test-support'
import {
  jiuyouPredictionFilename,
  predictionNotes,
  predictJiuyouNextWeek,
  resolveJiuyouPredictionSource,
} from './predict'

function findMember(prediction: ReturnType<typeof predictJiuyouNextWeek>, unionId: string) {
  for (const g of prediction.groups) {
    const member = g.members.find((m) => m.unionId === unionId)
    if (member) return { group: g, member }
  }
  return null
}

describe('九幽下周分组预测规则', () => {
  it('第4周复原批次并连续轮排，忽略无关半区、未发布和目标周数据', () => {
    const [first, second, source] = week4Inputs()
    const data = predictJiuyouNextWeek(source, 4, [second, first])
    expect(data.week4Method).toBe('cohorts')
    const groups = data.groups.filter(g => g.tier === 'divine')
    expect(groups.map(g => g.members.length)).toEqual([12, 12, 12, 12, 12])
    const ids = groups.flatMap(g => g.members.map(r => r.unionId))
    expect(new Set(ids).size).toBe(60)
    for (const [start, size, offset] of [[0, 24, 1], [24, 12, 4], [36, 12, 2], [48, 12, 0]]) {
      expect(findMember(data, 'u' + start)?.group.label).toBe('神威' + LETTERS[offset])
      expect(groups.map(g => g.members.filter(m => {
        const id = Number(m.unionId.slice(1))
        return id >= start && id < start + size
      }).length)).toEqual(groups.map((_, i) => Math.floor(size / 5) + Number((i + 5 - offset) % 5 < size % 5)))
    }
    const other = { ...first, id: 'other', createdAt: '2027', groups: [] }
    expect(predictJiuyouNextWeek(source, 4, [first, second, { ...other, weekIndex: 4 },
      { ...other, half: 'upper' }, { ...other, eventMonth: '2026-11' }, { ...other, zone: 2 },
      { ...other, publishedAt: null }, { ...other, status: 'pending_review' }])).toEqual(data)
    second.groups.find(g => g.tier === 'elite')!.alliances[5].weeklyPoints = null
    expect(predictJiuyouNextWeek(source, 4, [first, second]).week4Method).toBe('seed')
    expect(predictJiuyouNextWeek(source, 4, [first, { ...second, publishedAt: null }]).week4Method).toBe('balanced')
    source.groups[0].alliances.pop()
    expect(() => predictJiuyouNextWeek(source, 4, [first, second])).toThrow(/48/)
  })

  it('从第 1 周快照预测第 2 周：原神威按战力循环、晋升 12 盟按周榜序循环、精锐按 overallRank 循环', () => {
    const prediction = predictJiuyouNextWeek(cleanWeek1Capture())
    expect(prediction.fromWeek).toBe(1)
    expect(prediction.targetWeek).toBe(2)
    expect(prediction.divineGroupCount).toBe(3)
    expect(prediction.eliteGroupCount).toBe(8)
    expect(prediction.promotionMode).toBe('board')
    expect(prediction.divineOffset).toBe(0)

    // 周榜前 12：积分降序（20,20,19,19,...），其顺序即晋升顺序
    expect(prediction.promoted.map((p) => p.unionId)).toEqual(
      Array.from({ length: 12 }, (_, i) => `u${2000 + i}`),
    )
    // 晋升 12 盟从神威A起循环：1→A、2→B、3→C、4→A ...
    expect(prediction.promoted.map((p) => p.targetGroup)).toEqual([
      '神威A', '神威B', '神威C', '神威A', '神威B', '神威C',
      '神威A', '神威B', '神威C', '神威A', '神威B', '神威C',
    ])

    // 原神威：power 最大的 u1000 去神威A，第二去神威B，第三去神威C，第四回神威A
    expect(findMember(prediction, 'u1000')?.group.label).toBe('神威A')
    expect(findMember(prediction, 'u1001')?.group.label).toBe('神威B')
    expect(findMember(prediction, 'u1002')?.group.label).toBe('神威C')
    expect(findMember(prediction, 'u1003')?.group.label).toBe('神威A')
    expect(findMember(prediction, 'u1000')?.member.source).toBe('原神威')

    // 精锐未晋升者按 overallRank 升序循环到 8 个精锐组
    expect(findMember(prediction, 'u2012')?.group.label).toBe('精锐A')
    expect(findMember(prediction, 'u2013')?.group.label).toBe('精锐B')
    expect(findMember(prediction, 'u2020')?.group.label).toBe('精锐A')
    expect(findMember(prediction, 'u2000')?.group.tier).toBe('divine') // 已晋升到神威
    expect(findMember(prediction, 'u2000')?.member.source).toBe('精锐晋升')

    // 组内按战力排种子
    for (const g of prediction.groups) {
      expect(g.members.map((m) => m.seed)).toEqual(g.members.map((_, i) => i + 1))
      for (let i = 1; i < g.members.length; i += 1) {
        expect(g.members[i - 1].power).toBeGreaterThanOrEqual(g.members[i].power)
      }
    }
  })

  it('第 4 周缺历史时仍从 B 起排，预留晋升名额，5 组均为 12 盟', () => {
    const divine: JiuyouAllianceRow[] = []
    for (let i = 0; i < 48; i += 1) divine.push(alliance(3000 + i, { name: `神威${i}`, power: String((800 - i) * 1e12) }))
    const elite: JiuyouAllianceRow[] = []
    for (let i = 0; i < 84; i += 1) {
      elite.push(alliance(4000 + i, {
        name: `精锐${i}`,
        score: i < 12 ? 20 : 5,
        power: String((500 - i) * 1e12),
        overallRank: i < 12 ? null : i - 11,
      }))
    }
    const groups: JiuyouGroupCapture[] = []
    for (let g = 0; g < 4; g += 1) groups.push(group('divine', `神威${LETTERS[g]}`, divine.slice(g * 12, g * 12 + 12)))
    for (let g = 0; g < 7; g += 1) groups.push(group('elite', `精锐${LETTERS[g]}`, elite.slice(g * 12, g * 12 + 12)))
    const prediction = predictJiuyouNextWeek(capture({ weekIndex: 3, resultWeekIndex: 3, groups }))
    expect(prediction.targetWeek).toBe(4)
    expect(prediction.divineGroupCount).toBe(5)
    expect(prediction.groups.slice(0, 5).map(g => g.members.length)).toEqual([12, 12, 12, 12, 12])
    expect(predictionNotes(prediction).join(' ')).toContain('历史不足')
    expect(prediction.divineOffset).toBe(1)
    expect(findMember(prediction, 'u3000')?.group.label).toBe('神威B')
    expect(findMember(prediction, 'u3001')?.group.label).toBe('神威C')
    expect(findMember(prediction, 'u3004')?.group.label).toBe('神威A')
    // 晋升 12 盟仍独立从神威A起排
    expect(prediction.promoted[0].targetGroup).toBe('神威A')
    expect(prediction.promoted[4].targetGroup).toBe('神威E')
    expect(prediction.promoted[5].targetGroup).toBe('神威A')

    elite.slice(0, 12).forEach((row, i) => Object.assign(row, { score: 0, overallRank: 49 + i }))
    const estimated = predictJiuyouNextWeek(capture({ weekIndex: 3, resultWeekIndex: 3, groups }))
    expect(estimated.promotionMode).toBe('preslotted')
    expect(predictionNotes(estimated).join(' ')).toMatch(/占位.*第 4 周/)
    expect(estimated.promoted[0].targetGroup).toBe('神威A')
  })

  it('兼容快照中 12 个 0 分晋升占位盟（preslotted 形态）', () => {
    const divine: JiuyouAllianceRow[] = []
    for (let i = 0; i < 36; i += 1) divine.push(alliance(5000 + i, { name: `神威${i}`, power: String((500 - i) * 1e12) }))
    const promoted: JiuyouAllianceRow[] = []
    for (let i = 0; i < 12; i += 1) {
      promoted.push(alliance(6000 + i, { name: `占位晋升${i}`, score: 0, overallRank: 37 + i, power: String((280 - i) * 1e12) }))
    }
    const remaining: JiuyouAllianceRow[] = []
    for (let i = 0; i < 81; i += 1) {
      remaining.push(alliance(7000 + i, {
        name: `精锐留${i}`,
        score: 11 - (i % 10),
        overallRank: i + 1,
        power: String((240 - i) * 1e12),
      }))
    }
    const groups: JiuyouGroupCapture[] = []
    for (let g = 0; g < 3; g += 1) groups.push(group('divine', `神威${LETTERS[g]}`, divine.slice(g * 12, g * 12 + 12)))
    // 第 2 周精锐 8 组：93 个盟（5 组 12 人 + 3 组 11 人），其中 12 个为 0 分占位晋升盟
    const eliteAll = [...promoted, ...remaining]
    const sizes = [12, 12, 12, 12, 12, 11, 11, 11]
    let cursor = 0
    for (let g = 0; g < sizes.length; g += 1) {
      groups.push(group('elite', `精锐${LETTERS[g]}`, eliteAll.slice(cursor, cursor + sizes[g])))
      cursor += sizes[g]
    }
    const snapshot = capture({ weekIndex: 2, resultWeekIndex: 2, groups })
    const prediction = predictJiuyouNextWeek(snapshot)
    expect(prediction.promotionMode).toBe('preslotted')
    expect(prediction.divineGroupCount).toBe(4)
    expect(prediction.eliteGroupCount).toBe(7)
    expect(prediction.promoted.map((p) => p.name)).toEqual(
      Array.from({ length: 12 }, (_, i) => `占位晋升${i}`),
    )
    expect(prediction.promoted.slice(0, 5).map((p) => p.targetGroup)).toEqual([
      '神威A', '神威B', '神威C', '神威D', '神威A',
    ])
    expect(findMember(prediction, 'u5000')?.group.label).toBe('神威A')
    expect(findMember(prediction, 'u5001')?.group.label).toBe('神威B')
  })
})

describe('预测数据完整性', () => {
  it('普通零分尾部即使恰好有 12 盟，也不应取代周榜前 12；分组不重不漏', () => {
    const data = cleanWeek1Capture()
    for (const row of data.groups.at(-1)!.alliances) row.score = 0
    const prediction = predictJiuyouNextWeek(data)
    expect(prediction.promotionMode).toBe('board')
    expect(prediction.promoted.every(row => row.score > 0)).toBe(true)
    expect(prediction.groups.flatMap(g => g.members.map(m => m.unionId)).sort())
      .toEqual(data.groups.flatMap(g => g.alliances.map(a => a.unionId)).sort())
  })

  it('缺失积分、部分重叠占位、重复妖盟、缺失战力或排名均不出图', () => {
    const data = cleanWeek1Capture()
    const row = data.groups.at(-1)!.alliances[0]
    row.score = null
    expect(() => predictJiuyouNextWeek(data)).toThrow(/积分不完整/)
    row.score = 0
    row.overallRank = 1
    expect(() => predictJiuyouNextWeek(data)).toThrow(/占位/)
    row.score = 1
    row.overallRank = null
    expect(() => predictJiuyouNextWeek(data)).toThrow(/排名缺失/)
    row.power = null
    expect(() => predictJiuyouNextWeek(data)).toThrow(/战力/)
    row.power = '123'
    row.unionId = data.groups[0].alliances[0].unionId
    expect(() => predictJiuyouNextWeek(data)).toThrow(/重复妖盟/)
  })

  it('不允许未审核、未结算、决赛或跨周预测', () => {
    const data = cleanWeek1Capture()
    expect(() => predictJiuyouNextWeek({ ...data, status: 'pending_review' })).toThrow(/已确认/)
    expect(() => predictJiuyouNextWeek({ ...data, hasSettledScores: false })).toThrow(/已结算/)
    expect(() => predictJiuyouNextWeek({ ...data, half: 'final' })).toThrow(/常规周/)
    expect(() => predictJiuyouNextWeek(data, 3)).toThrow(/下一周/)
  })
})

describe('九幽预测快照选择与文件名', () => {
  it('取该区服该半区最新已结算且小于第 4 周的常规周快照', () => {
    const captures: JiuyouCapture[] = [
      capture({ id: 'w1', weekIndex: 1, resultWeekIndex: 1 }),
      capture({ id: 'w2', weekIndex: 2, resultWeekIndex: 2 }),
      capture({ id: 'w2-final', weekIndex: 2, half: 'final', resultWeekIndex: 2 }),
      capture({ id: 'w3-pending', weekIndex: 3, status: 'pending_review' }),
      capture({ id: 'w3-unsettled', weekIndex: 3, hasSettledScores: false }),
      capture({ id: 'w2-other-half', weekIndex: 2, half: 'upper' }),
      capture({ id: 'w2-other-month', weekIndex: 2, eventMonth: '2026-11' }),
    ]
    const source = resolveJiuyouPredictionSource(captures, { eventMonth: '2026-12', zone: 1, half: 'lower' })
    expect(source.capture?.id).toBe('w2')
    expect(source.message).toContain('第 2 周快照预测第 3 周')

    const noZone = resolveJiuyouPredictionSource(captures, { eventMonth: '2026-12', zone: null, half: 'lower' })
    expect(noZone.capture).toBeNull()
    expect(noZone.message).toContain('选择月份和战区')
  })

  it('最新已到第 4 周时提示常规赛已结束', () => {
    const captures = [
      capture({ id: 'w3', weekIndex: 3, resultWeekIndex: 3 }),
      capture({ id: 'w4', weekIndex: 4, resultWeekIndex: 4 }),
    ]
    const source = resolveJiuyouPredictionSource(captures, { eventMonth: '2026-12', zone: 1, half: 'lower' })
    expect(source.capture).toBeNull()
    expect(source.message).toContain('常规赛已结束')
  })

  it('预测图文件名包含月份、目标周、区服与半区', () => {
    const prediction = predictJiuyouNextWeek(cleanWeek1Capture())
    expect(jiuyouPredictionFilename(prediction)).toBe('九幽预测_2026-12_第2周_区1_下半区.png')
  })
})
