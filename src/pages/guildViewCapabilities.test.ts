import { describe, expect, it } from 'vitest'
import { resolveGuildViewCapabilities } from './guildViewCapabilities'

describe('guild view capabilities', () => {
  it('shows self tools and rating configuration on the member own-guild view', () => {
    expect(resolveGuildViewCapabilities({
      isLocalCrossGuild: true,
      ownGuild: true,
      canConfigureRatingAccount: true,
    })).toEqual({
      isOwnGuild: true,
      showSelfOnlyTools: true,
      showRatingAccountAction: true,
    })
  })

  it('hides self-only tools when viewing another cross-region guild', () => {
    expect(resolveGuildViewCapabilities({
      isLocalCrossGuild: true,
      ownGuild: false,
      canConfigureRatingAccount: false,
    })).toEqual({
      isOwnGuild: false,
      showSelfOnlyTools: false,
      showRatingAccountAction: false,
    })
  })
})
