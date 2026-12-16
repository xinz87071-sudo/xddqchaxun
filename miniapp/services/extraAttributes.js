// Extended member attributes (48 items) shared by miniapp pages.
// Raw values stay as text; percent values are stored x10.
const GROUPS = [
  ['combat', '核心增减'],
  ['basic', '基础'],
  ['battle', '战斗属性'],
  ['resist', '战斗抗性'],
  ['ignore', '无视'],
  ['dao', '道法'],
  ['shield', '护盾'],
  ['beast', '灵兽内丹'],
  ['gameplay', '玩法专属'],
]

const p = (key, label, group) => ({ key, label, group, format: 'percent' })
const n = (key, label, group) => ({ key, label, group, format: 'integer' })
const b = (key, label, group) => ({ key, label, group, format: 'bigint' })

const ATTRIBUTES = [
  p('crit_damage_buff', '强化暴伤', 'combat'),
  p('crit_damage_debuff', '弱化暴伤', 'combat'),
  b('attack', '攻击', 'basic'),
  b('hp', '生命', 'basic'),
  b('defense', '防御', 'basic'),
  b('speed', '敏捷', 'basic'),
  p('stun', '击晕', 'battle'),
  p('crit', '暴击', 'battle'),
  p('combo', '连击', 'battle'),
  p('counter', '反击', 'battle'),
  p('dodge', '闪避', 'battle'),
  p('lifesteal', '吸血', 'battle'),
  p('resist_stun', '抗击晕', 'resist'),
  p('resist_combo', '抗连击', 'resist'),
  p('resist_crit', '抗暴击', 'resist'),
  p('resist_dodge', '抗闪避', 'resist'),
  p('resist_counter', '抗反击', 'resist'),
  p('resist_lifesteal', '抗吸血', 'resist'),
  p('ignore_battle', '无视战斗属性', 'ignore'),
  p('ignore_resist', '无视战斗抗性', 'ignore'),
  p('dao_damage_buff', '强化道法伤害', 'dao'),
  p('dao_damage_debuff', '弱化道法伤害', 'dao'),
  p('dao_combo', '道法连击', 'dao'),
  p('resist_dao_combo', '抗道法连击', 'dao'),
  p('shield', '护盾', 'shield'),
  p('weaken_shield', '弱化护盾', 'shield'),
  n('beast_suppress', '灵兽压制', 'beast'),
  n('resist_beast_suppress', '抗灵兽压制', 'beast'),
  n('beast_inspire', '灵兽鼓舞', 'beast'),
  n('resist_beast_inspire', '抗灵兽鼓舞', 'beast'),
  p('xuanjue_buff', '强化玄诀', 'gameplay'),
  p('xuanjue_debuff', '弱化玄诀', 'gameplay'),
  p('faxiang_buff', '强化法相', 'gameplay'),
  p('faxiang_debuff', '弱化法相', 'gameplay'),
  p('benming_buff', '强化本命物', 'gameplay'),
  p('benming_debuff', '弱化本命物', 'gameplay'),
  p('wushuang_break', '无双击破', 'gameplay'),
  p('wushuang_guard', '无双守护', 'gameplay'),
  n('shenqu_pressure', '神躯威压', 'gameplay'),
  n('shenqu_resist', '神躯抗性', 'gameplay'),
  n('zhibao_pressure', '至宝威压', 'gameplay'),
  n('zhibao_resist', '至宝抗性', 'gameplay'),
  n('benyuan_pressure', '本源威压', 'gameplay'),
  n('benyuan_resist', '本源抗性', 'gameplay'),
  n('dandao_pressure', '丹道威压', 'gameplay'),
  n('dandao_resist', '丹道抗性', 'gameplay'),
  n('spirit_pressure', '灵压', 'gameplay'),
  n('daoli_resist', '道力抗性', 'gameplay'),
]

const ATTRIBUTE_SECTIONS = [
  { id: 'core', name: '核心', groups: ['combat'] },
  { id: 'base', name: '基础', groups: ['basic'] },
  { id: 'battle', name: '战斗', groups: ['battle', 'resist', 'ignore'] },
  { id: 'arts', name: '术法', groups: ['dao', 'shield', 'beast'] },
  { id: 'special', name: '玩法', groups: ['gameplay'] },
]

function formatValue(raw, format) {
  if (typeof raw !== 'string' && !Number.isSafeInteger(raw)) return '—'
  const text = String(raw).trim()
  if (!/^[+-]?[0-9]{1,128}$/.test(text)) return '—'
  if (format !== 'percent') return text
  const digits = text.replace(/^[+-]?0*/, '') || '0'
  const whole = digits.slice(0, -1) || '0'
  const fraction = digits.slice(-1)
  return (text.startsWith('-') && digits !== '0' ? '-' : '') + whole + (fraction === '0' ? '' : '.' + fraction) + '%'
}

function buildAttributeSections(extraAttributes, core) {
  const groups = GROUPS.map(([id, name]) => ({
    id, name,
    attributes: ATTRIBUTES.filter(attr => attr.group === id).map(attr => ({
      key: attr.key,
      label: attr.label,
      tone: id === 'battle' ? 'gold' : id === 'resist' ? 'blue' : 'jade',
      value: formatValue(extraAttributes[attr.key] ?? extraAttributes[attr.label], attr.format),
    })).filter(attr => attr.value !== '—'),
  }))
  // The core grid also retains the original explanations for block and armor.
  const attributes = core.concat(groups.find(group => group.id === 'combat').attributes)
  const attributeSections = ATTRIBUTE_SECTIONS.map(({ id, name, groups: ids }) => ({
    id, name,
    groups: groups.filter(group => group.id !== 'combat' && group.attributes.length && ids.includes(group.id)),
  })).filter(section => section.id === 'core' || section.groups.length)
  const attributeCount = groups.reduce((sum, group) => sum + group.attributes.length,
    core.filter(attr => attr.value !== '—').length)
  return { attributes, attributeSections, attributeCount }
}

module.exports = {
  EXTRA_ATTRIBUTE_GROUPS: GROUPS.map(([id, name]) => ({ id, name })),
  ATTRIBUTE_SECTIONS, EXTRA_ATTRIBUTES: ATTRIBUTES, formatExtraAttributeValue: formatValue, buildAttributeSections,
}
