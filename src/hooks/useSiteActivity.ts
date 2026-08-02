import { useEffect } from 'react'

interface ActivityBatch {
  pageViews: number
  clicks: number
}

let pending: ActivityBatch = { pageViews: 0, clicks: 0 }
let lastTrackedLocation = ''
let trackerCount = 0
let intervalId: number | null = null

function restore(batch: ActivityBatch) {
  pending.pageViews += batch.pageViews
  pending.clicks += batch.clicks
}

function flush(useBeacon = false) {
  if (!pending.pageViews && !pending.clicks) return
  const batch = pending
  pending = { pageViews: 0, clicks: 0 }
  const body = JSON.stringify(batch)
  if (useBeacon && navigator.sendBeacon) {
    const accepted = navigator.sendBeacon(
      '/api/metrics/activity',
      new Blob([body], { type: 'application/json' }),
    )
    if (!accepted) restore(batch)
    return
  }
  void fetch('/api/metrics/activity', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    credentials: 'same-origin',
    keepalive: true,
  }).catch(() => restore(batch))
}

function handleDocumentClick(event: MouseEvent) {
  if (event.isTrusted) pending.clicks += 1
}

function handlePageHide() {
  flush(true)
}

export function useSiteActivity(location: string) {
  useEffect(() => {
    if (location === lastTrackedLocation) return
    lastTrackedLocation = location
    pending.pageViews += 1
  }, [location])

  useEffect(() => {
    trackerCount += 1
    if (trackerCount === 1) {
      document.addEventListener('click', handleDocumentClick, { capture: true })
      window.addEventListener('pagehide', handlePageHide)
      intervalId = window.setInterval(() => flush(), 10_000)
    }
    return () => {
      trackerCount -= 1
      if (trackerCount > 0) return
      document.removeEventListener('click', handleDocumentClick, { capture: true })
      window.removeEventListener('pagehide', handlePageHide)
      if (intervalId != null) window.clearInterval(intervalId)
      intervalId = null
      flush()
    }
  }, [])
}
