import type { Member, MeUser } from '../../api/types'
import type { LocalGuildData, LocalSearchMember } from '../../localData/types'
import { fromSearchMember } from './model'

export function searchMember(input: Partial<LocalSearchMember> = {}): LocalSearchMember {
  return { regionId: 19, regionName: '跨服19', unionId: 'union-a', playerId: 'public-a', serverId: 312929,
    serverLabel: '星辰山147服', name: '道友甲', unionName: '测试妖盟', power: '14390000000000', roleLevel: 2644,
    position: '', rate: '', recordedAt: '2026-10-22T03:41:00Z', attributesUpdatedAt: '2026-10-20T03:41:00Z',
    damageBuff: '12651', damageReduction: '12252', strongSpirit: '9105', weakSpirit: '10185',
    strongHeal: '11051', weakHeal: '7543', parry: '900719925474099312345.678901', reduceParry: null,
    breakingArmor: null, reduceBreakingArmor: null, universeLevel: null, universePuzzleLevel: null, divineSpinalLevel: null, ...input }
}
export const player = (input: Partial<LocalSearchMember> = {}) => fromSearchMember(searchMember(input))
export function guildData(members?: Member[]): LocalGuildData {
  return { guild: { id: 1, name: '测试妖盟', union_id: 'union-a', region_id: 19, region_name: '跨服19', parent_alliance: '', parent_color: '',
    flagship: false, last_update_at: '2026-10-22T03:41:00Z', total_power: '100000000000000', grade_s_num: 0, grade_s_max: 0,
    grade_a_num: 0, grade_a_max: 0, grade_b_num: 0, grade_b_max: 0, grade_c_num: 0, grade_c_max: 0, leaders: [], has_rating: false,
    grades: {}, is_own_alliance: false },
    members: members || [{ id: 'public-a', server_id: 312929, server_label: '星辰山147服', role_name: '道友甲', role_level: 2644,
      latest_power: '14390000000000', rate: null, damage_buff: 12651, damage_reduction: 12252, strong_spirit: 9105,
      weak_spirit: 10185, strong_heal: 11051, weak_heal: 7543, parry: '900719925474099312345.678901' }],
    departed: [], changes: { days: 30, joined: 0, left: 0 }, history: [], supreme: null,
    meta: { source: 'local-outputs', createdAt: '2026-10-22T03:41:00Z', attrsCreatedAt: '2026-10-20T03:41:00Z', unionId: 'union-a' } }
}
export function memberUser(input: Partial<MeUser> = {}): MeUser {
  return { id: 11, username: 'test-member', role: 'member', role_name: '道友甲', role_id: 'public-a', alliance_id: 1,
    alliance_name: '测试妖盟', region_id: 19, union_id: 'union-a', total_power: '100', region_name: '跨服19', parent_alliance: '',
    flagship_active: false, flagship_expires_at: null, ...input }
}
