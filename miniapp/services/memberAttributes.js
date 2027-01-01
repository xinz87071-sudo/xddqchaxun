// Member display attributes shared by the guild detail table and compact list.
// Mirrors the web MemberTable catalog: 11 core attributes + 48 extra attributes.
const { formatAttrPercent, formatRawAttributeValue } = require('./format')
const { EXTRA_ATTRIBUTES, EXTRA_ATTRIBUTE_GROUPS, formatExtraAttributeValue } = require('./extraAttributes')

const TABLE_STORAGE_KEY = 'guild.memberAttributes.table'
const LIST_STORAGE_KEY = 'guild.memberAttributes.list'

const CORE_DEFINITIONS = [
  { key: 'damage_buff', label: '增伤', kind: 'percent', defaultTable: true, defaultList: true },
  { key: 'damage_reduction', label: '减伤', kind: 'percent', defaultTable: true, defaultList: true },
  { key: 'bonus_sum', label: '增减和', kind: 'bonus_sum', defaultTable: true },
  { key: 'strong_spirit', label: '强灵', kind: 'percent', defaultTable: true },
  { key: 'weak_spirit', label: '弱灵', kind: 'percent', defaultTable: true },
  { key: 'strong_heal', label: '强疗', kind: 'percent', defaultTable: true },
  { key: 'weak_heal', label: '弱疗', kind: 'percent', defaultTable: true },
  { key: 'parry', label: '格挡', kind: 'raw' },
  { key: 'reduce_parry', label: '抗格挡', kind: 'raw' },
  { key: 'breaking_armor', label: '破甲', kind: 'raw' },
  { key: 'reduce_breaking_armor', label: '抗破甲', kind: 'raw' },
].map((definition) => ({ ...definition, groupId: 'core' }))

const EXTRA_DEFINITIONS = EXTRA_ATTRIBUTES.map((attribute) => ({
  key: `extra.${attribute.key}`,
  label: attribute.label,
  kind: 'extra',
  groupId: attribute.group,
  extraKey: attribute.key,
  extraFormat: attribute.format,
}))

const DEFINITIONS = [...CORE_DEFINITIONS, ...EXTRA_DEFINITIONS]
const DEFINITIONS_BY_KEY = new Map(DEFINITIONS.map((definition) => [definition.key, definition]))

const DEFAULT_TABLE_KEYS = CORE_DEFINITIONS.filter((definition) => definition.defaultTable).map((definition) => definition.key)
const DEFAULT_LIST_KEYS = CORE_DEFINITIONS.filter((definition) => definition.defaultList).map((definition) => definition.key)

const GROUP_DEFINITIONS = [
  { id: 'core', name: '基础属性', definitions: CORE_DEFINITIONS },
  ...EXTRA_ATTRIBUTE_GROUPS.map((group) => ({
    id: group.id,
    name: group.name,
    definitions: EXTRA_DEFINITIONS.filter((definition) => definition.groupId === group.id),
  })),
]

const ATTRIBUTE_GROUPS = GROUP_DEFINITIONS.map((group) => ({
  id: group.id,
  name: group.name,
  options: group.definitions.map(({ key, label }) => ({ key, label })),
}))

function numeric(value) {
  const parsed = Number(String(value == null ? '' : value).replace(/,/g, ''))
  return Number.isFinite(parsed) ? parsed : 0
}

function textNumber(value) {
  if (value == null || value === '') return null
  const text = String(value).replace(/,/g, '').trim()
  return /^[+-]?\d+(?:\.\d+)?$/.test(text) ? text : null
}

function attributeRawValue(member, definition) {
  if (!member || !definition) return null
  if (definition.kind === 'bonus_sum') {
    return textNumber(numeric(member.damage_buff) + numeric(member.damage_reduction))
  }
  if (definition.kind === 'percent' || definition.kind === 'raw') return textNumber(member[definition.key])
  const extra = member.extra_attributes || member.extraAttributes || {}
  return textNumber(extra[definition.extraKey] != null ? extra[definition.extraKey] : extra[definition.label])
}

function compactPercent(value) {
  return String(value).replace(/\.00%$/, '%').replace(/(\.\d)0%$/, '$1%')
}

function attributeDisplayValue(member, definition) {
  const raw = attributeRawValue(member, definition)
  if (raw == null) return '—'
  if (definition.kind === 'percent' || definition.kind === 'bonus_sum') return formatAttrPercent(raw)
  if (definition.kind === 'raw') return formatRawAttributeValue(raw)
  return formatExtraAttributeValue(raw, definition.extraFormat)
}

function buildMemberAttributes(member) {
  return DEFINITIONS.map((definition) => {
    const raw = attributeRawValue(member, definition)
    const value = attributeDisplayValue(member, definition)
    return {
      key: definition.key,
      label: definition.label,
      raw,
      value,
      compact: definition.kind === 'percent' || definition.kind === 'bonus_sum' ? compactPercent(value) : value,
    }
  })
}

function attributeSortValue(member, key) {
  return attributeRawValue(member, DEFINITIONS_BY_KEY.get(key))
}

function compareAttributeValues(left, right) {
  const parse = (raw) => {
    const negative = raw.startsWith('-')
    const [integer = '0', fraction = ''] = raw.replace(/^[+-]/, '').split('.')
    return { negative, integer: integer.replace(/^0+/, '') || '0', fraction }
  }
  const a = parse(left)
  const b = parse(right)
  if (a.negative !== b.negative) return a.negative ? -1 : 1
  const scale = Math.max(a.fraction.length, b.fraction.length)
  const af = a.fraction.padEnd(scale, '0')
  const bf = b.fraction.padEnd(scale, '0')
  const magnitude = a.integer.length - b.integer.length
    || (a.integer < b.integer ? -1 : a.integer > b.integer ? 1 : 0)
    || (af < bf ? -1 : af > bf ? 1 : 0)
  return a.negative ? -magnitude : magnitude
}

function isMemberAttributeKey(key) {
  return typeof key === 'string' && DEFINITIONS_BY_KEY.has(key)
}

function selectionFromStorage(value, keys) {
  if (Array.isArray(value)) return new Set(value.filter(isMemberAttributeKey))
  return new Set(keys)
}

function loadSelection(view, readStorage) {
  const keys = view === 'list' ? DEFAULT_LIST_KEYS : DEFAULT_TABLE_KEYS
  const storageKey = view === 'list' ? LIST_STORAGE_KEY : TABLE_STORAGE_KEY
  try {
    return selectionFromStorage(readStorage ? readStorage(storageKey) : undefined, keys)
  } catch {
    return new Set(keys)
  }
}

function saveSelection(view, keys, writeStorage) {
  try {
    if (writeStorage) writeStorage(view === 'list' ? LIST_STORAGE_KEY : TABLE_STORAGE_KEY, [...keys])
  } catch { /* Storage is optional. */ }
}

module.exports = {
  MEMBER_ATTRIBUTE_DEFINITIONS: DEFINITIONS,
  MEMBER_ATTRIBUTE_GROUPS: ATTRIBUTE_GROUPS,
  DEFAULT_TABLE_KEYS,
  DEFAULT_LIST_KEYS,
  TABLE_STORAGE_KEY,
  LIST_STORAGE_KEY,
  buildMemberAttributes,
  attributeSortValue,
  compareAttributeValues,
  isMemberAttributeKey,
  loadSelection,
  saveSelection,
}
