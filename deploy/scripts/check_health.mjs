import http from 'node:http'
import https from 'node:https'

const url = process.env.WENDINGTAI_HEALTH_URL || 'http://127.0.0.1:5199/healthz'
const host = process.env.WENDINGTAI_HEALTH_HOST || 'xddqone.xyz'

function requestHealth() {
  const target = new URL(url)
  const client = target.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const request = client.request(target, {
      headers: { Host: host },
      timeout: 5000,
    }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk) => { body += chunk })
      response.on('end', () => resolve({ statusCode: response.statusCode || 0, body }))
    })
    request.once('error', reject)
    request.once('timeout', () => request.destroy(new Error('health check timed out')))
    request.end()
  })
}

try {
  const response = await requestHealth()
  const body = JSON.parse(response.body)
  if (response.statusCode < 200 || response.statusCode >= 300 || body?.ok !== true) {
    throw new Error(`health check returned HTTP ${response.statusCode}`)
  }
  process.stdout.write(`${JSON.stringify(body)}\n`)
} catch (error) {
  process.stderr.write(`Wendingtai health check failed: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
