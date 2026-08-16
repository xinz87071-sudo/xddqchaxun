import { createServer } from 'node:http'
import { createWendingtaiApplication } from './application.ts'
import { runStartupDataMigrations } from './startupDataMigrations.ts'

function parsePort(value: string | undefined) {
  const port = Number(value || 5199)
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('WENDINGTAI_PORT must be an integer between 1 and 65535.')
  }
  return port
}

function resolveHost(value: string | undefined) {
  const host = value || '127.0.0.1'
  if (host !== '127.0.0.1' && host !== '::1') {
    throw new Error('WENDINGTAI_HOST must be a loopback address.')
  }
  return host
}

const port = parsePort(process.env.WENDINGTAI_PORT)
const host = resolveHost(process.env.WENDINGTAI_HOST)
runStartupDataMigrations()
const application = createWendingtaiApplication()
const server = createServer(application.handler)
let closing = false

function shutdown(signal: string) {
  if (closing) return
  closing = true
  application.close()
  server.close((error) => {
    if (error) {
      console.error(`[wendingtai] ${signal} shutdown failed`, error)
      process.exitCode = 1
    }
    process.exit()
  })
  setTimeout(() => process.exit(1), 25_000).unref()
}

server.once('error', (error) => {
  console.error('[wendingtai] failed to listen', error)
  application.close()
  process.exitCode = 1
})
server.listen(port, host, () => {
  console.info(`[wendingtai] listening on http://${host}:${port}`)
})
process.once('SIGTERM', () => shutdown('SIGTERM'))
process.once('SIGINT', () => shutdown('SIGINT'))
