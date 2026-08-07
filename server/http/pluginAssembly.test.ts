import { describe, expect, it } from 'vitest'
import type { Plugin } from 'vite'
import { createHttpPluginAssembly } from './pluginAssembly.ts'

function plugin(name: string): Plugin {
  return { name }
}

describe('HTTP plugin assembly', () => {
  it('keeps the security boundary ahead of all request handlers', () => {
    const plugins = createHttpPluginAssembly(
      plugin('wendingtai-security'),
      plugin('xddq-local-data'),
      plugin('xddq-api-proxy'),
    )

    expect(plugins.map((item) => item.name)).toEqual([
      'wendingtai-security',
      'xddq-local-data',
      'xddq-api-proxy',
    ])
  })
})
