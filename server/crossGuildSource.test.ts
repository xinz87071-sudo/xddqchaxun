import { describe, expect, it } from 'vitest'
import { buildLocalCrossGuildData } from '../src/localData/normalizers.ts'
import { resolveCrossGuildSource } from './crossGuildSource.ts'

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
})
