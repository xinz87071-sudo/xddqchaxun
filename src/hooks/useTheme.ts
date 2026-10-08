import { useCallback, useLayoutEffect, useState } from 'react'
import { applyTheme, persistTheme, readStoredTheme, type Theme } from '../theme'

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => readStoredTheme())

  useLayoutEffect(() => {
    applyTheme(theme)
  }, [theme])

  const toggleTheme = useCallback(() => {
    setTheme((current) => {
      const next = current === 'dark' ? 'light' : 'dark'
      persistTheme(next)
      return next
    })
  }, [])

  return { theme, toggleTheme }
}
