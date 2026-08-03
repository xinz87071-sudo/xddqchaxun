import { describe, expect, it } from 'vitest'
import { resolveGuildViewCapabilities } from './guildViewCapabilities'

describe('guild view capabilities', () => {
  it('shows self tools and rating configuration on the member own-guild view', () => {
    expect(resolveGuildViewCapabilities({
      isLocalCrossGuild: true,
      ownGuild: true,
      canConfigureRatingAccount: true,
      canExportMembers: true,
    })).toEqual({
      isOwnGuild: true,
      showSelfOnlyTools: true,
      showRatingAccountAction: true,
      showExportTools: true,
    })
  })

  it('hides self-only tools when viewing another cross-region guild', () => {
    expect(resolveGuildViewCapabilities({
      isLocalCrossGuild: true,
      ownGuild: false,
      canConfigureRatingAccount: false,
      canExportMembers: false,
    })).toEqual({
      isOwnGuild: false,
      showSelfOnlyTools: false,
      showRatingAccountAction: false,
      showExportTools: false,
    })
  })

  it('shows only export tools when an administrator views another guild', () => {
    expect(resolveGuildViewCapabilities({
      isLocalCrossGuild: true,
      ownGuild: false,
      canConfigureRatingAccount: true,
      canExportMembers: true,
    })).toEqual({
      isOwnGuild: false,
      showSelfOnlyTools: false,
      showRatingAccountAction: true,
      showExportTools: true,
    })
  })
})
