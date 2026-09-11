export const MEMBER_FILTER_FIELDS = [
  { value: 'power', label: '个人战力', unit: '万亿' },
  { value: 'level', label: '等级', unit: '级' },
  { value: 'damage_buff', label: '增伤', unit: '%' },
  { value: 'damage_reduction', label: '减伤', unit: '%' },
  { value: 'strong_spirit', label: '强灵', unit: '%' },
  { value: 'weak_spirit', label: '弱灵', unit: '%' },
  { value: 'strong_heal', label: '强疗', unit: '%' },
  { value: 'weak_heal', label: '弱疗', unit: '%' },
] as const
export const MEMBER_FILTER_OPS = [
  { value: 'gt', label: '大于' }, { value: 'gte', label: '大于等于' },
  { value: 'lt', label: '小于' }, { value: 'lte', label: '小于等于' },
  { value: 'eq', label: '等于' }, { value: 'between', label: '区间' },
] as const
export type MemberFilterField = typeof MEMBER_FILTER_FIELDS[number]['value']
export interface MemberFilterCondition {
  field: MemberFilterField
  op: typeof MEMBER_FILTER_OPS[number]['value']
  value: string
  max?: string
}
export interface MemberSearchFilters {
  servers?: number[]
  unions?: string[]
  conditions?: MemberFilterCondition[]
  sort?: MemberFilterField | 'name' | 'default'
  direction?: 'asc' | 'desc'
}

export function parseMemberSearchFilters(raw: string): MemberSearchFilters {
  const value = JSON.parse(raw || '{}')
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('筛选条件格式错误')
  const { servers = [], unions = [], conditions = [], sort = 'default', direction = 'desc' } = value
  if (!Array.isArray(servers) || servers.length > 200 || servers.some(id => !Number.isSafeInteger(id) || id < 1)) throw new Error('区服条件无效')
  if (!Array.isArray(unions) || unions.length > 100 || unions.some(id => typeof id !== 'string' || !id || id.length > 64)) throw new Error('妖盟条件无效')
  if (!Array.isArray(conditions) || conditions.length > 16) throw new Error('最多添加16项条件')
  for (const condition of conditions) {
    if (!condition || !MEMBER_FILTER_FIELDS.some(f => f.value === condition.field) || !MEMBER_FILTER_OPS.some(o => o.value === condition.op)) throw new Error('筛选字段或比较方式无效')
    const valid = (v: unknown) => typeof v === 'string' && /^\d{1,18}(?:\.\d{1,12})?$/.test(v)
    const exact = (v: string) => { const [whole, fraction = ''] = v.split('.'); return BigInt(whole + fraction.padEnd(12, '0')) }
    if (!valid(condition.value) || (condition.op === 'between' && (!valid(condition.max) || exact(condition.max) < exact(condition.value)))) throw new Error('请填写有效数值，区间上限不能小于下限')
  }
  if ((sort !== 'name' && sort !== 'default' && !MEMBER_FILTER_FIELDS.some(f => f.value === sort)) || !['asc', 'desc'].includes(direction)) throw new Error('排序条件无效')
  return { servers: [...new Set<number>(servers)], unions: [...new Set<string>(unions)], conditions, sort, direction }
}
