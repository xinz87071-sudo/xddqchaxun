import { describe, expect, it } from 'vitest'
import { buildLocalCrossGuildData } from '../src/localData/normalizers.ts'
import type { JiuyouCapture } from './jiuyou.ts'
import {
  findPublishedJiuyouCrossAlliance,
  resolveCrossGuildSource,
} from './crossGuildSource.ts'

describe('cross guild catalog source', () => {
  const catalogAlliance = {
    allianceName: '无极',
    regionId: 408,
    regionName: '金星5-泰威16',
    unionId: '3111907704',
    totalPower: '987654321',
    memberCount: 65,
  }

  it('builds the standard cross-guild detail model for 无极 without a current snapshot', () => {
    const source = resolveCrossGuildSource(408, '3111907704', undefined, catalogAlliance)

    expect(source).not.toBeNull()
    expect(source?.union).toMatchObject({
      unionId: '3111907704',
      union_name: '无极',
      union_fight_raw: '987654321',
      amount: 65,
      serverId: 311190,
      server_text: 'server 311190',
    })
    expect(buildLocalCrossGuildData(source!.snapshot, '3111907704')).toMatchObject({
      guild: {
        name: '无极',
        region_id: 408,
        region_name: '金星5-泰威16',
        total_power: '987654321',
      },
      meta: { source: 'local-outputs' },
    })
  })

  it('prefers the collected snapshot over catalog metadata', () => {
    const collectedUnion = {
      unionId: '3111907704',
      union_name: '无极（采集）',
      union_fight_raw: '123',
    }
    const snapshot = {
      regionId: 408,
      output: { topUnions: [collectedUnion] },
    }

    const source = resolveCrossGuildSource(408, '3111907704', snapshot, catalogAlliance)

    expect(source?.snapshot).toBe(snapshot)
    expect(source?.union).toBe(collectedUnion)
  })

  it('rejects catalog metadata belonging to a different region', () => {
    expect(resolveCrossGuildSource(408, '3111907704', undefined, {
      ...catalogAlliance,
      regionId: 409,
    })).toBeNull()
  })

  it('rejects catalog metadata belonging to a different alliance', () => {
    expect(resolveCrossGuildSource(408, '3111907704', undefined, {
      ...catalogAlliance,
      unionId: '3111907705',
    })).toBeNull()
  })

  it('uses a published Jiuyou alliance when registration metadata is missing', () => {
    const captures: JiuyouCapture[] = [{
      id: 'published-capture',
      eventMonth: '2026-08',
      weekIndex: 2,
      resultWeekIndex: 2,
      createdAt: '2026-08-16T00:00:00.000Z',
      publishedAt: '2026-08-16T00:01:00.000Z',
      reviewedAt: '2026-08-16T00:00:30.000Z',
      status: 'confirmed',
      zone: 1,
      half: 'upper',
      detectedZone: 1,
      detectedHalf: 'upper',
      primaryGameType: 2,
      primaryGroupId: 1,
      hasSettledScores: false,
      groups: [{
        gameType: 2,
        groupId: 1,
        groupLabel: '精锐 A',
        tier: 'elite',
        alliances: [{
          seedRank: 1,
          unionId: '3114326072',
          name: '生产九幽妖盟',
          leaderName: '盟主',
          power: '123456789',
          score: null,
          overallRank: null,
        }],
      }],
    }]
    const alliance = findPublishedJiuyouCrossAlliance(
      captures,
      [{ id: 1041, name: '测试跨服', bid: 311400, eid: 311500 }],
      1041,
      '3114326072',
    )

    expect(alliance).toEqual({
      allianceName: '生产九幽妖盟',
      regionId: 1041,
      regionName: '测试跨服',
      unionId: '3114326072',
      totalPower: '123456789',
      memberCount: 0,
    })
    const source = resolveCrossGuildSource(1041, '3114326072', undefined, alliance)
    expect(buildLocalCrossGuildData(source!.snapshot, '3114326072')).toMatchObject({
      guild: {
        name: '生产九幽妖盟',
        region_id: 1041,
        region_name: '测试跨服',
        total_power: '123456789',
      },
      meta: { source: 'local-outputs' },
    })
  })

  it('rejects unpublished Jiuyou data and a mismatched cross region', () => {
    const capture = {
      id: 'draft-capture',
      eventMonth: '2026-08',
      weekIndex: 2,
      resultWeekIndex: 2,
      createdAt: '2026-08-16T00:00:00.000Z',
      publishedAt: null,
      reviewedAt: null,
      status: 'confirmed' as const,
      zone: 1,
      half: 'upper' as const,
      detectedZone: 1,
      detectedHalf: 'upper' as const,
      primaryGameType: 2,
      primaryGroupId: 1,
      hasSettledScores: false,
      groups: [{
        gameType: 2,
        groupId: 1,
        groupLabel: '精锐 A',
        tier: 'elite' as const,
        alliances: [{
          seedRank: 1,
          unionId: '3114326072',
          name: '未发布妖盟',
          leaderName: '',
          power: null,
          score: null,
          overallRank: null,
        }],
      }],
    } satisfies JiuyouCapture
    const regions = [{ id: 1041, name: '测试跨服', bid: 311400, eid: 311500 }]

    expect(findPublishedJiuyouCrossAlliance(
      [capture], regions, 1041, '3114326072',
    )).toBeNull()
    expect(findPublishedJiuyouCrossAlliance(
      [{ ...capture, publishedAt: '2026-08-16T00:01:00.000Z' }],
      regions,
      1042,
      '3114326072',
    )).toBeNull()
  })
})
