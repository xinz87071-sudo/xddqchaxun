import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./HeroBackdrop.tsx', import.meta.url)), 'utf8')

describe('HeroBackdrop loading policy', () => {
  it('defers desktop video and avoids it on constrained clients', () => {
    expect(source).toContain('requestIdleCallback')
    expect(source).toContain("matchMedia('(max-width: 768px)')")
    expect(source).toContain('connection?.saveData')
    expect(source).toContain('preload="none"')
    expect(source).toContain('videoOk && videoReady && !reducedMotion')
  })
})
