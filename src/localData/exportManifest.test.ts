import { describe, expect, it } from 'vitest'
import { buildExportGuilds } from './exportManifest'

const output = {
  topUnions: [
    { unionId: 3100040043, union_name: '劳资蜀道山' },
  ],
  unions: [
    {
      union: { unionId: 3100040043 },
      memberResults: [
        {
          ok: true,
          member: { playerId: 1, name: '甲', fight_raw: '100', realmsId: 99, rate: 4 },
          selectedRaw: { 增伤: 2942, 减伤: 100, 强疗: 0, 弱疗: 0, 强灵: 0, 弱灵: 0 },
        },
      ],
    },
  ],
}

describe('buildExportGuilds', () => {
  it('keeps members from a numeric union id in a local collected output', () => {
    expect(buildExportGuilds(output)).toEqual([
      {
        unionId: '3100040043',
        name: '劳资蜀道山',
        members: [
          expect.objectContaining({
            rank: 1,
            name: '甲',
            rate: 4,
            power: '100',
            damageBuff: 2942,
          }),
        ],
      },
    ])
  })
})
