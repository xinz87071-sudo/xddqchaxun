import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(new URL('./application.ts', import.meta.url), 'utf8')
describe('login gateway route and UI wiring', () => {
  it('spawns the gateway and projects recognized login jobs without raw fallback', () => {
    const block = source.split('function startRefreshLoginMaterialJob(')[1].split('function startRatingCollectionJob(')[0]
    expect(block).toContain("'login_gateway.py'")
    expect(block).not.toContain("'refresh_login_material_from_credentials.py'")
    expect(block).toContain("'--server-id'")
    expect(block).toContain("'--login-provider'")
    expect(source).toContain("cleanText(account.loginMethod) || undefined")
    expect(source).toContain("accountLoginMethodMatch = pathname.match(")
    expect(source).toContain("raw?.type === 'login-gateway'")
    expect(source).toContain('sanitizeLoginGatewayJob(raw)')
  })
  it('validates the previous account-bound candidate before starting a new attempt', () => {
    const block = source.split("const refreshLoginMaterialMatch =")[1].split('const accountSettingsMatch =')[0]
    expect(block.indexOf('validateLoginServerSelection(')).toBeLessThan(block.indexOf('startRefreshLoginMaterialJob('))
    // Per-account UI selection and concurrent completion are exercised through
    // the rendered cards in AdminGuildAccountPanel.cards.test.tsx.
  })
})
