import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchGuildSupremeLines } from './client'

afterEach(() => vi.unstubAllGlobals())

describe('fetchGuildSupremeLines', () => {
  it('requests the authenticated legacy own-guild resource without query parameters', async () => {
    const fetchMock = vi.fn(async () => Response.json({ sampleCount: 0 }))
    vi.stubGlobal('fetch', fetchMock)

    await fetchGuildSupremeLines()

    expect(fetchMock).toHaveBeenCalledWith('/local-data/guild/supreme-lines', expect.objectContaining({
      credentials: 'include',
      headers: expect.objectContaining({ Accept: 'application/json' }),
    }))
  })

  it('targets an explicitly selected cross guild using both identity parameters', async () => {
    const fetchMock = vi.fn(async () => Response.json({ sampleCount: 0 }))
    vi.stubGlobal('fetch', fetchMock)

    await fetchGuildSupremeLines({ regionId: 101, unionId: 'a/b?' })

    expect(fetchMock).toHaveBeenCalledWith('/local-data/guild/supreme-lines?regionId=101&unionId=a%2Fb%3F', expect.any(Object))
  })

  it('fails closed when only half of a cross-guild identity is supplied', async () => {
    const fetchMock = vi.fn(async () => Response.json({ sampleCount: 0 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(fetchGuildSupremeLines({ regionId: 101 })).rejects.toThrow(/regionId.*unionId/i)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
