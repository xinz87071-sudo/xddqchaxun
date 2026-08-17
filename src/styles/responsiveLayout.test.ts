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

  it('stacks manual guild rating controls on narrow screens without quota layout', () => {
    expect(css).toContain('.admin-guild-rating-controls')
    expect(css).toMatch(/\.admin-guild-rating-controls\s*\{[\s\S]*?flex-wrap: wrap;/)
    expect(css).toMatch(/@media \(max-width: 760px\)[\s\S]*?\.admin-guild-rating-controls\s*\{[\s\S]*?flex-direction: column;/)
    expect(css).not.toContain('guild-rating-quota')
  })
})
