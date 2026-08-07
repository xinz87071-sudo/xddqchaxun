import type { Plugin } from 'vite'

/**
 * Connect middleware is order-sensitive: request security must run before
 * local data and account routes. Keep that invariant outside Vite config.
 */
export function createHttpPluginAssembly(
  security: Plugin,
  localData: Plugin,
  api: Plugin,
): Plugin[] {
  return [security, localData, api]
}
