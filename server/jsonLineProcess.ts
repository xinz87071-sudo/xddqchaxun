import { spawn } from 'node:child_process'

/** Bounded, cancellable JSON-lines I/O; stderr never enters a browser response. */
export async function runJsonLineProcess(
  command: string,
  args: string[],
  options: { cwd: string; signal?: AbortSignal; onValue: (value: unknown) => Promise<void>; timeoutMs?: number },
) {
  if (options.signal?.aborted) throw new Error('search_cancelled')
  const child = spawn(command, args, {
    cwd: options.cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  })
  let failure: Error | null = null
  let forceKill: ReturnType<typeof setTimeout> | undefined
  const stop = (reason: string) => {
    failure ??= new Error(reason)
    child.kill()
    forceKill ??= setTimeout(() => child.kill('SIGKILL'), 1000)
    forceKill.unref()
  }
  const aborted = () => stop('search_cancelled')
  options.signal?.addEventListener('abort', aborted, { once: true })
  if (options.signal?.aborted) aborted()
  const timeout = setTimeout(() => stop('search_timeout'), options.timeoutMs ?? 20_000)
  timeout.unref()
  const closed = new Promise<number | null>((resolve) => {
    child.once('error', () => { failure ??= new Error('search_process_failed') })
    child.once('close', resolve)
  })
  let pending = '', bytes = 0
  child.stdout!.setEncoding('utf8')
  try {
    for await (const chunk of child.stdout!) {
      if (options.signal?.aborted) throw new Error('search_cancelled')
      bytes += Buffer.byteLength(chunk)
      pending += chunk
      if (bytes > 2_000_000 || pending.length > 512_000) throw new Error('search_output_limit')
      let newline: number
      while ((newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline).trim()
        pending = pending.slice(newline + 1)
        if (line) await options.onValue(JSON.parse(line))
      }
    }
    if (pending.trim()) await options.onValue(JSON.parse(pending))
    const code = await closed
    if (failure) throw failure
    if (code !== 0) throw new Error('search_process_failed')
  } catch (error) {
    stop('search_process_failed')
    await closed
    const reason = failure as Error | null
    throw reason?.message === 'search_timeout' ? reason : error
  } finally {
    clearTimeout(timeout)
    if (forceKill) clearTimeout(forceKill)
    options.signal?.removeEventListener('abort', aborted)
  }
}
