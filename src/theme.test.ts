import { describe, expect, it, vi } from 'vitest'
import { applyTheme, hasStoredTheme, persistTheme, readStoredTheme, THEME_STORAGE_KEY } from './theme'

describe('theme persistence', () => {
  it('follows the system by default and restores an explicit choice', () => {
    expect(readStoredTheme(null, false)).toBe('dark')
    expect(readStoredTheme(null, true)).toBe('light')
    expect(readStoredTheme({ getItem: () => 'light', setItem: () => undefined })).toBe('light')
    expect(readStoredTheme({ getItem: () => 'invalid', setItem: () => undefined })).toBe('dark')
    expect(hasStoredTheme({ getItem: () => 'dark', setItem: () => undefined })).toBe(true)
    expect(hasStoredTheme({ getItem: () => 'invalid', setItem: () => undefined })).toBe(false)
  })

  it('persists and applies the selected theme', () => {
    const setItem = vi.fn()
    const dataset = {} as DOMStringMap

    persistTheme('light', { getItem: () => null, setItem })
    applyTheme('light', { dataset })

    expect(setItem).toHaveBeenCalledWith(THEME_STORAGE_KEY, 'light')
    expect(dataset.theme).toBe('light')
  })
})
