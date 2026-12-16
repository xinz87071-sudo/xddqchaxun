export type ExtraAttributeFormat = 'percent' | 'integer' | 'bigint'

export interface ExtraAttributeDefinition<K extends string = string> {
  key: K
  label: string
  /** Label used by runtime probe selectedRaw maps. */
  sourceLabel: string
  group: ExtraAttributeGroupId
  format: ExtraAttributeFormat
  description?: string
}

export const EXTRA_ATTRIBUTE_GROUPS = [
  { id: 'combat', name: '核心增减' },
  { id: 'basic', name: '基础' },
  { id: 'battle', name: '战斗属性' },
  { id: 'resist', name: '战斗抗性' },
  { id: 'ignore', name: '无视' },
  { id: 'dao', name: '道法' },
  { id: 'shield', name: '护盾' },
  { id: 'beast', name: '灵兽内丹' },
  { id: 'gameplay', name: '玩法专属' },
] as const

export type ExtraAttributeGroupId = typeof EXTRA_ATTRIBUTE_GROUPS[number]['id']

const percent = <K extends string>(key: K, label: string, group: ExtraAttributeGroupId, description?: string): ExtraAttributeDefinition<K> => ({
  key, label, sourceLabel: label, group, format: 'percent', description,
})
const integer = <K extends string>(key: K, label: string, group: ExtraAttributeGroupId, description?: string): ExtraAttributeDefinition<K> => ({
  key, label, sourceLabel: label, group, format: 'integer', description,
})
const bigint = <K extends string>(key: K, label: string, group: ExtraAttributeGroupId, description?: string): ExtraAttributeDefinition<K> => ({
  key, label, sourceLabel: label, group, format: 'bigint', description,
})

/**
 * 48 attributes that the game returns in PlayerDetailDataMsg.playerAttributeDataList
 * beyond the 10 long-standing core/combat columns.
 * Raw values stay as text; percent values are ten times the displayed percentage.
 */
export const EXTRA_ATTRIBUTES = [
  percent('crit_damage_buff', '强化暴伤', 'combat', '提升暴击造成的伤害。'),
  percent('crit_damage_debuff', '弱化暴伤', 'combat', '降低受到暴击时的伤害。'),

  bigint('attack', '攻击', 'basic'),
  bigint('hp', '生命', 'basic'),
  bigint('defense', '防御', 'basic'),
  bigint('speed', '敏捷', 'basic'),

  percent('stun', '击晕', 'battle'),
  percent('crit', '暴击', 'battle'),
  percent('combo', '连击', 'battle'),
  percent('counter', '反击', 'battle'),
  percent('dodge', '闪避', 'battle'),
  percent('lifesteal', '吸血', 'battle'),

  percent('resist_stun', '抗击晕', 'resist'),
  percent('resist_combo', '抗连击', 'resist'),
  percent('resist_crit', '抗暴击', 'resist'),
  percent('resist_dodge', '抗闪避', 'resist'),
  percent('resist_counter', '抗反击', 'resist'),
  percent('resist_lifesteal', '抗吸血', 'resist'),

  percent('ignore_battle', '无视战斗属性', 'ignore'),
  percent('ignore_resist', '无视战斗抗性', 'ignore'),

  percent('dao_damage_buff', '强化道法伤害', 'dao'),
  percent('dao_damage_debuff', '弱化道法伤害', 'dao'),
  percent('dao_combo', '道法连击', 'dao'),
  percent('resist_dao_combo', '抗道法连击', 'dao'),

  percent('shield', '护盾', 'shield'),
  percent('weaken_shield', '弱化护盾', 'shield'),

  integer('beast_suppress', '灵兽压制', 'beast'),
  integer('resist_beast_suppress', '抗灵兽压制', 'beast'),
  integer('beast_inspire', '灵兽鼓舞', 'beast'),
  integer('resist_beast_inspire', '抗灵兽鼓舞', 'beast'),

  percent('xuanjue_buff', '强化玄诀', 'gameplay'),
  percent('xuanjue_debuff', '弱化玄诀', 'gameplay'),
  percent('faxiang_buff', '强化法相', 'gameplay'),
  percent('faxiang_debuff', '弱化法相', 'gameplay'),
  percent('benming_buff', '强化本命物', 'gameplay'),
  percent('benming_debuff', '弱化本命物', 'gameplay'),
  percent('wushuang_break', '无双击破', 'gameplay'),
  percent('wushuang_guard', '无双守护', 'gameplay'),
  integer('shenqu_pressure', '神躯威压', 'gameplay'),
  integer('shenqu_resist', '神躯抗性', 'gameplay'),
  integer('zhibao_pressure', '至宝威压', 'gameplay'),
  integer('zhibao_resist', '至宝抗性', 'gameplay'),
  integer('benyuan_pressure', '本源威压', 'gameplay'),
  integer('benyuan_resist', '本源抗性', 'gameplay'),
  integer('dandao_pressure', '丹道威压', 'gameplay'),
  integer('dandao_resist', '丹道抗性', 'gameplay'),
  integer('spirit_pressure', '灵压', 'gameplay'),
  integer('daoli_resist', '道力抗性', 'gameplay'),
] as const

export type ExtraAttributeKey = (typeof EXTRA_ATTRIBUTES)[number]['key']

export function extraAttributesByGroup(group: ExtraAttributeGroupId): ExtraAttributeDefinition[] {
  return EXTRA_ATTRIBUTES.filter((attr) => attr.group === group)
}

/** A value is an integer string, not a float. Never round an unsafe JS number. */
function rawText(value: unknown): string | undefined {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return undefined
  const text = String(value).trim()
  return /^[+-]?[0-9]{1,128}$/.test(text) ? text : undefined
}

/** DB JSON, snapshot labels and API keys all resolve through this allowlist. */
export function extraAttributeMap(input: unknown): Record<string, string> | undefined {
  let values = input
  if (typeof values === 'string') {
    try {
      values = JSON.parse(values)
    } catch {
      return undefined
    }
  }
  if (!values || typeof values !== 'object' || Array.isArray(values)) return undefined
  const source = values as Record<string, unknown>
  const result: Record<string, string> = {}
  for (const attr of EXTRA_ATTRIBUTES) {
    const text = rawText(source[attr.key] ?? source[attr.sourceLabel])
    if (text !== undefined) result[attr.key] = text
  }
  return Object.keys(result).length ? result : undefined
}

export function formatExtraAttributeValue(raw: unknown, format: ExtraAttributeFormat): string {
  const text = rawText(raw)
  if (!text) return '—'
  if (format !== 'percent') return text
  const digits = text.replace(/^[+-]?0*/, '') || '0'
  const whole = digits.slice(0, -1) || '0'
  const fraction = digits.slice(-1)
  return (text.startsWith('-') && digits !== '0' ? '-' : '') + whole + (fraction === '0' ? '' : '.' + fraction) + '%'
}

export const ATTRIBUTE_SECTIONS = [
  { id: 'core', name: '核心', groups: ['combat'] },
  { id: 'base', name: '基础', groups: ['basic'] },
  { id: 'battle', name: '战斗', groups: ['battle', 'resist', 'ignore'] },
  { id: 'arts', name: '术法', groups: ['dao', 'shield', 'beast'] },
  { id: 'special', name: '玩法', groups: ['gameplay'] },
] as const satisfies readonly { id: string; name: string; groups: readonly ExtraAttributeGroupId[] }[]
