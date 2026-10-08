export type Theme = 'dark' | 'light'

type ThemeRoot = { dataset: DOMStringMap }

export function getInitialTheme(): Theme {
  return 'light'
}

export function applyTheme(
  theme: Theme,
  root: ThemeRoot | null = typeof document === 'undefined' ? null : document.documentElement,
) {
  if (root) root.dataset.theme = theme
}
