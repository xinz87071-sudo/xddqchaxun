import type { ServerResponse } from 'node:http'

/** Private progressive response, with proxy buffering disabled and disconnect cancellation. */
export async function sendJsonLineStream(
  res: ServerResponse,
  run: (emit: (value: unknown) => Promise<void>, signal: AbortSignal) => Promise<void>,
) {
  const controller = new AbortController()
  const close = () => { if (!res.writableEnded) controller.abort() }
  res.once('close', close)
  res.statusCode = 200
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
  // Some WeChat runtimes omit statusCode in onHeadersReceived. This marker is
  // emitted only by an admitted HTTP 200 stream, never by JSON auth/errors.
  res.setHeader('X-Wendingtai-Stream-Status', '200')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Accel-Buffering', 'no')
  res.setHeader('Vary', 'Cookie')
  res.flushHeaders()
  const emit = async (value: unknown) => {
    if (controller.signal.aborted || res.destroyed) throw new Error('search_cancelled')
    if (!res.write(JSON.stringify(value) + '\n')) {
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => { res.off('drain', drain); res.off('close', gone) }
        const drain = () => { cleanup(); resolve() }
        const gone = () => { cleanup(); reject(new Error('search_cancelled')) }
        res.once('drain', drain)
        res.once('close', gone)
      })
    }
  }
  // Whitespace is legal between JSON lines and keeps slow upstream scans alive.
  const heartbeat = setInterval(() => { if (!res.destroyed && !res.writableNeedDrain) res.write('\n') }, 10_000)
  heartbeat.unref()
  try {
    await run(emit, controller.signal)
    await emit({ type: 'done' })
  } catch (error) {
    if (!controller.signal.aborted && !res.destroyed) {
      await emit({ type: 'error', message: error instanceof Error && error.message === 'search_timeout'
        ? '搜索查询超时，已到达的结果保留，请缩小筛选范围后重试'
        : '搜索未完成，已到达的结果保留，请重试' }).catch(() => {})
    }
  } finally {
    clearInterval(heartbeat)
    res.off('close', close)
    controller.abort()
    if (!res.destroyed) res.end()
  }
}
