import type { JiuyouAccountOption } from './types'
import { compareCrossRegionHeadings, type CrossRegionHeading } from './ownedCrossRegions'
import { MANUAL_GAME_LOGIN_HEADERS } from '../../shared/manualGameLogin'

export interface GuixuJob {
  id: string
  type: 'guixu-collection'
  source: 'pool' | 'mumu'
  status: 'running' | 'success' | 'partial' | 'error'
  createdAt: string
  updatedAt: string
  message: string
  stage: 'queued' | 'login' | 'discover' | 'members' | 'revive' | 'export' | 'done' | 'error'
  progress: { current: number; total: number; percent: number }
  groupId: string | null
  allianceCount: number
  collectedAllianceCount: number
  memberCount: number
  optionalFailedCount: number
  workbookReady: boolean
  allianceSummaries: Array<{ rank: number; unionId: string; name: string; memberCount: number; totalPower: string }>
  loginDiagnostics?: import('./loginDiagnostics').LoginDiagnostics
}

export interface GuixuSummary {
  localMumuAvailable: boolean
  activeJobId: string | null
  jobs: GuixuJob[]
}

export type GuixuCollectionInput = { source: 'pool'; accountId: string } | { source: 'mumu' }

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}), ...init?.headers },
  })
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(body?.message || `请求失败（HTTP ${response.status}）`)
  return body as T
}

export function fetchGuixuSummary(signal?: AbortSignal) {
  return request<GuixuSummary>('/local-admin/guixu', { signal })
}

export interface GuixuAccountOption extends JiuyouAccountOption {
  crossRegion?: CrossRegionHeading | null
  homeSid?: number | null
}

function accountHeading(row: GuixuAccountOption): CrossRegionHeading {
  return row.crossRegion ?? {
    id: row.regionId ?? 0,
    label: row.crossServerName,
    minSid: row.homeSid ?? null,
    maxSid: row.homeSid ?? null,
  }
}

export async function fetchGuixuAccounts(signal?: AbortSignal) {
  const { rows } = await request<{ rows: GuixuAccountOption[] }>('/local-admin/guixu/accounts', { signal })
  // Sort before choosing the default, not just when rendering the dialog.
  rows.sort((a, b) => {
    return compareCrossRegionHeadings(accountHeading(a), accountHeading(b))
      || (a.homeSid ?? Infinity) - (b.homeSid ?? Infinity)
      || a.maskedAccount.localeCompare(b.maskedAccount, 'zh-CN', { numeric: true })
  })
  return { rows }
}

export function startGuixuCollection(input: GuixuCollectionInput) {
  return request<{ ok: true; jobId: string; status: 'queued' }>('/local-admin/guixu/collections', {
    method: 'POST', ...(input.source === 'pool' ? { headers: MANUAL_GAME_LOGIN_HEADERS } : {}), body: JSON.stringify(input),
  })
}

export async function fetchGuixuJob(id: string, signal?: AbortSignal) {
  const response = await request<{ job: GuixuJob }>(`/local-admin/guixu/jobs/${encodeURIComponent(id)}`, { signal })
  return response.job
}

export function canDownloadGuixu(job: GuixuJob | null | undefined) {
  return job?.status === 'success' && job.workbookReady
    && job.allianceCount === 16 && job.collectedAllianceCount === 16
}

export function guixuMountainRange(row: GuixuAccountOption) {
  const region = row.crossRegion
  if (region?.minSid != null && region.maxSid != null) return `(${region.minSid}–${region.maxSid} 山头)`
  return row.homeSid ? `(${row.homeSid} 山头)` : ''
}

export function filterGuixuAccounts(rows: GuixuAccountOption[], query: string) {
  const term = query.trim().toLocaleLowerCase()
  if (!term) return rows
  const range = term.match(/^([1-9]\d*)(?:\s*[-–—~]\s*(\d+))?\s*(山头)?$/)
  if (range) {
    const sid = Number(range[1])
    const matches = rows.filter(row => {
      const { minSid, maxSid } = accountHeading(row)
      if (minSid == null || maxSid == null) return false
      return range[2] ? minSid === sid && maxSid === Number(range[2]) : minSid <= sid && sid <= maxSid
    })
    if (matches.length || range[2] || range[3]) return matches
  }
  return rows.filter(row => [row.label, row.crossServerName, row.maskedAccount, row.mountainName, row.crossRegion?.label]
    .some(value => value?.toLocaleLowerCase().includes(term)))
}

export async function downloadGuixuWorkbook(id: string) {
  const response = await fetch(`/local-admin/guixu/jobs/${encodeURIComponent(id)}/workbook`, {
    credentials: 'include', headers: { Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(body?.message || `导出失败（HTTP ${response.status}）`)
  }
  const objectUrl = URL.createObjectURL(await response.blob())
  try {
    const anchor = document.createElement('a')
    anchor.href = objectUrl
    const encoded = response.headers.get('Content-Disposition')?.match(/filename\*=UTF-8''([^;]+)/i)?.[1]
    try { anchor.download = encoded ? decodeURIComponent(encoded) : '归墟战场_16妖盟成员明细.xlsx' }
    catch { anchor.download = '归墟战场_16妖盟成员明细.xlsx' }
    anchor.click()
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}
