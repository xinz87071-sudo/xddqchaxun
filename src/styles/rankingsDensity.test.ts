import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = fs.readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8')

describe('rankings density styles', () => {
  it('uses roomier, larger ranking rows without changing other lists', () => {
    expect(css).toContain('.main-rankings .list-row')
    expect(css).toContain('min-height: 78px')
    expect(css).toContain('.main-rankings .ranking-power')
  })
})
