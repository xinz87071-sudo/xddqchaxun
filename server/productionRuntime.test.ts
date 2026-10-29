import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createMiddlewareRunner, type HttpMiddleware } from './http/middleware.ts'

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const packageJson = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>
}
const service = fs.readFileSync(path.join(sourceRoot, 'deploy/systemd/wendingtai.service'), 'utf8')
const dailyCollectionService = fs.readFileSync(
  path.join(sourceRoot, 'deploy/systemd/wendingtai-daily-collection.service'),
  'utf8',
)
const releasePlan = fs.readFileSync(path.join(sourceRoot, 'deploy/scripts/releasePlan.mjs'), 'utf8')
const entrypoint = fs.readFileSync(path.join(sourceRoot, 'server/index.ts'), 'utf8')
const application = fs.readFileSync(path.join(sourceRoot, 'server/application.ts'), 'utf8')
const projectionEngine = fs.readFileSync(path.join(sourceRoot, 'server/crossProjectionEngine.ts'), 'utf8')
const projectionRunner = fs.readFileSync(path.join(sourceRoot, 'server/crossProjectionRunner.ts'), 'utf8')
const servers = new Set<http.Server>()

afterEach(async () => {
  await Promise.all([...servers].map((server) => new Promise<void>((resolve, reject) => {
    if (!server.listening) return resolve()
    server.close((error) => error ? reject(error) : resolve())
  })))
  servers.clear()
})

