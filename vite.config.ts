import type { Plugin } from 'vite'
import { defineConfig } from 'vite'
import { configDefaults } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadSecurityConfig } from './server/security.ts'

const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url))
const RUNTIME_ROOT = process.env.XDDQ_RUNTIME_ROOT || path.join(PROJECT_ROOT, 'runtime')
const SECURITY_CONFIG = loadSecurityConfig()

/**
 * Vite is a development-only frontend server. The API implementation lives in
 * server/application.ts and is also used by the standalone production entry.
 */
function developmentApplicationPlugin(): Plugin {
  let closeApplication: (() => void) | null = null
  return {
    name: 'wendingtai-development-application',
    async configureServer(server) {
      // Vitest also creates a Vite server; never open the real site's stores.
      if (process.env.VITEST === 'true') return
      const { createWendingtaiApplication } = await server.ssrLoadModule('/server/application.ts')
      const application = createWendingtaiApplication()
      closeApplication = application.close
      server.middlewares.use(application.handler)
      server.httpServer?.once('close', () => closeApplication?.())
    },
  }
}

// Fixed IPv4 + 5199 keeps local development compatible with the existing URL.
export default defineConfig({
  cacheDir: process.env.VITEST === 'true'
    ? path.join(PROJECT_ROOT, 'node_modules', '.cache', 'vitest')
    : path.join(RUNTIME_ROOT, 'cache', 'vite'),
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/recharts')) return 'charts'
        },
      },
    },
  },
  optimizeDeps: {
    noDiscovery: true,
    include: [
      'recharts',
      'react-dom/client',
      'use-sync-external-store/shim',
      'use-sync-external-store/shim/with-selector',
      'wouter',
      'wouter/use-browser-location',
    ],
  },
  plugins: [react(), developmentApplicationPlugin()],
  test: {
    exclude: [
      ...configDefaults.exclude,
      '**/.local-code-backups/**',
      '**/.codex-sync-backup/**',
      '**/.worktrees/**',
      '**/.production-prune-check/**',
      '**/.smoke-runtime/**',
      '**/artifacts/**',
      'runtime/scripts/**/*.test.cjs',
    ],
  },
  server: {
    host: '127.0.0.1',
    port: 5199,
    strictPort: true,
    allowedHosts: [...SECURITY_CONFIG.allowedHosts],
    // Persistent data must never become a Vite watch tree.
    watch: {
      ignored: ['**/runtime/**'],
    },
  },
  preview: {
    host: '127.0.0.1',
    port: 4199,
  },
})
