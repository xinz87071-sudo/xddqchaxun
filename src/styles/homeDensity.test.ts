import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = fs.readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8')

describe('home density styles', () => {
  it('uses larger home-only type and roomier top-ten rows on desktop', () => {
    expect(css).toContain('.main-home .hero-title-gold')
    expect(css).toContain('.main-home .feature-card')
    expect(css).toContain('.main-home .top-row')
    expect(css).toContain('min-height: 74px')
  })
})
