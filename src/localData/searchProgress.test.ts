import { describe, expect, it } from 'vitest'
import { applyLocalSearchChunk, readLocalSearchProgress } from './searchProgress'
import type { LocalSearchChunk, LocalSearchResponse } from './types'

const encoder = new TextEncoder()
const meta: LocalSearchChunk = { type: 'meta', q: '蓬莱山', scope: 'all', limit: 50, offset: 0 }
const member = { type: 'members', rows: [{ playerId: 'public-fixture', name: '道友' }] } as LocalSearchChunk
const bytes = (chunk: LocalSearchChunk) => encoder.encode(JSON.stringify(chunk) + '\n')

describe('progressive search state and UTF-8 decoder', () => {
  it('updates the first batch before the total and final response arrive', async () => {
    let control!: ReadableStreamDefaultController<Uint8Array>
    const stream = new ReadableStream<Uint8Array>({ start(controller) { control = controller } })
    let state: LocalSearchResponse | null = null, first!: () => void, complete = false
    const arrived = new Promise<void>(resolve => { first = resolve })
    const read = readLocalSearchProgress(stream, chunk => {
      state = applyLocalSearchChunk(state, chunk)
      if (chunk.type === 'members') first()
    }).then(() => { complete = true })
    // Split every byte, including multi-byte Chinese characters.
    for (const byte of bytes(meta)) control.enqueue(Uint8Array.of(byte))
    for (const byte of bytes(member)) control.enqueue(Uint8Array.of(byte))
    await arrived
    expect(state!.members[0].name).toBe('道友')
    expect(state!.q).toBe('蓬莱山')
    expect(state!.memberTotal).toBeUndefined()
    expect(complete).toBe(false)
    control.enqueue(bytes(member))
    control.enqueue(bytes({ type: 'member-total', total: 123 }))
    control.enqueue(bytes({ type: 'done' }))
    control.close()
    await read
    expect(state!.members).toHaveLength(2)
    expect(state!.memberTotal).toBe(123)
  })

  it.each(['truncated', 'error'] as const)('preserves already received results on %s', async mode => {
    const received: LocalSearchChunk[] = []
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(bytes(meta)); controller.enqueue(bytes(member))
      if (mode === 'error') controller.enqueue(bytes({ type: 'error', message: '后续失败' }))
      controller.close()
    } })
    await expect(readLocalSearchProgress(stream, chunk => received.push(chunk))).rejects.toThrow(mode === 'error' ? '后续失败' : '搜索连接中断')
    expect(received).toEqual([meta, member])
  })

  it('cancels a pending reader and rejects without applying obsolete results', async () => {
    const controller = new AbortController()
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({ cancel() { cancelled = true } })
    const read = readLocalSearchProgress(stream, () => { throw new Error('obsolete callback') }, controller.signal)
    controller.abort()
    await expect(read).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancelled).toBe(true)
  })

  it('stops callbacks after cancellation within a multi-line network chunk', async () => {
    const controller = new AbortController()
    const received: LocalSearchChunk[] = []
    const stream = new ReadableStream<Uint8Array>({ start(output) {
      output.enqueue(encoder.encode([meta, member, { type: 'done' }].map(chunk => JSON.stringify(chunk)).join('\n') + '\n'))
      output.close()
    } })
    await expect(readLocalSearchProgress(stream, chunk => {
      received.push(chunk)
      controller.abort()
    }, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(received).toEqual([meta])
  })
})
