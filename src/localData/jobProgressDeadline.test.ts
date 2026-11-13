import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchCollectionJob, fetchJiuyouCaptureJob, refreshLoginMaterialCrossAccount } from './client'

const endpoints = [
  { name: 'collection', get: fetchCollectionJob, url: '/local-admin/collect/jobs/job%2F1' },
  { name: 'jiuyou', get: fetchJiuyouCaptureJob, url: '/local-admin/jiuyou/jobs/job%2F1' },
]

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function observe(promise: Promise<unknown>) {
  const result: { status: 'pending' | 'resolved' | 'rejected'; value?: unknown; error?: unknown } = { status: 'pending' }
  void promise.then(value => { result.status = 'resolved'; result.value = value },
    error => { result.status = 'rejected'; result.error = error })
  return result
}

describe.each(endpoints)('$name job progress deadline', ({ get, url }) => {
  it('aborts one pending GET at ten seconds without retrying or mutating the job', async () => {
    let signal: AbortSignal | null | undefined
    const requests: Array<{ url: unknown; method: string }> = []
    vi.stubGlobal('fetch', vi.fn((requestUrl: string, init?: RequestInit) => {
      requests.push({ url: requestUrl, method: init?.method || 'GET' })
      signal = init?.signal
      // A transport that never settles must not keep the polling caller stuck.
      return new Promise<Response>(() => undefined)
    }))
    const outcome = observe(get('job/1'))
    await vi.advanceTimersByTimeAsync(9_999)
    expect(outcome.status).toBe('pending')
    expect(signal?.aborted).not.toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(outcome.status).toBe('rejected')
    expect(outcome.error).toMatchObject({ message: '进度查询超时，请稍后重试' })
    expect(signal?.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(requests).toEqual([{ url, method: 'GET' }])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps the deadline active while a successful response body is still pending', async () => {
    let signal: AbortSignal | null | undefined
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      signal = init?.signal
      return new Response(new ReadableStream<Uint8Array>({ start(body) {
        // Real fetch rejects body consumption on abort; the public deadline must
        // win over fetchJson's JSON-error fallback and any transport detail.
        signal?.addEventListener('abort', () => body.error(new Error('private-body-transport-detail')), { once: true })
      } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetcher)
    const outcome = observe(get('job/1'))
    await vi.advanceTimersByTimeAsync(10_000)
    expect(outcome.status).toBe('rejected')
    expect(outcome.error).toMatchObject({ message: '进度查询超时，请稍后重试' })
    expect(signal?.aborted).toBe(true)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('returns completed JSON unchanged and clears the deadline without aborting', async () => {
    let signal: AbortSignal | null | undefined
    const job = { id: 'job/1', status: 'running', message: '处理中' }
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      signal = init?.signal
      return new Response(JSON.stringify(job), { status: 200 })
    }))
    expect(await get('job/1')).toEqual(job)
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(signal?.aborted).toBe(false)
  })

  it('preserves an immediate transport error and clears its deadline', async () => {
    let signal: AbortSignal | null | undefined
    const transportError = new Error('offline-fixture')
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      signal = init?.signal
      throw transportError
    }))
    await expect(get('job/1')).rejects.toBe(transportError)
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(signal?.aborted).toBe(false)
  })

  it('preserves HTTP errors and clears the deadline after reading the error body', async () => {
    let signal: AbortSignal | null | undefined
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      signal = init?.signal
      return new Response(JSON.stringify({ message: '任务暂不可用' }), { status: 503 })
    }))
    await expect(get('job/1')).rejects.toMatchObject({ status: 503, message: '任务暂不可用' })
    expect(signal).toBeInstanceOf(AbortSignal)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(signal?.aborted).toBe(false)
  })
})

it('keeps the two job GET deadlines independent with one request per call', async () => {
  const requests: Array<{ url: string; signal?: AbortSignal | null }> = []
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    requests.push({ url, signal: init?.signal })
    return new Promise<Response>(() => undefined)
  }))
  const first = observe(fetchCollectionJob('first'))
  await vi.advanceTimersByTimeAsync(4_000)
  const second = observe(fetchJiuyouCaptureJob('second'))
  await vi.advanceTimersByTimeAsync(6_000)
  expect(first.status).toBe('rejected')
  expect(second.status).toBe('pending')
  expect(requests[0].signal?.aborted).toBe(true)
  expect(requests[1].signal?.aborted).toBe(false)
  await vi.advanceTimersByTimeAsync(4_000)
  expect(second.status).toBe('rejected')
  expect(requests[1].signal?.aborted).toBe(true)
  expect(requests.map(request => request.url)).toEqual([
    '/local-admin/collect/jobs/first', '/local-admin/jiuyou/jobs/second',
  ])
  expect(vi.getTimerCount()).toBe(0)
})

it('does not apply a progress deadline to the login-refresh POST', async () => {
  const requests: RequestInit[] = []
  vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
    requests.push(init)
    return new Promise<Response>(() => undefined)
  }))
  const outcome = observe(refreshLoginMaterialCrossAccount('account-1'))
  await vi.advanceTimersByTimeAsync(20_000)
  expect(outcome.status).toBe('pending')
  expect(requests).toHaveLength(1)
  expect(requests[0].method).toBe('POST')
  expect(requests[0].signal).toBeUndefined()
  expect(vi.getTimerCount()).toBe(0)
})
