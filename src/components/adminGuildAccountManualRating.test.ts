import { describe, expect, it, vi } from 'vitest'
import {
  parseManualRatingScopeDraft,
  saveCurrentManualRatingRangeAndStart,
} from './adminGuildAccountManualRating'

describe('manual rating collection range flow', () => {
  it('saves the current draft before collection and sends that captured range', async () => {
    const events: string[] = []
    const range = { minSid: 1000, maxSid: 1050 }
    const saveRange = vi.fn(async (savedRange: typeof range) => {
      events.push(`save:${savedRange.minSid}-${savedRange.maxSid}`)
      return { rows: ['updated-account'] }
    })
    const startCollection = vi.fn(async (requestedRange: typeof range) => {
      events.push(`start:${requestedRange.minSid}-${requestedRange.maxSid}`)
      return {
        jobId: 'manual-rating-job',
        status: 'running' as const,
        requestedMinSid: requestedRange.minSid,
        requestedMaxSid: requestedRange.maxSid,
      }
    })

    const result = await saveCurrentManualRatingRangeAndStart({
      accountId: 'account/a',
      savedRange: { minSid: 1025, maxSid: 1026 },
      draft: { minSid: '1000', maxSid: '1050' },
      catalogMaxSid: 1200,
      inFlight: new Set<string>(),
      saveRange,
      onRangeSaved: (saved) => events.push(`rows:${saved.rows.join(',')}`),
      startCollection,
    })

    expect(result).toMatchObject({ status: 'started', range })
    expect(saveRange).toHaveBeenCalledWith(range)
    expect(startCollection).toHaveBeenCalledWith(range)
    expect(startCollection.mock.calls[0]?.[0]).toBe(saveRange.mock.calls[0]?.[0])
    expect(events).toEqual([
      'save:1000-1050',
      'rows:updated-account',
      'start:1000-1050',
    ])
  })

  it('does not start collection if saving the changed draft fails', async () => {
    const saveRange = vi.fn(async () => { throw new Error('save failed') })
    const startCollection = vi.fn()

    await expect(saveCurrentManualRatingRangeAndStart({
      accountId: 'account/a',
      savedRange: { minSid: 1025, maxSid: 1026 },
      draft: { minSid: '1000', maxSid: '1050' },
      catalogMaxSid: 1200,
      inFlight: new Set<string>(),
      saveRange,
      startCollection,
    })).rejects.toThrow('save failed')

    expect(saveRange).toHaveBeenCalledTimes(1)
    expect(startCollection).not.toHaveBeenCalled()
  })

  it('skips saving an unchanged scope but still starts with the explicit current range', async () => {
    const range = { minSid: 1000, maxSid: 1050 }
    const saveRange = vi.fn()
    const startCollection = vi.fn(async (requestedRange: typeof range) => ({
      requestedMinSid: requestedRange.minSid,
      requestedMaxSid: requestedRange.maxSid,
    }))

    const result = await saveCurrentManualRatingRangeAndStart({
      accountId: 'account/a',
      savedRange: range,
      draft: { minSid: '1000', maxSid: '1050' },
      catalogMaxSid: 1200,
      inFlight: new Set<string>(),
      saveRange,
      startCollection,
    })

    expect(result).toMatchObject({ status: 'started', range })
    expect(saveRange).not.toHaveBeenCalled()
    expect(startCollection).toHaveBeenCalledWith(range)
  })

  it('rejects malformed, reversed, and out-of-catalog drafts before making requests', async () => {
    expect(parseManualRatingScopeDraft({ minSid: '', maxSid: '1050' }, 1200)).toBeNull()
    expect(parseManualRatingScopeDraft({ minSid: '1051', maxSid: '1050' }, 1200)).toBeNull()
    expect(parseManualRatingScopeDraft({ minSid: '1000', maxSid: '1201' }, 1200)).toBeNull()
    expect(parseManualRatingScopeDraft({ minSid: '1.5', maxSid: '2' }, 1200)).toBeNull()

    const saveRange = vi.fn()
    const startCollection = vi.fn()
    await expect(saveCurrentManualRatingRangeAndStart({
      accountId: 'account/a',
      draft: { minSid: '1000', maxSid: '1201' },
      catalogMaxSid: 1200,
      inFlight: new Set<string>(),
      saveRange,
      startCollection,
    })).resolves.toEqual({ status: 'invalid' })

    expect(saveRange).not.toHaveBeenCalled()
    expect(startCollection).not.toHaveBeenCalled()
  })

  it('rejects duplicate starts synchronously while the first save is pending', async () => {
    const inFlight = new Set<string>()
    let finishSave: ((value: undefined) => void) | undefined
    const saveRange = vi.fn(() => new Promise<undefined>((resolve) => { finishSave = resolve }))
    const startCollection = vi.fn(async () => ({ jobId: 'manual-rating-job' }))
    const options = {
      accountId: 'account/a',
      draft: { minSid: '1000', maxSid: '1050' },
      catalogMaxSid: 1200,
      inFlight,
      saveRange,
      startCollection,
    }

    const first = saveCurrentManualRatingRangeAndStart(options)
    const duplicate = await saveCurrentManualRatingRangeAndStart(options)
    expect(duplicate).toEqual({ status: 'already-running' })
    expect(saveRange).toHaveBeenCalledTimes(1)
    expect(startCollection).not.toHaveBeenCalled()

    finishSave?.(undefined)
    await expect(first).resolves.toMatchObject({ status: 'started' })
    expect(startCollection).toHaveBeenCalledTimes(1)
    expect(inFlight.has('account/a')).toBe(false)
  })
})
