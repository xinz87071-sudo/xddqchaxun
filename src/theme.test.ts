import fs from 'node:fs'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { applyTheme, persistTheme, readStoredTheme, THEME_STORAGE_KEY } from './theme'

const themeInitializer = fs.readFileSync(fileURLToPath(new URL('../public/theme-init.js', import.meta.url)), 'utf8')

describe('theme initialization', () => {
  function initializeTheme(
    storage: { getItem: (key: string) => string | null } | null,
    options: { storageAccessThrows?: boolean; prefersLight?: boolean } = {},
  ) {
    const dataset: Record<string, string> = {}
    const matchMedia = vi.fn(() => ({ matches: options.prefersLight ?? false }))
    const getItem = storage ? vi.fn(storage.getItem) : null
    const context: Record<string, unknown> = {
      document: { documentElement: { dataset } },
      matchMedia,
    }
    Object.defineProperty(context, 'localStorage', {
      get() {
        if (options.storageAccessThrows) throw new Error('storage unavailable')
        return getItem ? { getItem } : null
      },
    })

    runInNewContext(themeInitializer, context)
    return { theme: dataset.theme, getItem, matchMedia }
  }

  it('restores a valid saved theme before React starts', () => {
    const savedDark = initializeTheme({ getItem: () => 'dark' })
    const savedLight = initializeTheme({ getItem: () => 'light' })

    expect(savedDark.theme).toBe('dark')
    expect(savedLight.theme).toBe('light')
    expect(savedDark.getItem).toHaveBeenCalledWith(THEME_STORAGE_KEY)
    expect(savedLight.getItem).toHaveBeenCalledWith(THEME_STORAGE_KEY)
  })

  it('defaults to light for missing or invalid values, even when the system is dark', () => {
    const missing = initializeTheme({ getItem: () => null }, { prefersLight: false })
    const invalid = initializeTheme({ getItem: () => 'sepia' }, { prefersLight: false })

    expect(missing.theme).toBe('light')
    expect(invalid.theme).toBe('light')
    expect(missing.matchMedia).not.toHaveBeenCalled()
    expect(invalid.matchMedia).not.toHaveBeenCalled()
  })

  it('defaults to light when storage access or getItem throws', () => {
    expect(initializeTheme(null, { storageAccessThrows: true }).theme).toBe('light')
    expect(initializeTheme({ getItem: () => { throw new Error('read failed') } }).theme).toBe('light')
  })

  it('uses the same saved-value fallback in React and persists manual choices', () => {
    expect(readStoredTheme(null)).toBe('light')
    expect(readStoredTheme({ getItem: () => 'dark', setItem: () => undefined })).toBe('dark')
    expect(readStoredTheme({ getItem: () => 'light', setItem: () => undefined })).toBe('light')
    expect(readStoredTheme({ getItem: () => 'invalid', setItem: () => undefined })).toBe('light')
    expect(readStoredTheme({ getItem: () => { throw new Error('read failed') }, setItem: () => undefined })).toBe('light')

    const values = new Map<string, string>()
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    }
    persistTheme('dark', storage)
    expect(readStoredTheme(storage)).toBe('dark')
    expect(values.get(THEME_STORAGE_KEY)).toBe('dark')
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
