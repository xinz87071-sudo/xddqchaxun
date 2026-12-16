import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Plugin, ViteDevServer } from 'vite'
import config from './vite.config'

afterEach(() => vi.unstubAllEnvs())

function developmentHook() {
  const plugin = (config as { plugins: Plugin[] }).plugins.find(p => p.name === 'wendingtai-development-application')
  const hook = plugin?.configureServer
  if (typeof hook !== 'function') throw new Error('development_hook_missing')
  return hook
}

function serverFixture() {
  const application = { handler: vi.fn(), close: vi.fn() }
  const createWendingtaiApplication = vi.fn(() => application)
  const server = { ssrLoadModule: vi.fn(async () => ({ createWendingtaiApplication })),
    middlewares: { use: vi.fn() }, httpServer: { once: vi.fn() } }
  return { application, createWendingtaiApplication, server }
}

describe('Vite application isolation', () => {
  it('never imports or starts the real application while Vitest constructs its Vite server', async () => {
    vi.stubEnv('VITEST', 'true')
    const { server, createWendingtaiApplication } = serverFixture()
    await developmentHook()(server as unknown as ViteDevServer)
    expect(server.ssrLoadModule).not.toHaveBeenCalled()
    expect(createWendingtaiApplication).not.toHaveBeenCalled()
    expect(server.middlewares.use).not.toHaveBeenCalled()
  })

  it('still mounts the application for an actual development server', async () => {
    vi.stubEnv('VITEST', 'false')
    const { server, application } = serverFixture()
    await developmentHook()(server as unknown as ViteDevServer)
    expect(server.ssrLoadModule).toHaveBeenCalledWith('/server/application.ts')
    expect(server.middlewares.use).toHaveBeenCalledWith(application.handler)
    expect(server.httpServer.once).toHaveBeenCalledWith('close', expect.any(Function))
  })
})

describe('Vite test discovery', () => {
  it('stores test results outside persistent site runtime', () => {
    expect((config as { cacheDir?: string }).cacheDir?.replaceAll('\\', '/')).toMatch(/\/node_modules\/\.cache\/vitest$/)
  })

  it('does not collect tests from old releases, worktrees or local replica backups', () => {
    const testConfig = config as { test?: { exclude?: string[] } }

    expect(testConfig.test?.exclude).toEqual(expect.arrayContaining([
      '**/.local-code-backups/**',
      '**/.codex-sync-backup/**',
      '**/.worktrees/**',
      '**/.production-prune-check/**',
      '**/.smoke-runtime/**',
    ]))
  })
})
