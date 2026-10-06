import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = fs.readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8')

describe('cross-server distribution density styles', () => {
  it('uses a wider canvas with roomier and larger region rows on desktop', () => {
    expect(css).toContain('.distribution-page')
    expect(css).toContain('width: min(1440px, 100%)')
    expect(css).toContain('.main-cross-servers .distribution-alliance-row')
    expect(css).toContain('min-height: 3.5rem')
    expect(css).toContain('.main-cross-servers .distribution-alliance-row strong')
  })

  it('keeps merge-stage shortcuts compact and responsive without horizontal overflow', () => {
    const shortcutsStart = css.indexOf('.distribution-merge-shortcuts {')
    const shortcutsEnd = css.indexOf('.distribution-slider-wrap {', shortcutsStart)
    const shortcutsStyle = css.slice(shortcutsStart, shortcutsEnd)
    expect(shortcutsStyle).toContain('.distribution-merge-shortcuts')
    expect(shortcutsStyle).toContain('.distribution-merge-shortcuts-grid')
    expect(shortcutsStyle).toContain('width: calc(100% - 3.7rem)')
    expect(shortcutsStyle).toContain('max-width: calc(100% - 3.7rem)')
    expect(shortcutsStyle).toContain('margin-left: 3.7rem')
    expect(shortcutsStyle).toContain('overflow-x: auto')
    expect(shortcutsStyle).toContain('display: flex')
    expect(shortcutsStyle).toContain('flex-wrap: nowrap')
    expect(shortcutsStyle).toContain('width: max-content')
    expect(shortcutsStyle).toContain('min-width: 100%')
    expect(shortcutsStyle).toContain('height: 1.9rem')
    expect(shortcutsStyle).not.toContain('grid-template-columns: repeat(4, minmax(0, 1fr))')
    expect(shortcutsStyle).not.toContain('grid-template-columns: repeat(2, minmax(0, 1fr))')
    expect(shortcutsStyle).not.toContain('.distribution-merge-shortcut-arrow')
    const namesRule = shortcutsStyle.match(/\.distribution-merge-shortcut-names\s*\{[^}]*\}/)?.[0] ?? ''
    expect(namesRule).toContain('white-space: nowrap')
    expect(shortcutsStyle).toContain('.distribution-merge-shortcut:focus-visible')
    expect(shortcutsStyle).toContain('.distribution-merge-shortcut:disabled')
    expect(shortcutsStyle).toContain('min-width: 0')
    expect(css).toContain('.distribution-page #cross-region-list')
    expect(css).toContain('scroll-margin-top: 6rem')
    const phoneShortcuts = css.slice(css.indexOf('@media (max-width: 640px)'))
    expect(phoneShortcuts).toContain('.distribution-merge-shortcuts')
    expect(phoneShortcuts).toContain('width: 100%')
    expect(phoneShortcuts).toContain('max-width: 100%')
    expect(phoneShortcuts).toContain('margin-left: 0')
  })
})