describe('standalone production runtime', () => {
  it('builds and starts a bundled Node HTTP entrypoint', () => {
    expect(packageJson.scripts.build).toContain('npm run build:server')
    expect(packageJson.scripts['build:server']).toContain('esbuild server/index.ts')
    expect(packageJson.scripts['build:server']).toContain('--platform=node')
    expect(packageJson.scripts['build:server']).toContain('esbuild server/crossProjectionWorker.ts')
    expect(packageJson.scripts['build:server']).toContain('--outfile=dist-server/crossProjectionWorker.mjs')
    expect(packageJson.scripts['build:server']).toContain('esbuild server/crossProjectionStoreWorker.ts')
    expect(packageJson.scripts['build:server']).toContain('--outfile=dist-server/crossProjectionStoreWorker.mjs')
    expect(projectionRunner).toContain("new URL('./crossProjectionWorker.mjs', import.meta.url)")
    expect(projectionRunner).toContain('new Worker(url,')
    expect(packageJson.scripts['start:server']).toBe('node dist-server/index.mjs')
    expect(entrypoint).toContain("createServer(application.handler)")
  })

  it('does not run Vite or retain development dependencies in a candidate release', () => {
    expect(service).toContain('/usr/bin/node /srv/wendingtai/current/dist-server/index.mjs')
    expect(service).not.toContain('vite/bin/vite.js')
    expect(releasePlan).toContain('npm run build')
    expect(releasePlan).toContain('npm prune --omit=dev')
    expect(releasePlan.indexOf('npm run build')).toBeLessThan(releasePlan.indexOf('npm prune --omit=dev'))
  })

  it('runs versioned Python scripts while retaining persistent runtime data', () => {
    const runtimeRoot = 'XDDQ_RUNTIME_ROOT=/srv/wendingtai/runtime'
    const scriptsRoot = 'XDDQ_SCRIPTS_ROOT=/srv/wendingtai/current/runtime/scripts'
    expect(service).toContain(
      `ExecStart=/usr/bin/env ${runtimeRoot} ${scriptsRoot} /usr/bin/node /srv/wendingtai/current/dist-server/index.mjs`,
    )
    expect(dailyCollectionService).toContain(
      `ExecStart=/usr/bin/env ${runtimeRoot} ${scriptsRoot} /usr/bin/bash /srv/wendingtai/current/deploy/scripts/run_daily_collection.sh`,
    )
    expect(service).toContain('ReadWritePaths=/srv/wendingtai/runtime')
    expect(dailyCollectionService).toContain('ReadWritePaths=/srv/wendingtai/runtime')
  })

  it('uses an available Python 3 interpreter for read-only local-data queries', () => {
    expect(application).toMatch(/process\.env\.XDDQ_PYTHON\s*\|\|\s*\(process\.platform === 'win32' \? 'python' : 'python3'\)/)
  })

  it('keeps display, maintained, and routing region loaders separate', () => {
    expect(application).toContain('async function loadMaintainedRegions()')
    expect(application).toContain('async function loadRoutingRegions()')
    expect(application).not.toContain('loadSourceRegions')
    expect(application).toMatch(
      /async function loadCrossSnapshots\(\): Promise<LocalCrossSnapshot\[\]> \{\s*return \(await getCrossProjectionCache\(\).read\(\)\).snapshot.snapshots/,
    )
    expect(application).toMatch(
      /async function loadCurrentRegionCatalog\(\): Promise<CurrentRegionCatalog> \{\s*return \(await getCrossProjectionCache\(\).read\(\)\).snapshot.catalog/,
    )
    expect(projectionEngine).toContain('const sourceRegions = mergeFullUnionRegions(reference, maintained)')
    expect(projectionEngine).toMatch(
      /const sourceRegions = mergeFullUnionRegions\(reference, maintained\)[\s\S]*?sourceRegions,\s*dbPath:/,
    )
    expect(projectionEngine).toContain('buildFullUnionSnapshots(reference, results, maintained)')
    expect(projectionEngine).toContain('const plan = await planCurrentRegionCatalog({')
    expect(projectionEngine).toContain('members, mountainReference,')
    expect(projectionEngine).not.toMatch(/siteAuth\.|from ['"].*secrets|refreshCurrentRegionCatalog\(|saveRegionMergeStateAtomic\(/)
    expect(application).toMatch(
      /async function loadRoutingRegions\(\): Promise<RegionRow\[\]> \{[\s\S]*?buildFullUnionRoutingRegions\(/,
    )
    expect(application).toMatch(
      /pathname === '\/local-admin\/cross-regions\/options'[\s\S]*?loadManualRatingProjectionContext\(\)[\s\S]*?buildAdminCrossRegionOptions\(regions, reference\)[\s\S]*?mountainCatalogMaxSid: catalog\.maxSid/,
    )
  })

  it('returns a standalone 404 after all API middleware decline a request', async () => {
    const declined: HttpMiddleware = (_request, _response, next) => next()
    const handler = createMiddlewareRunner([declined], (response, status, value) => {
      response.statusCode = status
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify(value))
    })
    const server = http.createServer(handler)
    servers.add(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected IPv4 listener')

    const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      http.get(`http://127.0.0.1:${address.port}/missing`, (result) => {
        let body = ''
        result.setEncoding('utf8')
        result.on('data', (chunk) => { body += chunk })
        result.on('end', () => resolve({ status: result.statusCode || 0, body }))
      }).once('error', reject)
    })

    expect(response.status).toBe(404)
    expect(JSON.parse(response.body)).toMatchObject({ error: 'endpoint_not_found' })
  })

  it('does not run a later handler twice when a middleware calls next then rejects', async () => {
    let laterCalls = 0
    const callsNextThenRejects: HttpMiddleware = async (_request, _response, next) => {
      next()
      throw new Error('late rejection')
    }
    const laterHandler: HttpMiddleware = (_request, response) => {
      laterCalls += 1
      response.statusCode = 204
      response.end()
    }
    const handler = createMiddlewareRunner([callsNextThenRejects, laterHandler], () => {
      throw new Error('unexpected fallback')
    })
    const server = http.createServer(handler)
    servers.add(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Expected IPv4 listener')

    const status = await new Promise<number>((resolve, reject) => {
      http.get(`http://127.0.0.1:${address.port}/`, (result) => {
        result.resume()
        result.on('end', () => resolve(result.statusCode || 0))
      }).once('error', reject)
    })

    expect(status).toBe(204)
    expect(laterCalls).toBe(1)
  })
})
