import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchLocalSearch, fetchOwnedCrossGuild } from './client'

afterEach(() => vi.unstubAllGlobals())
describe('comparison reuses authenticated read-only data clients', () => {
  it('passes an abort signal without removing session credentials or changing the search contract', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ members: [], alliances: [], regions: [] }) })
    vi.stubGlobal('fetch', fetch)
    const controller = new AbortController()
    await fetchLocalSearch('道友', 'members', 20, undefined, 0, { signal: controller.signal })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toContain('/local-data/search?')
    expect(new URL(url, 'https://example.test').searchParams.get('q')).toBe('道友')
    expect(init).toMatchObject({ credentials: 'include', signal: controller.signal })
    expect(init.method).toBeUndefined()
  })
  it('encodes guild identity and aborts a read without adding collection/write requests', async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ members: [] }) })
    vi.stubGlobal('fetch', fetch)
    const signal = new AbortController().signal
    await fetchOwnedCrossGuild(19, 'union/a', { signal })
    expect(fetch).toHaveBeenCalledWith('/local-data/cross/19/union/union%2Fa', expect.objectContaining({ credentials: 'include', signal }))
    expect(fetch.mock.calls[0][1].body).toBeUndefined()
  })
})
