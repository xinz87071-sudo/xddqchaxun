import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./HeroBackdrop.tsx', import.meta.url)), 'utf8')

describe('HeroBackdrop responsive artwork', () => {
  it('loads dedicated desktop and mobile images without an overlay video', () => {
    expect(source).toContain('<picture className="hero-poster">')
    expect(source).toContain('media="(max-width: 768px)"')
    expect(source).toContain('HERO_POSTER_MOBILE')
    expect(source).toContain('HERO_POSTER_DESKTOP')
    expect(source).toContain('fetchPriority="high"')
    expect(source).not.toContain('<video')
  })
})
