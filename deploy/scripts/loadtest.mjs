#!/usr/bin/env node

import http from 'node:http'
import https from 'node:https'

const MAX_CONNECTIONS = 20
const MAX_DURATION_SECONDS = 30
const PUBLIC_PATHS = new Set(['/', '/local-data/rankings'])

function usage(message) {
  if (message) console.error(`Error: ${message}`)
  console.error('Usage: node deploy/scripts/loadtest.mjs --url <http(s) URL> [--connections 10] [--seconds 15]')
  process.exit(2)
}

function option(name, fallback) {
  const index = process.argv.indexOf(name)
  if (index === -1) return fallback
  const value = Number(process.argv[index + 1])
  if (!Number.isInteger(value) || value < 1) usage(`${name} must be a positive integer`)
  return value
}

function textOption(name, fallback) {
  const index = process.argv.indexOf(name)
  if (index === -1) return fallback
  const value = process.argv[index + 1]
  if (!value || /[\r\n]/.test(value)) usage(`${name} is invalid`)
  return value
}

const urlIndex = process.argv.indexOf('--url')
if (urlIndex === -1 || !process.argv[urlIndex + 1]) usage('--url is required')

let target
try {
  target = new URL(process.argv[urlIndex + 1])
} catch {
  usage('--url must be a valid URL')
}
if (!['http:', 'https:'].includes(target.protocol)) usage('--url must use http or https')
if (target.username || target.password) usage('--url must not contain user information')
const validPublicTarget = (target.pathname === '/' && !target.search)
  || (target.pathname === '/local-data/rankings' && target.search === '?board=union_power')
if (!PUBLIC_PATHS.has(target.pathname) || !validPublicTarget) {
  usage('--url must target / or /local-data/rankings?board=union_power')
}

const connections = Math.min(option('--connections', 10), MAX_CONNECTIONS)
const seconds = Math.min(option('--seconds', 15), MAX_DURATION_SECONDS)
const hostHeader = textOption('--host-header', target.host)
const deadline = performance.now() + seconds * 1_000
const durations = []
const statuses = new Map()
let failures = 0

function requestOnce() {
  const client = target.protocol === 'https:' ? https : http
  return new Promise((resolve, reject) => {
    const request = client.request(target, {
      method: 'GET',
      headers: { Host: hostHeader },
      timeout: 10_000,
    }, (response) => {
      response.resume()
      response.once('end', () => resolve(response.statusCode || 0))
    })
    request.once('error', reject)
    request.once('timeout', () => request.destroy(new Error('request timed out')))
    request.end()
  })
}

async function worker() {
  while (performance.now() < deadline) {
    const startedAt = performance.now()
    try {
      const responseStatus = await requestOnce()
      const status = String(responseStatus)
      statuses.set(status, (statuses.get(status) || 0) + 1)
      if (responseStatus !== 200) failures += 1
    } catch {
      failures += 1
      statuses.set('network_error', (statuses.get('network_error') || 0) + 1)
    }
    durations.push(performance.now() - startedAt)
  }
}

await Promise.all(Array.from({ length: connections }, worker))
durations.sort((left, right) => left - right)
const elapsedMs = seconds * 1_000
const percentile = (value) => durations[Math.min(durations.length - 1, Math.floor(durations.length * value))] || 0
const requests = durations.length
const result = {
  target: target.toString(),
  method: 'GET',
  hostHeader,
  connections,
  seconds,
  requests,
  requestsPerSecond: Number((requests / (elapsedMs / 1_000)).toFixed(2)),
  statusCounts: Object.fromEntries([...statuses.entries()].sort(([left], [right]) => left.localeCompare(right))),
  failures,
  latencyMs: {
    p50: Number(percentile(0.5).toFixed(2)),
    p95: Number(percentile(0.95).toFixed(2)),
    max: Number((durations.at(-1) || 0).toFixed(2)),
  },
}

console.log(JSON.stringify(result, null, 2))
process.exitCode = failures ? 1 : 0
