import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./App.tsx', import.meta.url)), 'utf8')

describe('App routes', () => {
  it('keeps the homepage public while protecting member data routes', () => {
    expect(source).toContain('<Route path="/"><HomePage /></Route>')
    expect(source).toContain('<Route path="/guild/:id"><RequireAuth><GuildPage /></RequireAuth></Route>')
  })
})
