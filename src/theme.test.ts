import fs from 'node:fs'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { applyTheme, getInitialTheme } from './theme'

const themeInitializer = fs.readFileSync(fileURLToPath(new URL('../public/theme-init.js', import.meta.url)), 'utf8')

describe('theme initialization', () => {
  it('starts light regardless of a previously saved dark choice or system-dark preference', () => {
    const dataset: Record<string, string> = { theme: 'dark' }
    const getItem = vi.fn(() => 'dark')
    const matchMedia = vi.fn(() => ({ matches: false }))

    runInNewContext(themeInitializer, {
      document: { documentElement: { dataset } },
      localStorage: { getItem },
      matchMedia,
    })

    expect(dataset.theme).toBe('light')
    expect(getItem).not.toHaveBeenCalled()
    expect(matchMedia).not.toHaveBeenCalled()
    expect(getInitialTheme()).toBe('light')
  })

  it('applies the current page choice to the document root', () => {
    const dataset = {} as DOMStringMap

    applyTheme('dark', { dataset })

    expect(dataset.theme).toBe('dark')
  })

  it('sets a light HTML baseline and loads the new initializer before React', () => {
    const html = fs.readFileSync(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8')
    expect(html).toContain('<html lang="zh-CN" data-theme="light">')
    expect(html).toContain('/theme-init.js?v=light-default-20261008')
    expect(html.indexOf('/theme-init.js')).toBeLessThan(html.indexOf('/src/main.tsx'))
  })
})
