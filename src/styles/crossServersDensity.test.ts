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
})
