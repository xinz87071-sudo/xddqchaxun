import type { LocalCrossUnionDetail, LocalGuildData, LocalRawMember } from '../src/localData/types.ts'

export interface CurrentRatingVisibility {
  invalidatedAt: string | null
  rates: Record<string, number>
}

/** Legacy JSON/update timestamps and saved manual labels cannot renew a game rating. */
export function gateLegacyRatingBundle(
  bundle: LocalCrossUnionDetail,
  state: CurrentRatingVisibility,
): LocalCrossUnionDetail {
  if (!state.invalidatedAt) return bundle
  return {
    ...bundle,
    memberResults: (bundle.memberResults || []).map((result) => ({
      ...result,
      member: result.member ? gateRawMember(result.member, state) : result.member,
    })),
  }
}

export function gateRawMember(member: LocalRawMember, state: CurrentRatingVisibility): LocalRawMember {
  if (!state.invalidatedAt) return member
  const playerId = String(member.playerId ?? '')
  return { ...member, rate: Object.hasOwn(state.rates, playerId) ? state.rates[playerId] : null }
}

export function gateOwnGuildRatings(data: LocalGuildData, state: CurrentRatingVisibility): LocalGuildData {
  if (!state.invalidatedAt) return data
  const members = data.members.map((member) => ({
    ...member,
    rate: Object.hasOwn(state.rates, String(member.id)) ? state.rates[String(member.id)] : null,
  }))
  const count = (rate: number) => members.filter((member) => member.rate === rate).length
  return {
    ...data,
    members,
    guild: {
      ...data.guild,
      grade_s_num: count(4), grade_a_num: count(3),
      grade_b_num: count(2), grade_c_num: count(1),
      grade_s_max: count(4), grade_a_max: count(3),
      grade_b_max: count(2), grade_c_max: count(1),
      grades: {
        ...data.guild.grades,
        S: { current: count(4), max: count(4) },
        A: { current: count(3), max: count(3) },
        B: { current: count(2), max: count(2) },
        C: { current: count(1), max: count(1) },
      },
      has_rating: members.some((member) => member.rate !== null),
    },
  }
}
