import { afterEach, expect, it, vi } from 'vitest'
import { startJiuyouScopeRun } from './jiuyouScheduleClient'

afterEach(() => vi.unstubAllGlobals())
it('starts a scope plan without saving or enabling the schedule and opts into interactive captcha', async () => {
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ jobId: 'fixture-job' }), { status: 202 }))
  vi.stubGlobal('fetch', fetcher)
  expect(await startJiuyouScopeRun({ '1:upper': 'a' }, false)).toEqual({ jobId: 'fixture-job' })
  expect(fetcher).toHaveBeenCalledWith('/local-admin/jiuyou/schedule/runs', expect.objectContaining({
    method: 'POST', credentials: 'include', body: JSON.stringify({ primaryAccounts: { '1:upper': 'a' }, refreshLogin: false, mode: 'scopes' }),
    headers: expect.objectContaining({ 'X-Game-Login-Mode': 'manual' }),
  }))
})

it('marks a block run explicitly so the server plans one account for two warzones', async () => {
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ jobId: 'block-job' }), { status: 202 }))
  vi.stubGlobal('fetch', fetcher)
  const primaryAccounts = { '1:upper': 'a' }
  expect(await startJiuyouScopeRun(primaryAccounts, false, 'block')).toEqual({ jobId: 'block-job' })
  expect(fetcher).toHaveBeenCalledWith('/local-admin/jiuyou/schedule/runs', expect.objectContaining({
    body: JSON.stringify({ primaryAccounts, refreshLogin: false, mode: 'block' }),
  }))
})
