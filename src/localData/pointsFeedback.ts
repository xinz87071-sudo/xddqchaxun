export const POINTS_EVENT = 'wendingtai:points'
export type PointsReceipt = { kind: 'charged'; remaining: number } | { kind: 'exhausted'; ads: number }

// Keep JSON and NDJSON payloads unchanged. Only actual charges have a receipt.
export function reportPoints(response: Response) {
  if (typeof window === 'undefined') return
  const marker = response.headers?.get?.('x-wendingtai-points')
  let detail: PointsReceipt
  if (response.status === 200 && marker === 'charged') {
    const remaining = response.headers.get('x-wendingtai-points-remaining')
    if (!remaining || !/^[0-9]{1,5}$/.test(remaining)) return
    detail = { kind: 'charged', remaining: Number(remaining) }
  } else if (response.status === 429 && marker === 'exhausted') {
    const ads = Number(response.headers.get('x-wendingtai-points-ads'))
    detail = { kind: 'exhausted', ads: Number.isSafeInteger(ads) && ads > 0 ? ads : 0 }
  } else return
  window.dispatchEvent(new CustomEvent<PointsReceipt>(POINTS_EVENT, { detail }))
}
