import { describe, expect, it } from 'vitest'
import { LOGIN_PHASES, sanitizeLoginDiagnostics, type LoginDiagnostics } from './loginDiagnostics'
import { sanitizeLoginGatewayJob } from './loginGateway'
import { sanitizeCrossAccount } from './normalizers'

const at = '2026-10-15T01:00:00Z'

function publicProjections(value: unknown) {
  const diagnostics = sanitizeLoginDiagnostics(value)
  const account = sanitizeCrossAccount({
    id: 'fixture', label: 'fixture', createdAt: at,
    token: 'PRIVATE_TOKEN', loginMaterialPath: 'PRIVATE_PATH',
    loginDiagnostics: value as LoginDiagnostics,
  })
  const gatewayJob = sanitizeLoginGatewayJob({
    schemaVersion: 2, type: 'login-gateway', id: 'fixture', accountId: 'fixture',
    status: 'failed', createdAt: at, password: 'PRIVATE_PASSWORD', loginDiagnostics: value,
  })
  return [
    { diagnostics, payload: diagnostics },
    { diagnostics: account.loginDiagnostics, payload: account },
    { diagnostics: gatewayJob?.loginDiagnostics, payload: gatewayJob },
  ]
}

describe('credential-free CAPTCHA signal source projections', () => {
  it.each(['page_text', 'frame_text', 'sdk_callback'])(
    'preserves allowlisted %s in stages and lastFailure across public projections', (signalSource) => {
      const stage = { status: 'risk_control', at, substage: 'auto_sdk_frequency', signalSource }
      const raw = { version: 1, stages: {
        captcha: { ...stage, message: 'PRIVATE_MESSAGE', rawText: 'PRIVATE_TEXT', ticket: 'PRIVATE_TICKET' },
      }, lastFailure: { phase: 'captcha', ...stage, credential: 'PRIVATE_CREDENTIAL' } }
      for (const { diagnostics, payload } of publicProjections(raw)) {
        expect(diagnostics?.stages.captcha).toEqual(stage)
        expect(diagnostics?.lastFailure).toEqual({ phase: 'captcha', ...stage })
        expect(JSON.stringify(payload)).not.toContain('PRIVATE_')
      }
    },
  )

  it.each([
    'PRIVATE_TEXT', 'page_text:PRIVATE_TOKEN', 'PAGE_TEXT', ' sdk_callback ',
    { token: 'PRIVATE_TOKEN' }, ['frame_text'], null, 123,
  ])('drops invalid signal source %j rather than projecting raw evidence', (signalSource) => {
    const raw = { version: 1, stages: {
      captcha: { status: 'risk_control', at, substage: 'auto_sdk_frequency', signalSource },
    }, lastFailure: { phase: 'captcha', signalSource } }
    for (const { diagnostics, payload } of publicProjections(raw)) {
      expect(diagnostics?.stages.captcha).not.toHaveProperty('signalSource')
      expect(diagnostics?.lastFailure).not.toHaveProperty('signalSource')
      expect(JSON.stringify(payload)).not.toContain('PRIVATE_')
    }
  })

  it('does not attach an allowed source to other phases', () => {
    for (const phase of LOGIN_PHASES.filter(value => value !== 'captcha')) {
      const raw = { version: 1, stages: {
        [phase]: { status: 'risk_control', at, substage: 'auto_sdk_frequency', signalSource: 'page_text' },
      }, lastFailure: { phase, signalSource: 'page_text' } }
      for (const { diagnostics } of publicProjections(raw)) {
        expect(diagnostics?.stages[phase]).not.toHaveProperty('signalSource')
        expect(diagnostics?.lastFailure).not.toHaveProperty('signalSource')
      }
    }
  })

  it.each(['auto_risk_control', 'auto_sdk_rejected', 'auto_timeout', 'verify_response', undefined])(
    'does not attach an allowed source to CAPTCHA substage %s', (substage) => {
      const raw = { version: 1, stages: {
        captcha: { status: 'risk_control', at, substage, signalSource: 'sdk_callback' },
      }, lastFailure: { phase: 'captcha', signalSource: 'sdk_callback' } }
      for (const { diagnostics } of publicProjections(raw)) {
        expect(diagnostics?.stages.captcha).not.toHaveProperty('signalSource')
        expect(diagnostics?.lastFailure).not.toHaveProperty('signalSource')
      }
    },
  )

  it('keeps historical records compatible without inferring a source from lastFailure', () => {
    const stage = { status: 'risk_control', at, substage: 'auto_sdk_frequency' }
    const raw = { version: 1, stages: { captcha: stage },
      lastFailure: { phase: 'captcha', signalSource: 'sdk_callback' } }
    for (const { diagnostics } of publicProjections(raw)) {
      expect(diagnostics?.stages.captcha).toEqual(stage)
      expect(diagnostics?.lastFailure).toEqual({ phase: 'captcha', ...stage })
    }
  })
})
