export interface LatestPowerTarget { unionId: string; unionName: string; serverId: number }
export interface LatestPowerJob {
  id: string
  status: 'running' | 'success' | 'partial' | 'error'
  createdAt: string
  updatedAt: string
  minSid: number
  maxSid: number
  total: number
  completed: number
  succeeded: number
  failed: number
  csvReady: boolean
  error?: string
}
export interface LatestPowerResult extends LatestPowerTarget {
  power: string | null
  method: 'official_rank' | 'member_detail_sum' | ''
  ok: boolean
  error: string
  collectedAt: string
}
export const LATEST_POWER_ERRORS = new Set([
  'no_usable_json', 'account_busy', 'login_failed', 'query_failed', 'query_timeout',
  'anti_abuse', 'incomplete_detail', 'worker_failed', 'interrupted', 'timeout', 'stopped',
])
export function latestPowerCsv(rows: LatestPowerResult[]): string {
  const safe = (value: string) => {
    const text = [...value].filter(character => {
      const code = character.charCodeAt(0)
      return code === 9 || code === 10 || code === 13 || code >= 32 && code !== 127
    }).join('')
    const escaped = /^[\s]*[=+\-@]/.test(text) ? `'${text}` : text
    return `"${escaped.replace(/"/g, '""')}"`
  }
  const display = (value: string | null) => {
    if (value == null) return ''
    const scaled = (BigInt(value) + 500_000_000n) / 1_000_000_000n
    return `${scaled / 1000n}.${String(scaled % 1000n).padStart(3, '0')}万亿`
  }
  return '\uFEFF' + [
    ['采集时间', '妖盟编号', '妖盟名称', '精确战力', '战力（万亿）', '查询状态', '战力来源', '失败原因'],
    ...rows.map(row => [row.collectedAt, row.unionId, row.unionName, row.power ?? '', display(row.power),
      row.ok ? '成功' : '失败', row.method === 'official_rank' ? '官方妖盟榜' : row.method === 'member_detail_sum' ? '完整成员详情求和' : '', row.error]),
  ].map(row => row.map(safe).join(',')).join('\r\n') + '\r\n'
}
