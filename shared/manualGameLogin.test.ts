import { describe, expect, it } from 'vitest'
import { isManualGameLoginTask } from './manualGameLogin'

describe('explicit interactive login task policy', () => {
  it.each([
    '/local-admin/cross-accounts/fixture/refresh-login-material',
    '/local-admin/cross-accounts/fixture/rating-collection',
    '/local-admin/cross-accounts/fixture/manual-rating-collection',
    '/local-admin/cross-accounts/fixture/jiuyou-group-captures',
    '/local-admin/rating-accounts/monthly-update',
    '/local-admin/full-union-pool/update', '/local-admin/full-member-pool/update',
    '/local-admin/manual-rating/jobs', '/local-admin/jiuyou/captures',
    '/local-admin/jiuyou/all-group-captures', '/local-admin/jiuyou/local-exports',
    '/local-admin/jiuyou/captures/fixture/settlement', '/local-admin/guixu/collections',
    '/local-data/cross/408/union/3111907704/overview/queries',
  ])('opts in only a marked POST to %s', path => {
    expect(isManualGameLoginTask('POST', path, 'manual')).toBe(true)
    expect(isManualGameLoginTask('POST', path, undefined)).toBe(false)
    expect(isManualGameLoginTask('POST', path, 'auto')).toBe(false)
    expect(isManualGameLoginTask('POST', path, ['manual', 'manual'])).toBe(false)
    expect(isManualGameLoginTask('GET', path, 'manual')).toBe(false)
  })

  it.each([
    '/api/registration/discovery', '/api/admin/managed-alliances',
    '/local-admin/jiuyou/schedule', '/local-admin/cross-accounts/fixture/settings',
    '/local-admin/collect/jobs/fixture', '/local-admin/full-union-pool/jobs/fixture/stop',
    '/api/game-login/captchas', '/local-admin/jiuyou/mumu-exports',
    '/local-admin/cross-accounts/fixture/mumu-login-material',
    '/local-data/cross/408/union/3111907704/overview/account',
    '/local-admin/full-union-pool/update/extra',
  ])('does not enable an automatic/configuration/poll/capture request %s', path => {
    expect(isManualGameLoginTask('POST', path, 'manual')).toBe(false)
  })
})
