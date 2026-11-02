import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clearLocalDataRequestCache, deleteJiuyouCapture, fetchLocalJiuyouPage } from './client'

const published = { eventMonth: '2026-11', weekIndex: 1, zone: 5, half: 'final', groups: [] }
beforeEach(() => clearLocalDataRequestCache())
afterEach(() => { clearLocalDataRequestCache(); vi.unstubAllGlobals() })

it('invalidates the public view after deletion and safely encodes the exact record ID', async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ capture: published }))
    .mockResolvedValueOnce(Response.json({ ok: true, captureId: 'record/identity' }))
    .mockResolvedValueOnce(Response.json({ capture: null }))
  vi.stubGlobal('fetch', request)
  expect((await fetchLocalJiuyouPage()).capture?.zone).toBe(5)
  await deleteJiuyouCapture('record/identity')
  expect(request.mock.calls[1]).toEqual(['/local-admin/jiuyou/captures/record%2Fidentity', {
    method: 'DELETE', credentials: 'include', headers: { Accept: 'application/json' },
  }])
  expect((await fetchLocalJiuyouPage()).capture).toBeNull()
  expect(request).toHaveBeenCalledTimes(3)
})

it('does not let a public request from before deletion repopulate the cache with the removed record', async () => {
  let finishOldRequest!: (response: Response) => void
  const request = vi.fn<typeof fetch>()
    .mockImplementationOnce(() => new Promise(resolve => { finishOldRequest = resolve }))
    .mockResolvedValueOnce(Response.json({ ok: true, captureId: 'record' }))
    .mockResolvedValueOnce(Response.json({ capture: null }))
  vi.stubGlobal('fetch', request)
  const previous = fetchLocalJiuyouPage()
  await deleteJiuyouCapture('record')
  finishOldRequest(Response.json({ capture: published }))
  await previous
  expect((await fetchLocalJiuyouPage()).capture).toBeNull()
  expect(request).toHaveBeenCalledTimes(3)
})

it('preserves the existing public cache and surfaces the server error when deletion fails', async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ capture: published }))
    .mockResolvedValueOnce(Response.json({ message: '需要管理员权限' }, { status: 403 }))
  vi.stubGlobal('fetch', request)
  await fetchLocalJiuyouPage()
  await expect(deleteJiuyouCapture('record')).rejects.toThrow('需要管理员权限')
  expect((await fetchLocalJiuyouPage()).capture?.zone).toBe(5)
  expect(request).toHaveBeenCalledTimes(2)
})
