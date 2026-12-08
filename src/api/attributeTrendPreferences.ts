import { api } from './client'
import type { AttributeTrendColumnKey } from '../pages/attributeTrendColumns'

const endpoint = '/user/preferences/attribute-trend'

export async function fetchAttributeTrendPreferences() {
  const { data } = await api.get<{ accountId: number; columns: AttributeTrendColumnKey[] | null }>(endpoint)
  return data
}

export async function saveAttributeTrendPreferences(accountId: number, columns: AttributeTrendColumnKey[]) {
  await api.put(endpoint, { accountId, columns })
}
