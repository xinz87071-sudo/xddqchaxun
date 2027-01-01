import type { Member } from '../api/types'
import {
  EXTRA_ATTRIBUTE_GROUPS,
  EXTRA_ATTRIBUTES,
  formatExtraAttributeValue,
  type ExtraAttributeFormat,
} from '../localData/attributeCatalog'
import { formatAttrPercent, formatRawAttributeValue } from './format'

export interface MemberAttributeOption {
  key: string
  label: string
}

export interface MemberAttributeGroup {
  id: string
  name: string
  options: readonly MemberAttributeOption[]
}

export interface MemberAttributeDefinition extends MemberAttributeOption {
  groupId: string
  defaultVisible: boolean
  read(member: Member): string | null
  format(raw: string | null): string
}

function numericText(value: unknown): string | null {
  if (value == null || value === '') return null
  const text = String(value).replace(/,/g, '').trim()
  return /^[+-]?\d+(?:\.\d+)?$/.test(text) ? text : null
}

function percentAttribute(key: keyof Member, label: string, defaultVisible: boolean): MemberAttributeDefinition {
  return {
    key,
    label,
    groupId: 'core',
    defaultVisible,
    read: member => numericText(member[key]),
    format: raw => formatAttrPercent(raw),
  }
}

function rawAttribute(key: keyof Member, label: string): MemberAttributeDefinition {
  return {
    key,
    label,
    groupId: 'core',
    defaultVisible: false,
    read: member => numericText(member[key]),
    format: raw => formatRawAttributeValue(raw),
  }
}

const CORE_ATTRIBUTES: readonly MemberAttributeDefinition[] = [
  percentAttribute('damage_buff', '增伤', true),
  percentAttribute('damage_reduction', '减伤', true),
  {
    key: 'bonus_sum',
    label: '增减和',
    groupId: 'core',
    defaultVisible: true,
    read: member => numericText((Number(member.damage_buff) || 0) + (Number(member.damage_reduction) || 0)),
    format: raw => formatAttrPercent(raw),
  },
  percentAttribute('strong_spirit', '强灵', true),
  percentAttribute('weak_spirit', '弱灵', true),
  percentAttribute('strong_heal', '强疗', true),
  percentAttribute('weak_heal', '弱疗', true),
  rawAttribute('parry', '格挡'),
  rawAttribute('reduce_parry', '抗格挡'),
  rawAttribute('breaking_armor', '破甲'),
  rawAttribute('reduce_breaking_armor', '抗破甲'),
]

function extraAttribute(key: string, label: string, format: ExtraAttributeFormat): MemberAttributeDefinition {
  return {
    key: `extra.${key}`,
    label,
    groupId: 'extra',
    defaultVisible: false,
    read: member => numericText(member.extra_attributes?.[key]),
    format: raw => formatExtraAttributeValue(raw, format),
  }
}

const EXTRA_ATTRIBUTE_DEFINITIONS = EXTRA_ATTRIBUTES.map(attribute => {
  const definition = extraAttribute(attribute.key, attribute.label, attribute.format)
  return { ...definition, groupId: attribute.group }
})

export const MEMBER_ATTRIBUTE_OPTIONS: readonly MemberAttributeDefinition[] = [
  ...CORE_ATTRIBUTES,
  ...EXTRA_ATTRIBUTE_DEFINITIONS,
]

const optionsByKey = new Map(MEMBER_ATTRIBUTE_OPTIONS.map(option => [option.key, option]))

export type MemberAttributeView = 'table' | 'list'

export const DEFAULT_TABLE_MEMBER_ATTRIBUTE_KEYS = [
  'damage_buff',
  'damage_reduction',
  'bonus_sum',
  'strong_spirit',
  'weak_spirit',
  'strong_heal',
  'weak_heal',
] as const

export const DEFAULT_LIST_MEMBER_ATTRIBUTE_KEYS = [
  'damage_buff',
  'damage_reduction',
] as const

export const MEMBER_ATTRIBUTE_GROUPS: readonly MemberAttributeGroup[] = [
  {
    id: 'core',
    name: '基础属性',
    options: CORE_ATTRIBUTES.map(({ key, label }) => ({ key, label })),
  },
  ...EXTRA_ATTRIBUTE_GROUPS.map(group => ({
    id: group.id,
    name: group.name,
    options: EXTRA_ATTRIBUTE_DEFINITIONS
      .filter(option => option.groupId === group.id)
      .map(({ key, label }) => ({ key, label })),
  })),
]

export function isMemberAttributeKey(value: unknown): value is string {
  return typeof value === 'string' && optionsByKey.has(value)
}

export function getMemberAttributeDefinition(key: string): MemberAttributeDefinition | undefined {
  return optionsByKey.get(key)
}

export function memberAttributeDisplay(member: Member, definition: MemberAttributeDefinition): string {
  return definition.format(definition.read(member))
}

export function memberAttributeSortValue(member: Member, definition: MemberAttributeDefinition): string | null {
  return definition.read(member)
}

export function compareMemberAttributeValues(left: string, right: string): number {
  const parse = (raw: string) => {
    const negative = raw.startsWith('-')
    const [integer = '0', fraction = ''] = raw.replace(/^[+-]/, '').split('.')
    return { negative, integer: integer.replace(/^0+/, '') || '0', fraction }
  }
  const a = parse(left)
  const b = parse(right)
  if (a.negative !== b.negative) return a.negative ? -1 : 1
  const scale = Math.max(a.fraction.length, b.fraction.length)
  const aFraction = a.fraction.padEnd(scale, '0')
  const bFraction = b.fraction.padEnd(scale, '0')
  const magnitude = a.integer.length - b.integer.length
    || (a.integer < b.integer ? -1 : a.integer > b.integer ? 1 : 0)
    || (aFraction < bFraction ? -1 : aFraction > bFraction ? 1 : 0)
  return a.negative ? -magnitude : magnitude
}

const STORAGE_KEY = 'wendingtai.member-attribute-columns.v1'

function defaultMemberAttributeKeys(view: MemberAttributeView): readonly string[] {
  return view === 'list' ? DEFAULT_LIST_MEMBER_ATTRIBUTE_KEYS : DEFAULT_TABLE_MEMBER_ATTRIBUTE_KEYS
}

function memberAttributeStorageKey(view: MemberAttributeView) {
  return `${STORAGE_KEY}.${view}`
}

export function loadMemberAttributeSelection(view: MemberAttributeView = 'table'): Set<string> {
  if (typeof window === 'undefined') return new Set(defaultMemberAttributeKeys(view))
  try {
    const raw = window.localStorage.getItem(memberAttributeStorageKey(view))
    if (raw != null) {
      const parsed: unknown = JSON.parse(raw)
      if (Array.isArray(parsed)) {
        return new Set(parsed.filter(isMemberAttributeKey))
      }
    }
  } catch { /* Storage is optional; fall back to the default columns. */ }
  return new Set(defaultMemberAttributeKeys(view))
}

export function saveMemberAttributeSelection(view: MemberAttributeView, keys: Iterable<string>): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(memberAttributeStorageKey(view), JSON.stringify([...keys]))
  } catch { /* Storage is optional. */ }
}
