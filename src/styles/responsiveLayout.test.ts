import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const css = fs.readFileSync(path.join(sourceRoot, 'src/index.css'), 'utf8')

describe('responsive shell layout', () => {
  it('does not size scrolling page containers with viewport width', () => {
    expect(css).toMatch(/\.main-search,\s*\.main-cross-servers\s*\{\s*width: 100%;\s*max-width: 100%;/)
    expect(css).toMatch(/\.topbar\s*\{\s*width: 100%;\s*max-width: 100%;\s*flex-wrap: wrap;/)
    expect(css).toMatch(/\.main-guild\s*\{\s*width: 100%;\s*max-width: 100%;\s*overflow-x: hidden;/)
  })

  it('keeps the compact member rows fluid and removes the admin-only rating controls', () => {
    expect(css).toContain('.guild-list-row')
    expect(css).toContain('.guild-list-meta')
    expect(css).toContain('.guild-member-switch')
    expect(css).not.toContain('.admin-guild-rating-controls')
    expect(css).not.toContain('.member-manual-selection')
  })
})
