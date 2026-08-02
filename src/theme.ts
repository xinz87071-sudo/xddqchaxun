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

function browserPrefersLight() {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-color-scheme: light)').matches
}

export function hasStoredTheme(storage: ThemeStorage | null = browserStorage()) {
  try {
    const value = storage?.getItem(THEME_STORAGE_KEY)
    return value === 'light' || value === 'dark'
  } catch {
    return false
  }
}

export function readStoredTheme(
  storage: ThemeStorage | null = browserStorage(),
  prefersLight = browserPrefersLight(),
): Theme {
  try {
    const value = storage?.getItem(THEME_STORAGE_KEY)
    if (value === 'light' || value === 'dark') return value
  } catch {
    // Fall through to the operating-system preference.
  }
  return prefersLight ? 'light' : 'dark'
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
