import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = fs.readFileSync(new URL('./pages/rankings/rankings.wxss', import.meta.url), 'utf8')
const view = fs.readFileSync(new URL('./pages/rankings/rankings.wxml', import.meta.url), 'utf8')

describe('miniapp rankings viewport layout', () => {
  it('bounds native scroll-view and grid containers to the available width', () => {
    expect(css).toContain('grid-template-columns: minmax(0, 1fr)')
    expect(css).toMatch(/\.ranking-alliance-scroll\s*\{[^}]*width: 100%;[^}]*min-width: 0;/)
    expect(css).toMatch(/\.ranking-alliance-options\s*\{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
    expect(css).toMatch(/\.ranking-alliance-actions\s*\{[^}]*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/)
    expect(view).toContain('scroll-x="{{false}}"')
  })
  it('allows complete names and metrics on separate rows instead of clipping them', () => {
    expect(css).toMatch(/\.ranking-row\s*\{[^}]*grid-template-columns: 42rpx minmax\(0, 1fr\)/)
    expect(css).toMatch(/\.ranking-row__name\s*\{[^}]*white-space: normal/)
    expect(css).toMatch(/\.ranking-row \.muted\s*\{[^}]*white-space: normal/)
    expect(css).toContain('grid-column: 2 / -1')
    expect(css).toMatch(/\.ranking-metric-primary\s*\{[^}]*white-space: normal/)
  })
})
