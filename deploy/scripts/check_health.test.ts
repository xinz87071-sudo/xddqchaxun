import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'

const processes = new Set<ReturnType<typeof spawn>>()

afterEach(() => {
  for (const child of processes) child.kill()
  processes.clear()
})

describe('health check script', () => {
  it('uses the configured public Host when probing a loopback service', async () => {
    let receivedHost = ''
    const server = createServer((request, response) => {
      receivedHost = request.headers.host || ''
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({ ok: true }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected an IPv4 test listener')

    const child = spawn(process.execPath, ['deploy/scripts/check_health.mjs'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        WENDINGTAI_HEALTH_URL: `http://127.0.0.1:${address.port}/healthz`,
        WENDINGTAI_HEALTH_HOST: 'health.example.test',
      },
      stdio: 'ignore',
    })
    processes.add(child)
    const exitCode = await new Promise<number | null>((resolve) => child.once('exit', resolve))
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))

    expect(exitCode).toBe(0)
    expect(receivedHost).toBe('health.example.test')
  })
})
