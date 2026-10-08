export type Theme = 'dark' | 'light'

export const THEME_STORAGE_KEY = 'wendingtai.theme'

type ThemeStorage = Pick<Storage, 'getItem' | 'setItem'>
type ThemeRoot = { dataset: DOMStringMap }

function browserStorage(): ThemeStorage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function readStoredTheme(storage: ThemeStorage | null = browserStorage()): Theme {
  try {
    const value = storage?.getItem(THEME_STORAGE_KEY)
    if (value === 'light' || value === 'dark') return value
  } catch {
    // Use the default when storage is unavailable or throws.
  }
  return 'light'
}

export function persistTheme(theme: Theme, storage: ThemeStorage | null = browserStorage()) {
  try {
    storage?.setItem(THEME_STORAGE_KEY, theme)
  } catch {
    // Storage may be unavailable in privacy-restricted browser contexts.
  }
}

export function applyTheme(
  theme: Theme,
  root: ThemeRoot | null = typeof document === 'undefined' ? null : document.documentElement,
) {
  if (root) root.dataset.theme = theme
}
