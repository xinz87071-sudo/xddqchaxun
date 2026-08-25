import { describe, expect, it } from 'vitest'
import { projectGuildRatings } from './guildManualRatings.ts'

describe('projectGuildRatings', () => {
  it('leaves all members unrated when the game has no rating values', () => {
    const result = projectGuildRatings({
      members: [
        { playerId: 'member-1', gameRate: null },
        { playerId: 'member-2', gameRate: null },
        { playerId: 'member-3', gameRate: null },
      ],
      manualRatings: new Map([
        ['member-1', 4],
        ['member-2', 2],
      ]),
      gameRatingAvailable: false,
    })

    expect(result.ratings).toEqual(new Map([
      ['member-1', null],
      ['member-2', null],
      ['member-3', null],
    ]))
    expect(result.counts).toEqual({ supreme: 0, peak: 0, elite: 0, carefree: 0 })
  })

  it('keeps game ratings when a successful game rating is available', () => {
    const result = projectGuildRatings({
      members: [{ playerId: 'member-1', gameRate: 2 }],
      manualRatings: new Map([['member-1', 4]]),
      gameRatingAvailable: true,
    })

    expect(result.ratings).toEqual(new Map([['member-1', 2]]))
    expect(result.counts).toEqual({ supreme: 0, peak: 0, elite: 1, carefree: 0 })
  })

  it('uses cloud roaming instead of mixing in a manual rating after game data takes priority', () => {
    const result = projectGuildRatings({
      members: [{ playerId: 'member-1', gameRate: null }],
      manualRatings: new Map([['member-1', 4]]),
      gameRatingAvailable: true,
    })

    expect(result.ratings).toEqual(new Map([['member-1', null]]))
  })

  it('keeps missing game ratings empty without using manual ratings', () => {
    const result = projectGuildRatings({
      members: [
        { playerId: 'member-1', gameRate: 4 },
        { playerId: 'member-2', gameRate: null },
      ],
      manualRatings: new Map([['member-2', 2]]),
      gameRatingAvailable: true,
    })

    expect(result.ratings).toEqual(new Map([
      ['member-1', 4],
      ['member-2', null],
    ]))
    expect(result.counts).toEqual({ supreme: 1, peak: 0, elite: 0, carefree: 0 })
  })
})
