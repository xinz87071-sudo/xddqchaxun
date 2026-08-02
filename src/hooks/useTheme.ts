import { useCallback, useEffect, useLayoutEffect, useState } from 'react'
import { applyTheme, hasStoredTheme, persistTheme, readStoredTheme, type Theme } from '../theme'

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => readStoredTheme())

  useLayoutEffect(() => {
    applyTheme(theme)
  }, [theme])

  useEffect(() => {
    if (hasStoredTheme() || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(prefers-color-scheme: light)')
    const onChange = (event: MediaQueryListEvent) => {
      if (!hasStoredTheme()) setTheme(event.matches ? 'light' : 'dark')
    }
    media.addEventListener('change', onChange)
    return () => media.removeEventListener('change', onChange)
  }, [])

  const toggleTheme = useCallback(() => {
    setTheme((current) => {
      const next = current === 'dark' ? 'light' : 'dark'
      persistTheme(next)
      return next
    })
  }, [])

  return { theme, toggleTheme }
}
