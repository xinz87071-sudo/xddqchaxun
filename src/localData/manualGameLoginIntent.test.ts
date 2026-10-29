import { afterEach, describe, expect, it, vi } from 'vitest'
import { isManualGameLoginTask, MANUAL_GAME_LOGIN_HEADER } from '../../shared/manualGameLogin'
import {
  captureMumuLoginMaterialCrossAccount, fetchActiveFullPoolJobs, fetchCollectionJob,
  refreshLoginMaterialCrossAccount, saveCatalogCrossRegionCredential,
  settleJiuyouCapture, startCrossAccountJiuyouGroupCapture,
  startCrossAccountManualRatingCollection, startFullMemberUpdate, startFullUnionUpdate,
  startJiuyouAllGroupCapture, startJiuyouCapture, startJiuyouLocalExport,
  startJiuyouMumuLocalExport, startManualRatingBackfill, startMonthlyRatingUpdate,
  startRatingAccountCollection,
} from './client'
import { fetchGuixuSummary, startGuixuCollection } from './guixu'
import { fetchGuildOverview, startGuildOverviewQuery } from './guildOverview'

afterEach(() => vi.unstubAllGlobals())

function observeRequests() {
  const requests: Array<{ url: string; init: RequestInit }> = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    requests.push({ url, init })
    return new Response(JSON.stringify({ ok: true, jobId: 'fixture', job: {}, jobs: [] }),
      { headers: { 'Content-Type': 'application/json' } })
  }))
  return requests
}

describe('manual-start client intent is explicit and limited', () => {
  it('marks every interactive credential-login task starter without changing its body', async () => {
    const requests = observeRequests()
    await refreshLoginMaterialCrossAccount('fixture')
    await startRatingAccountCollection('fixture')
    await startCrossAccountManualRatingCollection('fixture', { minSid: 1, maxSid: 2 })
    await startCrossAccountJiuyouGroupCapture('fixture')
    await startMonthlyRatingUpdate()
    await startFullUnionUpdate()
    await startFullMemberUpdate()
    await startManualRatingBackfill({ minSid: 1, maxSid: 2 })
    await startJiuyouCapture({ accountId: 'fixture' })
    await startJiuyouAllGroupCapture()
    await startJiuyouLocalExport({ accountId: 'fixture' })
    await settleJiuyouCapture('capture', 'fixture')
    await startGuixuCollection({ source: 'pool', accountId: 'fixture' })
    await startGuildOverviewQuery(408, '3111907704', 'wanmeng')
    expect(requests).toHaveLength(14)
    for (const { url, init } of requests) {
      const mode = new Headers(init.headers).get(MANUAL_GAME_LOGIN_HEADER)
      expect(mode, url).toBe('manual')
      expect(isManualGameLoginTask(init.method, url, mode), url).toBe(true)
    }
    expect(JSON.parse(requests[8].init.body as string)).toEqual({ accountId: 'fixture' })
    expect(JSON.parse(requests[12].init.body as string)).toEqual({ source: 'pool', accountId: 'fixture' })
  })

  it('does not mark reads, configuration saves, or current-MuMu capture helpers', async () => {
    const requests = observeRequests()
    await fetchCollectionJob('fixture')
    await fetchActiveFullPoolJobs()
    await fetchGuixuSummary()
    await fetchGuildOverview(408, '3111907704')
    await saveCatalogCrossRegionCredential({ regionId: 408, account: 'fixture', password: 'fixture' })
    await captureMumuLoginMaterialCrossAccount('fixture')
    await startJiuyouMumuLocalExport()
    await startGuixuCollection({ source: 'mumu' })
    for (const { url, init } of requests) {
      expect(new Headers(init.headers).has(MANUAL_GAME_LOGIN_HEADER), url).toBe(false)
    }
  })
})
