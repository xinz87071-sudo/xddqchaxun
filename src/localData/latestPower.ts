import type { LatestPowerJob, LatestPowerTarget } from '../../shared/latestPower'
import type { MountainRangeCatalog, MountainRangeValue } from '../components/mountainRange'
export type { LatestPowerJob } from '../../shared/latestPower'
export interface LatestPowerSummary { mountains: MountainRangeCatalog; jobs: LatestPowerJob[] }
export interface LatestPowerPreview { total: number; targets: LatestPowerTarget[] }
async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, credentials: 'include',
    headers: { Accept: 'application/json', ...(init?.body ? { 'Content-Type': 'application/json' } : {}) } })
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(body?.message || `请求失败（HTTP ${response.status}）`)
  return body as T
}
export function fetchLatestPowerSummary(signal?: AbortSignal) {
  return request<LatestPowerSummary>('/local-admin/latest-power', { signal })
}
export function fetchLatestPowerPreview(range: MountainRangeValue, signal?: AbortSignal) {
  return request<LatestPowerPreview>(`/local-admin/latest-power/preview?minSid=${range.minSid}&maxSid=${range.maxSid}`, { signal })
}
export function startLatestPower(range: MountainRangeValue & { concurrency?: number }, signal?: AbortSignal) {
  return request<{ job: LatestPowerJob }>('/local-admin/latest-power/jobs', { method: 'POST', body: JSON.stringify(range), signal })
}
export async function fetchLatestPowerJob(id: string, signal?: AbortSignal) {
  return (await request<{ job: LatestPowerJob }>(`/local-admin/latest-power/jobs/${encodeURIComponent(id)}`, { signal })).job
}
export async function downloadLatestPower(id: string) {
  const response = await fetch(`/local-admin/latest-power/jobs/${encodeURIComponent(id)}/csv`, { credentials: 'include' })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(body?.message || 'CSV 尚未准备好')
  }
  const url = URL.createObjectURL(await response.blob())
  try {
    const anchor = document.createElement('a'); anchor.href = url
    anchor.download = `最新战力_${id}.csv`; anchor.click()
  } finally { URL.revokeObjectURL(url) }
}
