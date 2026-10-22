import type { JiuyouAccountOption } from './types'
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

export function fetchGuixuAccounts(signal?: AbortSignal) {
  return request<{ rows: JiuyouAccountOption[] }>('/local-admin/guixu/accounts', { signal })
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

export function filterGuixuAccounts(rows: JiuyouAccountOption[], query: string) {
  const term = query.trim().toLocaleLowerCase()
  return rows.filter(row => !term || [row.label, row.crossServerName, row.maskedAccount, row.mountainName]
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
