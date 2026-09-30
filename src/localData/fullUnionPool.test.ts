import { describe, expect, it } from 'vitest'
import {
  buildFullUnionRegionRows,
  buildFullUnionRoutingRegions,
  buildFullUnionSnapshots,
  mergeFullUnionMemberEvidenceResults,
  mergeRegistrationDiscoveryResults,
  mergeFullUnionResolvedNames,
  mergeFullUnionPoolHistory,
  mergeFullUnionRegions,
  resolveFullUnionGuild,
} from './fullUnionPool'

describe('full union pool adapter', () => {
  const index = {
    capturedAt: '2026-08-01T12:00:00+08:00',
    regions: [
      { id: 371, label: '蓬莱山1-方丈山12', size: 32, bandLabel: '32合区', min_sid: 1, max_sid: 2 },
      { id: 372, label: '瀛洲山1-昆仑山12', size: 16, bandLabel: '16合区', min_sid: 3, max_sid: 4 },
    ],
  }

  it('expands every mountain between the reference range endpoints', () => {
    const regions = buildFullUnionRegionRows({
      mountains: [
        { sid: 2, name: '方丈山' },
        { sid: 3, name: '瀛洲山' },
        { sid: 4, name: '泰山' },
      ],
      regions: [{
        id: 372,
        label: '方丈山13-泰山4',
        min_sid: 2,
        max_sid: 4,
        size: 32,
        bandLabel: '32合区',
      }],
    })

    expect(regions).toEqual([expect.objectContaining({
      id: 372,
      name: '方丈山13-瀛洲山-泰山4',
      display_name: '方丈山13-瀛洲山-泰山4',
    })])
  })

  it('fills unions missing from the current artifact with their latest historical result', () => {
    const merged = mergeFullUnionPoolHistory(
      {
        completedAt: '2026-09-09T10:00:00+08:00',
        results: [{
          status: 'success',
          union_id: '1',
          source_region_id: 371,
          alliance_name: '今日妖盟',
          total_power_raw: '300',
          queried_at: '2026-09-09T10:00:00+08:00',
        }],
      },
      [{
        status: 'success',
        union_id: '1',
        source_region_id: 371,
        alliance_name: '旧妖盟名称',
        total_power_raw: '250',
        queried_at: '2026-09-08T10:00:00+08:00',
      }, {
        status: 'success',
        union_id: '2',
        source_region_id: 371,
        alliance_name: '历史妖盟',
        total_power_raw: '200',
        queried_at: '2026-09-08T10:00:00+08:00',
      }],
    )

    const snapshots = buildFullUnionSnapshots({
      regions: [{ id: 371, label: '蓬莱1-方丈12' }],
    }, merged)

    expect(snapshots[0]?.output.topUnions?.map((row) => row.unionId)).toEqual(['1', '2'])
    expect(snapshots[0]?.output.topUnions?.[1]).toMatchObject({
      union_name: '历史妖盟',
      queried_at: '2026-09-08T10:00:00+08:00',
    })
  })

  it('replaces a stale cross snapshot placeholder with a resolved discovered name', () => {
    const merged = mergeFullUnionResolvedNames({
      results: [{
        status: 'success',
        union_id: '31201379940',
        source_region_id: 900,
        alliance_name: '妖盟 #31201379940',
        total_power_raw: '630207000000',
        member_count: 53,
      }],
    }, [{
      union_id: '31201379940',
      alliance_name: '👑豪门',
    }])

    expect(merged.results?.[0]?.alliance_name).toBe('👑豪门')
  })

  it('keeps a fresh game-collected name instead of overwriting it from discovery', () => {
    const merged = mergeFullUnionResolvedNames({
      results: [{
        status: 'success',
        union_id: '31201379940',
        source_region_id: 900,
        alliance_name: '当前真实名称',
      }],
    }, [{
      union_id: '31201379940',
      alliance_name: '发现记录名称',
    }])

    expect(merged.results?.[0]?.alliance_name).toBe('当前真实名称')
  })

  it('promotes a registration-only alliance into the cross snapshot stream', () => {
    const merged = mergeRegistrationDiscoveryResults({ completedAt: '2026-09-29T08:00:00Z', results: [] }, [{
      union_id: '31201379940', region_id: 900, server_id: 3120137, alliance_name: '👑豪门',
      total_power: '630207298611', member_count: 53, captured_at: '2026-09-29T08:01:22Z',
    }])

    expect(merged.results).toEqual([expect.objectContaining({
      status: 'success', union_id: '31201379940', source_region_id: 900, server_id: 3120137,
      alliance_name: '👑豪门', total_power_raw: '630207298611', member_count: 53, stale: true,
    })])
  })

  it('uses discovery as a fallback without replacing fresh collected metrics', () => {
    const merged = mergeRegistrationDiscoveryResults({ results: [{
      status: 'success', union_id: '31201379940', source_region_id: 900,
      alliance_name: '当前名称', total_power_raw: '700', member_count: 54,
    }] }, [{
      union_id: '31201379940', region_id: 900, alliance_name: '发现名称',
      total_power: '0', member_count: 0, captured_at: '2026-09-29T08:01:22Z',
    }])

    expect(merged.results?.[0]).toMatchObject({ alliance_name: '当前名称', total_power_raw: '700', member_count: 54 })
  })

  it('does not duplicate a collected alliance when discovery kept a different source region', () => {
    const merged = mergeRegistrationDiscoveryResults({ results: [{
      status: 'success', union_id: '31201379940', source_region_id: 900,
      alliance_name: '妖盟 #31201379940', total_power_raw: '700', member_count: 54,
    }] }, [{
      union_id: '31201379940', region_id: 2252, alliance_name: '👑豪门',
      captured_at: '2026-09-29T08:01:22Z',
    }])

    expect(merged.results).toEqual([expect.objectContaining({
      source_region_id: 900,
      alliance_name: '👑豪门',
      total_power_raw: '700',
      member_count: 54,
    })])
  })

  it('groups successful live results and ranks them by current power', () => {
    const snapshots = buildFullUnionSnapshots(index, {
      completedAt: '2026-08-01T13:00:00+08:00',
      results: [
        { status: 'success', union_id: '2', source_region_id: 371, alliance_name: '乙盟', total_power_raw: '200', member_count: 12 },
        { status: 'failed', union_id: '3', source_region_id: 371, alliance_name: '失败盟', total_power_raw: '900' },
        { status: 'success', union_id: '1', source_region_id: 371, alliance_name: '甲盟', total_power_raw: '300', member_count: 20 },
        { status: 'success', union_id: '4', source_region_id: 372, alliance_name: '丙盟', total_power_raw: '100' },
      ],
    })

    expect(snapshots).toHaveLength(2)
    expect(snapshots[0].region?.display_name).toBe('蓬莱山1-方丈山12')
    expect(snapshots[0].output.topUnions?.map((row) => row.unionId)).toEqual(['1', '2'])
    expect(snapshots[0].output.topUnions?.map((row) => row.union_rank)).toEqual([1, 2])
    expect(snapshots[0].output.memberCount).toBe(32)
  })

  it('deduplicates display and routing aliases while keeping current content', () => {
    const unionId = '31201379940'
    const snapshots = buildFullUnionSnapshots({
      regions: [{
        id: 1000,
        label: '归隐山17服',
        min_sid: 1007,
        max_sid: 1007,
        size: 1,
        bandLabel: '不合区',
        alliances: [{ union_id: unionId }],
      }],
    }, {
      completedAt: '2026-09-29T12:00:00Z',
      results: [{
        status: 'success',
        union_id: unionId,
        source_region_id: 1000,
        alliance_name: '历史名称',
        total_power_raw: '100',
        member_count: 40,
        queried_at: '2026-09-28T12:00:00Z',
        stale: true,
      }, {
        status: 'success',
        union_id: unionId,
        source_region_id: 696,
        alliance_name: '当前名称',
        total_power_raw: '200',
        member_count: 53,
        queried_at: '2026-09-29T11:00:00Z',
      }],
    }, [
      { id: 1000, name: '归隐山17服', bid: 3120137, eid: 3120137, sort_order: 1 },
      { id: 696, name: '归隐9-飞羽20', bid: 3120129, eid: 3120160, sort_order: 2, size: 32, band_label: '32合区' },
    ])

    const rows = snapshots.flatMap((snapshot) => snapshot.output.topUnions || [])
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]?.regionId).toBe(1000)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      unionId,
      union_name: '当前名称',
      union_fight_raw: '200',
      amount: 53,
      stale: false,
    })

    const resolved = resolveFullUnionGuild(snapshots, 696, unionId, [
      { regionId: 1000, unionId, serverId: 3120137, lastSeenAt: '2026-09-29T11:00:00Z' },
      { regionId: 696, unionId, serverId: 3120137, lastSeenAt: '2026-09-29T11:00:00Z' },
    ])
    expect(new Set(resolved?.candidateRegionIds)).toEqual(new Set([1000, 696]))
  })

  it('keeps a routing-only union visible when no display candidate exists', () => {
    const snapshots = buildFullUnionSnapshots({
      regions: [{ id: 2252, label: '历史展示山头', min_sid: 1008, max_sid: 1008 }],
    }, {
      results: [{
        status: 'success',
        union_id: '31201379940',
        source_region_id: 900,
        alliance_name: '👑豪门',
        total_power_raw: '630207298611',
        member_count: 53,
      }],
    }, [{
      id: 900,
      name: '归隐9-飞羽20',
      bid: 3120129,
      eid: 3120160,
      sort_order: 630,
      size: 32,
      band_label: '32合区',
    }])

    expect(snapshots).toEqual([expect.objectContaining({
      regionId: 900,
      region: expect.objectContaining({ id: 900, name: '归隐9-飞羽20' }),
      output: expect.objectContaining({
        topUnions: [expect.objectContaining({ unionId: '31201379940', union_name: '👑豪门' })],
      }),
    })])
  })

  it('deduplicates two historical aliases and keeps the latest content on the display region', () => {
    const unionId = '31160393758'
    const snapshots = buildFullUnionSnapshots({
      regions: [{
        id: 1148,
        label: '太岐山13-月溪山8',
        min_sid: 802,
        max_sid: 803,
        size: 16,
        bandLabel: '16合区',
        alliances: [{ union_id: unionId }],
      }],
    }, {
      results: [{
        status: 'success',
        union_id: unionId,
        source_region_id: 1148,
        alliance_name: '较早历史名称',
        queried_at: '2026-09-26T22:59:59Z',
        stale: true,
      }, {
        status: 'success',
        union_id: unionId,
        source_region_id: 770,
        alliance_name: '最新历史名称',
        queried_at: '2026-09-29T19:46:58Z',
        member_count: 62,
        stale: true,
      }],
    }, [{
      id: 770,
      name: '太岐13-月溪-翠云4',
      bid: 3116033,
      eid: 3116064,
      sort_order: 1,
    }])

    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]).toMatchObject({
      regionId: 1148,
      output: {
        topUnions: [expect.objectContaining({
          unionId,
          union_name: '最新历史名称',
          amount: 62,
          stale: true,
        })],
      },
    })
  })

  it('moves historical rows to the maintained source range instead of their stale submitted region', () => {
    const snapshots = buildFullUnionSnapshots({
      regions: [
        { id: 376, label: '狱法1-涿光12', alliances: [{ union_id: '3101688276' }] },
        { id: 381, label: '招摇1-昆仑12', alliances: [{ union_id: '3103413455' }] },
        { id: 425, label: '孟章13-南陆-龙翼4', alliances: [{ union_id: '31050122868' }] },
      ],
    }, {
      results: [
        // Both rows were historically stored under 425 by discovery, but the
        // six-digit home-server prefix identifies their real source ranges.
        { status: 'success', union_id: '3101688276', source_region_id: 425, total_power_raw: '100', queried_at: '2026-09-08T00:40:00Z' },
        { status: 'success', union_id: '3101688276', source_region_id: 376, total_power_raw: '110', queried_at: '2026-09-08T13:27:00Z' },
        { status: 'success', union_id: '3103413455', source_region_id: 425, total_power_raw: '90', queried_at: '2026-09-07T23:50:00Z' },
      ],
    }, [
      { id: 376, name: '狱法1-涿光12', bid: 310161, eid: 310192 },
      { id: 381, name: '招摇1-昆仑12', bid: 310321, eid: 310352 },
      { id: 425, name: '孟章13-南陆-龙翼4', bid: 3104993, eid: 3105024 },
    ])

    expect(snapshots.map((snapshot) => [
      snapshot.regionId,
      snapshot.output.topUnions?.map((row) => row.unionId),
    ])).toEqual([
      [376, ['3101688276']],
      [381, ['3103413455']],
    ])
  })

  it('does not collapse valid source rows into overlapping maintained ranges', () => {
    const snapshots = buildFullUnionSnapshots({
      regions: [{ id: 100, label: '来源山1', alliances: [{ union_id: '3100010001' }] }],
    }, { results: [{
      status: 'success', union_id: '3100010001', source_region_id: 100,
      server_id: 310001, total_power_raw: '1',
    }] }, [
      { id: 100, name: '来源山1', bid: 310001, eid: 310001 },
      { id: 371, name: '蓬莱1-方丈12', bid: 310001, eid: 310032 },
    ])
    expect(snapshots[0]?.regionId).toBe(100)
  })

  it('uses the seven-digit prefix for eleven-digit ids when server_id is only six digits', () => {
    const snapshots = buildFullUnionSnapshots({
      regions: [
        { id: 386, label: '早期范围', alliances: [{ union_id: '31050285333' }] },
        { id: 426, label: '正确范围', alliances: [{ union_id: '31050285333' }] },
      ],
    }, { results: [{
      status: 'success', union_id: '31050285333', server_id: 310502,
      source_region_id: 426, total_power_raw: '1',
    }] }, [
      { id: 386, name: '早期范围', bid: 310481, eid: 310512 },
      { id: 426, name: '正确范围', bid: 3105025, eid: 3105056 },
    ])
    expect(snapshots.find((snapshot) => snapshot.regionId === 426)?.output.topUnions)
      .toEqual([expect.objectContaining({ unionId: '31050285333' })])
    expect(snapshots.find((snapshot) => snapshot.regionId === 386)?.output.topUnions || [])
      .toHaveLength(0)
  })

  it('preserves the game-collected grade limits in the full union snapshot', () => {
    const snapshots = buildFullUnionSnapshots(index, {
      completedAt: '2026-08-17T22:30:00+08:00',
      results: [{
        status: 'success',
        union_id: '1',
        source_region_id: 371,
        alliance_name: '甲盟',
        total_power_raw: '300',
        grade_list: [
          { rate: 4, current: 4, limit: 1 },
          { rate: 3, current: 3, limit: 3 },
          { rate: 2, current: 8, limit: 6 },
          { rate: 1, current: 9, limit: 5 },
        ],
      }],
    })

    expect(snapshots[0].output.topUnions?.[0].gradeList).toEqual([
      { rate: 4, current: 4, limit: 1 },
      { rate: 3, current: 3, limit: 3 },
      { rate: 2, current: 8, limit: 6 },
      { rate: 1, current: 9, limit: 5 },
    ])
  })

  it('keeps stored server bounds while using reference mountain order', () => {
    const regions = mergeFullUnionRegions(index, [
      { id: 371, name: '旧名称', bid: 310001, eid: 310032, sort_order: 999 },
    ])

    expect(regions[0]).toMatchObject({
      id: 371,
      display_name: '蓬莱山1-方丈山12',
      bid: 310001,
      eid: 310032,
      sort_order: 1,
      size: 32,
    })
    expect(regions[1].id).toBe(372)
  })

  it('keeps a legal reference tier when the same-id stored window is wider', () => {
    const regions = mergeFullUnionRegions({
      regions: [{
        id: 907,
        label: '陈伯山1服',
        size: 1,
        bandLabel: '不合区',
        min_sid: 1019,
        max_sid: 1019,
        alliances: [{ union_id: '31203617867' }],
      }],
    }, [{
      id: 907,
      name: '旧32服采集窗口',
      bid: 3120353,
      eid: 3120384,
      sort_order: 637,
    }])

    expect(regions).toEqual([expect.objectContaining({
      id: 907,
      bid: 3120353,
      eid: 3120384,
      size: 1,
      band_label: '不合区',
    })])
  })

  it('treats a reference 不合区 label as a legal single-server tier', () => {
    const regions = mergeFullUnionRegions({
      regions: [{
        id: 2421,
        label: '陈伯山1服',
        bandLabel: '不合区',
        min_sid: 1019,
        max_sid: 1019,
        alliances: [{ union_id: '31203617867' }],
      }],
    }, [{
      id: 2421,
      name: '旧32服采集窗口',
      bid: 3120353,
      eid: 3120384,
      sort_order: 917,
    }])

    expect(regions).toEqual([expect.objectContaining({
      id: 2421,
      size: 1,
      band_label: '不合区',
    })])
  })

  it('falls back to a richer stored mountain chain when the reference catalog is incomplete', () => {
    const regions = mergeFullUnionRegions({
      regions: [{
        id: 372,
        label: '方丈山13-泰山4',
        min_sid: 2,
        max_sid: 4,
        size: 32,
        bandLabel: '32合区',
      }],
    }, [{
      id: 372,
      name: '方丈13-瀛洲-泰山4',
      display_name: '方丈13-瀛洲-泰山4',
      bid: 310033,
      eid: 310064,
    }])

    expect(regions[0]).toMatchObject({
      name: '方丈13-瀛洲-泰山4',
      display_name: '方丈13-瀛洲-泰山4',
    })
  })

  it('promotes member-only evidence when no full-union artifact exists', () => {
    const merged = mergeFullUnionMemberEvidenceResults({ results: [] }, [{
      regionId: 900,
      unionId: '31201379940',
      serverId: 3120137,
      lastSeenAt: '2026-09-29T08:01:22Z',
    }, {
      regionId: 900,
      unionId: '31201379940',
      serverId: 3120137,
      lastSeenAt: '2026-09-29T08:02:22Z',
    }])

    expect(merged.results).toEqual([expect.objectContaining({
      status: 'success',
      union_id: '31201379940',
      source_region_id: 900,
      server_id: 3120137,
      member_count: 2,
      alliance_name: '妖盟 #31201379940',
      stale: true,
    })])
  })

  it('keeps maintained-only regions out of display but exposes raw routing aliases', () => {
    const index = {
      regions: [{
        id: 2252,
        label: '飞羽山11服',
        min_sid: 1008,
        max_sid: 1008,
        size: 1,
        bandLabel: '不合区',
        alliances: [{ union_id: '31201519999' }],
      }],
    }
    const maintained = [{
      id: 900,
      name: '归隐9-飞羽20',
      display_name: '归隐9-飞羽20',
      bid: 3120129,
      eid: 3120160,
      sort_order: 630,
      size: 32,
      band_label: '32合区',
    }]

    const display = mergeFullUnionRegions(index, maintained)
    const routing = buildFullUnionRoutingRegions(index, maintained)

    expect(display).toEqual([expect.objectContaining({ id: 2252 })])
    expect(display).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: 900 })]))
    expect(routing).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 2252 }),
      expect.objectContaining({ id: 900, bid: 3120129, eid: 3120160 }),
    ]))
    expect(routing.find((region) => region.id === 900)).not.toEqual(expect.objectContaining({
      size: expect.anything(),
      band_label: expect.anything(),
    }))
  })

  it('does not duplicate stored rows when the reference catalog is empty', () => {
    const routing = buildFullUnionRoutingRegions({}, [{
      id: 900,
      name: '归隐9-飞羽20',
      bid: 3120129,
      eid: 3120160,
    }])

    expect(routing.map((region) => region.id)).toEqual([900])
  })

  it('does not add a maintained 32-server window beside a current single-server row', () => {
    const display = mergeFullUnionRegions({
      regions: [{
        id: 2421,
        label: '陈伯山1服',
        min_sid: 1019,
        max_sid: 1019,
        size: 1,
        bandLabel: '不合区',
        alliances: [{ union_id: '31203617867' }],
      }],
    }, [{
      id: 907,
      name: '青萝13-陈伯-丹青4',
      bid: 3120353,
      eid: 3120384,
      sort_order: 637,
    }])

    expect(display.map((region) => region.id)).toEqual([2421])
  })

  it('routes a stale source to a maintained alias without exposing its source span as a tier', () => {
    const index = {
      regions: [{
        id: 2252,
        label: '飞羽山11服',
        min_sid: 1008,
        max_sid: 1008,
        size: 1,
        bandLabel: '不合区',
        alliances: [{ union_id: '31201519999' }],
      }],
    }
    const maintained = [{
      id: 900,
      name: '归隐9-飞羽20',
      display_name: '归隐9-飞羽20',
      bid: 3120129,
      eid: 3120160,
      sort_order: 630,
    }]
    const snapshots = buildFullUnionSnapshots(index, {
      results: [{
        status: 'success',
        union_id: '31201379940',
        source_region_id: 2252,
        server_id: 3120137,
        alliance_name: '👑豪门',
        total_power_raw: '1',
      }],
    }, maintained)

    expect(snapshots).toEqual([expect.objectContaining({
      regionId: 900,
      region: expect.objectContaining({
        id: 900,
        name: '归隐9-飞羽20',
        bid: 3120129,
        eid: 3120160,
      }),
    })])
    expect(snapshots[0]?.region).not.toEqual(expect.objectContaining({
      size: expect.anything(),
      band_label: expect.anything(),
    }))
  })

  it('keeps a known sparse source id when it has no verifiable server bounds', () => {
    const snapshots = buildFullUnionSnapshots({
      regions: [{ id: 2252, label: '历史来源' }],
    }, {
      results: [{
        status: 'success',
        union_id: '31201379940',
        source_region_id: 2252,
        server_id: 3120137,
        total_power_raw: '1',
      }],
    }, [{
      id: 900,
      name: '归隐9-飞羽20',
      bid: 3120129,
      eid: 3120160,
      sort_order: 630,
    }])

    expect(snapshots[0]?.regionId).toBe(2252)
  })

  it('resolves an old detail URL by union identity and member evidence', () => {
    const snapshots = [
      {
        regionId: 2252,
        region: { id: 2252, name: '飞羽山11服' },
        output: {
          createdAt: '2026-09-28T00:00:00Z',
          topUnions: [{ unionId: '31201379940', union_name: '旧名', queried_at: '2026-09-28T00:00:00Z' }],
        },
      },
      {
        regionId: 901,
        region: { id: 901, name: '其他山头' },
        output: {
          createdAt: '2026-09-29T00:00:00Z',
          topUnions: [{ unionId: 'other-union', union_name: '其他妖盟' }],
        },
      },
    ]

    expect(resolveFullUnionGuild(snapshots, 900, '31201379940', [{
      regionId: 900,
      unionId: '31201379940',
      serverId: 3120137,
      lastSeenAt: '2026-09-29T01:00:00Z',
    }])).toMatchObject({
      canonicalRegionId: 900,
      candidateRegionIds: [900, 2252],
      union: { union_name: '旧名' },
    })
  })

  it('resolves a detail URL from member evidence even without a snapshot', () => {
    expect(resolveFullUnionGuild([], 900, '31201379940', [{
      regionId: 900,
      unionId: '31201379940',
      serverId: 3120137,
      lastSeenAt: '2026-09-29T01:00:00Z',
    }])).toMatchObject({
      canonicalRegionId: 900,
      candidateRegionIds: [900],
      union: {
        unionId: '31201379940',
        serverId: 3120137,
        amount: 1,
      },
    })
  })

  it('uses the union home server before a member evidence server', () => {
    expect(resolveFullUnionGuild([], 900, '31201379940', [{
      regionId: 900,
      unionId: '31201379940',
      serverId: 3120142,
      lastSeenAt: '2026-09-29T01:00:00Z',
    }])).toMatchObject({
      union: { serverId: 3120137 },
      snapshot: { output: { crossServers: [3120137] } },
    })
  })

  it('routes a stale reference row to the maintained source region', () => {
    const snapshots = buildFullUnionSnapshots({
      regions: [{
        id: 2252,
        label: '飞羽山11服',
        min_sid: 1008,
        max_sid: 1008,
        size: 1,
        bandLabel: '不合区',
        alliances: [{ union_id: '31201519999' }],
      }],
    }, {
      results: [{
        status: 'success',
        union_id: '31201379940',
        source_region_id: 2252,
        server_id: 3120137,
        alliance_name: '👑豪门',
        total_power_raw: '1',
      }],
    }, [{
      id: 900,
      name: '归隐9-飞羽20',
      bid: 3120129,
      eid: 3120160,
      sort_order: 630,
    }])

    expect(snapshots).toEqual([expect.objectContaining({
      regionId: 900,
      region: expect.objectContaining({ id: 900, name: '归隐9-飞羽20' }),
    })])
  })

  it('keeps maintained seven-digit bounds instead of collapsing them to six digits', () => {
    const regions = mergeFullUnionRegions({
      regions: [{
        id: 443,
        label: '青瑶9-九仙20',
        alliances: [
          { union_id: '31055710001' },
          { union_id: '31055810001' },
          { union_id: '31055910001' },
        ],
      }],
    }, [{
      id: 443,
      name: '青瑶9-九仙20',
      bid: 3105569,
      eid: 3105600,
    }])

    expect(regions).toEqual([expect.objectContaining({
      id: 443,
      bid: 3105569,
      eid: 3105600,
    })])
  })

  it('uses six-digit bounds for ten-digit union ids when a seven-digit range also exists', () => {
    const regions = mergeFullUnionRegions({
      regions: [{
        id: 355,
        label: '大荒17-衡天-玉虚8',
        size: 32,
        bandLabel: '32合区',
        alliances: [{ union_id: '3118815687' }],
      }, {
        id: 856,
        label: '漱玉5-栖凰16',
        alliances: [{ union_id: '31188156870001' }],
      }],
    }, [])

    expect(regions).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 355, bid: 311881, eid: 311881, size: 32, band_label: '32合区' }),
      expect.objectContaining({ id: 856, bid: 3118815, eid: 3118815 }),
    ]))
  })

  it('does not preserve an impossible reference size when stored bounds are valid', () => {
    const regions = mergeFullUnionRegions({
      regions: [{
        id: 425,
        label: '孟章山13-龙翼山4',
        size: 2790032,
        bandLabel: '2790032服',
        min_sid: 250,
        max_sid: 252,
        alliances: [{ union_id: '31050122868' }],
      }],
    }, [{
      id: 425,
      name: '孟章13-南陆-龙翼4',
      bid: 3104993,
      eid: 3105024,
      sort_order: 157,
    }])

    expect(regions).toEqual([expect.objectContaining({
      id: 425,
      bid: 3104993,
      eid: 3105024,
      size: 32,
      band_label: '32合区',
    })])
  })

  it('derives a login server range for later mountain regions from public union ids', () => {
    const regions = mergeFullUnionRegions({
      regions: [{
        id: 2421,
        label: '陈伯山1服',
        min_sid: 1019,
        max_sid: 1019,
        alliances: [{ union_id: '31203617867' }],
      }],
    }, [])

    expect(regions).toEqual([expect.objectContaining({
      id: 2421,
      min_sid: 1019,
      max_sid: 1019,
      bid: 3120361,
      eid: 3120361,
    })])
  })
})
