interface GuildViewCapabilitiesInput {
  isLocalCrossGuild: boolean
  ownGuild: boolean
  canConfigureRatingAccount: boolean
}

export function resolveGuildViewCapabilities(input: GuildViewCapabilitiesInput) {
  return {
    isOwnGuild: input.isLocalCrossGuild && input.ownGuild,
    showSelfOnlyTools: !input.isLocalCrossGuild || input.ownGuild,
    showRatingAccountAction: input.isLocalCrossGuild && input.canConfigureRatingAccount,
  }
}
