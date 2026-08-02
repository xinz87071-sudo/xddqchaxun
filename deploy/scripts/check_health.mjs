const url = process.env.WENDINGTAI_HEALTH_URL || 'http://127.0.0.1:5199/healthz'

try {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
  const body = await response.json()
  if (!response.ok || body?.ok !== true) throw new Error(`health check returned HTTP ${response.status}`)
  process.stdout.write(`${JSON.stringify(body)}\n`)
} catch (error) {
  process.stderr.write(`Wendingtai health check failed: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
