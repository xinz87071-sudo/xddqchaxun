import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./Layout.tsx', import.meta.url)), 'utf8')

describe('Layout account navigation', () => {
  it('uses an explicit personal center label for the authenticated account link', () => {
    expect(source).toContain('to="/me"')
    expect(source).toContain('个人中心')
    expect(source).toContain('aria-label="个人中心"')
  })
})
