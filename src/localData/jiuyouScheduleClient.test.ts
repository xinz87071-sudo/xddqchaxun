import { afterEach, expect, it, vi } from 'vitest'
import { startJiuyouScopeRun } from './jiuyouScheduleClient'

afterEach(() => vi.unstubAllGlobals())
it('starts a scope plan without saving or enabling the schedule and opts into interactive captcha', async () => {
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ jobId: 'fixture-job' }), { status: 202 }))
  vi.stubGlobal('fetch', fetcher)
  expect(await startJiuyouScopeRun({ '1:upper': 'a' }, false)).toEqual({ jobId: 'fixture-job' })
  expect(fetcher).toHaveBeenCalledWith('/local-admin/jiuyou/schedule/runs', expect.objectContaining({
    method: 'POST', credentials: 'include', body: JSON.stringify({ primaryAccounts: { '1:upper': 'a' }, refreshLogin: false }),
    headers: expect.objectContaining({ 'X-Game-Login-Mode': 'manual' }),
  }))
})
