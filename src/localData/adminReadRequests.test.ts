import { describe, expect, it } from 'vitest'
import {
  activateAdminReadSection,
  AdminReadSingleFlight,
  captureAdminReadRequest,
  createAdminReadRequestState,
  failAdminReadRequest,
  succeedAdminReadRequest,
} from './adminReadRequests'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

describe('admin read request coordination', () => {
  it('shares the same in-flight request per section and releases the key after settlement', async () => {
    const requests = new AdminReadSingleFlight()
    const pending = deferred<{ total: number }>()
    let calls = 0
    const request = () => {
      calls += 1
      return pending.promise
    }

    const first = requests.run('admin-daily-updates', request)
    const second = requests.run('admin-daily-updates', request)
    expect(second).toBe(first)
    expect(calls).toBe(0) // the fetch is queued once, outside the event loop turn
    await Promise.resolve()
    expect(calls).toBe(1)

    pending.resolve({ total: 5 })
    await expect(first).resolves.toEqual({ total: 5 })
    const next = requests.run('admin-daily-updates', async () => ({ total: 6 }))
    await expect(next).resolves.toEqual({ total: 6 })
  })

  it('ignores an old section failure after the active section changes', () => {
    let state = createAdminReadRequestState('admin-overview')
    const oldRequest = captureAdminReadRequest(state, 'admin-overview')
    state = activateAdminReadSection(state, 'admin-daily-updates')

    const afterOldFailure = failAdminReadRequest(state, oldRequest, 'HTTP 504')
    expect(afterOldFailure).toBe(state)
    expect(afterOldFailure.loadError).toBeNull()
  })

  it('clears only the current section error after a successful read', () => {
    let state = createAdminReadRequestState('admin-overview')
    const request = captureAdminReadRequest(state, 'admin-overview')
    state = failAdminReadRequest(state, request, 'HTTP 504')
    expect(state.loadError).toEqual({ ...request, message: 'HTTP 504' })

    state = succeedAdminReadRequest(state, request)
    expect(state.loadError).toBeNull()
  })

  it('does not let an older generation clear a newer section error', () => {
    let state = createAdminReadRequestState('admin-overview')
    const oldRequest = captureAdminReadRequest(state, 'admin-overview')
    state = activateAdminReadSection(state, 'admin-daily-updates')
    state = activateAdminReadSection(state, 'admin-overview')
    const currentRequest = captureAdminReadRequest(state, 'admin-overview')
    state = failAdminReadRequest(state, currentRequest, 'latest request failed')

    const afterOldSuccess = succeedAdminReadRequest(state, oldRequest)
    expect(afterOldSuccess).toBe(state)
    expect(afterOldSuccess.loadError).toEqual({ ...currentRequest, message: 'latest request failed' })
  })
})
