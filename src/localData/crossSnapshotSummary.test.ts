import { describe, expect, it } from 'vitest'
import { buildCrossSnapshotSummary } from './crossSnapshotSummary'

describe('cross snapshot CSV summary', () => {
  it('builds a lightweight snapshot without losing large power values', () => {
    const csv = [
      'union_rank,union_name,unionId,serverId,server_text,union_fight_text,union_fight_raw,amount,leaderName,cross',
      '1,"问鼎,一盟",3111851001,311185,金星5,274.04万亿,274037159021319,65,盟主甲,True',
      '2,云游,3111861002,311186,,150.18万亿,150182284932723,60,盟主乙,False',
    ].join('\n')
    const region = {
      id: 408,
      name: '金星5-泰威16',
      display_name: '金星5-泰威16',
      bid: 311185,
      eid: 311216,
      sort_order: 408,
    }

    const snapshot = buildCrossSnapshotSummary(csv, region, '2026-08-01T08:30:00.000Z')

    expect(snapshot).toMatchObject({
      regionId: 408,
      region,
      output: {
        createdAt: '2026-08-01T08:30:00.000Z',
        crossServerCount: 32,
        unionCount: 2,
        topN: 2,
        memberCount: 125,
        topUnions: [
          {
            union_rank: 1,
            union_name: '问鼎,一盟',
            unionId: '3111851001',
            serverId: 311185,
            server_text: '金星5',
            union_fight_text: '274.04万亿',
            union_fight_raw: '274037159021319',
            amount: 65,
            leaderName: '盟主甲',
            cross: true,
          },
          {
            union_rank: 2,
            union_name: '云游',
            unionId: '3111861002',
            serverId: 311186,
            union_fight_raw: '150182284932723',
            amount: 60,
            leaderName: '盟主乙',
            cross: false,
          },
        ],
      },
    })
    expect(snapshot?.output.crossServers).toEqual(
      Array.from({ length: 32 }, (_, index) => 311185 + index),
    )
  })

  it('returns null when the CSV contains no alliance rows', () => {
    expect(
      buildCrossSnapshotSummary(
        'union_rank,union_name,unionId,serverId,union_fight_raw,amount',
        { id: 408, name: '金星5-泰威16', bid: 311185, eid: 311216 },
        '2026-08-01T08:30:00.000Z',
      ),
    ).toBeNull()
  })
})
