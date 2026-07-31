import { afterEach, describe, expect, it, vi } from 'vitest'
import { getCrossServerDetail, listCrossServers } from './crossServerApi'

describe('cross server local adapter', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists only regions that have local snapshots and includes inline alliance members', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input.toString()
        if (url !== '/local-data/cross/snapshots') {
          throw new Error(`unexpected request ${url}`)
        }
        return new Response(
          JSON.stringify({
            rows: [
              {
                regionId: 407,
                region: {
                  id: 407,
                  name: '番条13-东始-金星4',
                  display_name: '番条13-东始-金星4',
                  bid: 311153,
                  eid: 311184,
                  sort_order: 37,
                },
                output: {
                  createdAt: '2026-07-22 00:17:11',
                  crossServers: [311153, 311184],
                  topUnions: [
                    {
                      union_rank: 1,
                      union_name: '浮生梦',
                      unionId: 4071,
                      serverId: 311154,
                      union_fight_raw: '10',
                      amount: 1,
                    },
                  ],
                  unions: [
                    {
                      union: { unionId: 4071 },
                      memberResults: [
                        {
                          ok: true,
                          member: { name: '甲', playerId: 1, fight_raw: '10' },
                          selectedRaw: { 增伤: '1' },
                        },
                      ],
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        )
      }),
    )

    expect((await listCrossServers()).map((row) => row.id)).toEqual([407])
    const detail = await getCrossServerDetail(407)
    expect(detail?.source).toBe('local')
    expect(detail?.alliances[0].detailPath).toBe('/guild/cross/407/4071')
    expect(detail?.alliances[0].members?.[0]).toMatchObject({ name: '甲', damageBuff: 1 })
  })
})
