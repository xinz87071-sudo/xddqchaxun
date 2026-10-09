import { createServer } from 'node:http'
import { once } from 'node:events'
import { expect, it } from 'vitest'
import { sendJsonLineStream } from './jsonLineStream.ts'

it('flushes real first-response bytes, disables proxy buffering and cancels on disconnect', async () => {
  let cancelled!: () => void
  const aborted = new Promise<void>(resolve => { cancelled = resolve })
  const server = createServer((_req, res) => {
    void sendJsonLineStream(res, async (emit, signal) => {
      await emit({ type: 'meta', q: '蓬莱山' })
      await emit({ type: 'members', rows: [{ name: '先到的结果' }] })
      await new Promise<void>(resolve => signal.addEventListener('abort', () => { cancelled(); resolve() }, { once: true }))
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address() as { port: number }
    const response = await fetch(`http://127.0.0.1:${address.port}/`, { signal: AbortSignal.timeout(5000) })
    expect(response.headers.get('content-type')).toContain('application/x-ndjson')
    expect(response.headers.get('x-accel-buffering')).toBe('no')
    expect(response.status).toBe(200)
    expect(response.headers.get('x-wendingtai-stream-status')).toBe('200')
    expect(response.headers.get('cache-control')).toBe('no-store')
    const reader = response.body!.getReader()
    const first = new TextDecoder().decode((await reader.read()).value)
    expect(first).toContain('先到的结果')
    expect(first).not.toContain('"type":"done"')
    await reader.cancel()
    await aborted
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) }
})

it('keeps partial results and redacts private errors inside the stream', async () => {
  const server = createServer((_req, res) => {
    void sendJsonLineStream(res, async emit => {
      await emit({ type: 'members', rows: [{ name: '先到' }] })
      throw new Error('private source SQL diagnostic')
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address() as { port: number }
    const body = await (await fetch(`http://127.0.0.1:${address.port}/`)).text()
    expect(body).toContain('先到')
    expect(body).toContain('"type":"error"')
    expect(body).not.toContain('private source')
    expect(body).not.toContain('"type":"done"')
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) }
})
