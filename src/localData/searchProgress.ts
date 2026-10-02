import type { LocalSearchChunk, LocalSearchResponse } from './types.ts'

export function applyLocalSearchChunk(previous: LocalSearchResponse | null, chunk: LocalSearchChunk): LocalSearchResponse | null {
  if (chunk.type === 'meta') return { q: chunk.q, scope: chunk.scope, offset: chunk.offset, limit: chunk.limit,
    alliances: [], members: [], regions: [] }
  if (!previous) return null
  if (chunk.type === 'member-total') return { ...previous, memberTotal: chunk.total }
  if (chunk.type === 'members') return { ...previous, members: [...previous.members, ...chunk.rows] }
  if (chunk.type === 'alliances' || chunk.type === 'regions') return { ...previous, [chunk.type]: chunk.rows }
  return previous
}

function parseChunk(line: string): LocalSearchChunk {
  const chunk = JSON.parse(line) as LocalSearchChunk
  if (!chunk || typeof chunk !== 'object') throw new Error('搜索结果格式无效')
  if (chunk.type === 'meta' && typeof chunk.q === 'string'
    && ['all', 'members', 'alliances', 'regions'].includes(chunk.scope)
    && Number.isInteger(chunk.offset) && Number.isInteger(chunk.limit)) return chunk
  if (['alliances', 'members', 'regions'].includes(chunk.type) && 'rows' in chunk && Array.isArray(chunk.rows)) return chunk
  if (chunk.type === 'member-total' && Number.isInteger(chunk.total) && chunk.total >= 0) return chunk
  if (chunk.type === 'done' || (chunk.type === 'error' && typeof chunk.message === 'string')) return chunk
  throw new Error('搜索结果格式无效')
}

/** Handles arbitrary HTTP chunk boundaries, including split UTF-8 Chinese text. */
export async function readLocalSearchProgress(
  body: ReadableStream<Uint8Array>, onChunk: (chunk: LocalSearchChunk) => void, signal?: AbortSignal,
) {
  const reader = body.getReader(), decoder = new TextDecoder()
  let pending = '', done = false, meta = false
  const abortError = () => Object.assign(new Error('搜索已取消'), { name: 'AbortError' })
  const abort = () => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener('abort', abort, { once: true })
  const emitLine = (line: string) => {
    if (signal?.aborted) throw abortError()
    if (!line.trim()) return
    const chunk = parseChunk(line)
    if (chunk.type === 'error') throw new Error(chunk.message)
    if (chunk.type === 'meta') {
      if (meta) throw new Error('搜索结果重复开始')
      meta = true
    } else if (!meta) throw new Error('搜索结果缺少起始信息')
    if (done) throw new Error('搜索结果已经结束')
    if (chunk.type === 'done') done = true
    onChunk(chunk)
  }
  try {
    while (true) {
      if (signal?.aborted) throw abortError()
      const next = await reader.read()
      if (signal?.aborted) throw abortError()
      pending += next.done ? decoder.decode() : decoder.decode(next.value, { stream: true })
      if (pending.length > 512_000) throw new Error('搜索结果批次过大')
      let newline: number
      while ((newline = pending.indexOf('\n')) >= 0) {
        emitLine(pending.slice(0, newline))
        pending = pending.slice(newline + 1)
      }
      if (next.done) break
    }
    if (pending.trim()) emitLine(pending)
    if (!done) throw new Error('搜索连接中断，已到达的结果保留，请重试')
  } finally {
    signal?.removeEventListener('abort', abort)
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
