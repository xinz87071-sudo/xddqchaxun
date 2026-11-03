import { spawn } from 'node:child_process'

export class PlannerProcessError extends Error {
  readonly code: string
  constructor(code: string) { super(code); this.code = code }
}

/** One bounded JSON request/result; process exit, not a signal, completes cleanup. */
export async function runPlannerJsonProcess(command: string, args: string[], input: unknown,
  options: { cwd: string; signal?: AbortSignal; timeoutMs: number; maxInputBytes: number; maxOutputBytes: number }): Promise<unknown> {
  if (options.signal?.aborted) throw new PlannerProcessError('planner_cancelled')
  let encoded: string
  try { encoded = JSON.stringify(input) + '\n' } catch { throw new PlannerProcessError('planner_invalid_input') }
  if (Buffer.byteLength(encoded) > options.maxInputBytes) throw new PlannerProcessError('planner_input_limit')
  const child = spawn(command, args, { cwd: options.cwd, windowsHide: true, shell: false,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' } })
  let failure: PlannerProcessError | undefined
  let forceKill: ReturnType<typeof setTimeout> | undefined
  let bytes = 0, lineBytes = 0, stderrBytes = 0
  const chunks: Buffer[] = []
  const stop = (code: string) => {
    failure ??= new PlannerProcessError(code)
    child.kill()
    forceKill ??= setTimeout(() => child.kill('SIGKILL'), 1000)
    forceKill.unref()
  }
  const aborted = () => stop('planner_cancelled')
  const closed = new Promise<number | null>(resolve => {
    child.once('error', () => { failure ??= new PlannerProcessError('planner_process_failed') })
    child.once('close', resolve)
  })
  child.stdin.on('error', () => stop('planner_process_failed'))
  child.stdout.on('error', () => stop('planner_process_failed'))
  child.stderr.on('error', () => stop('planner_process_failed'))
  child.stdout.on('data', (chunk: Buffer) => {
    if (failure) return
    bytes += chunk.length
    for (const byte of chunk) {
      if (byte === 10) lineBytes = 0
      else lineBytes++
      if (lineBytes > 512 * 1024) break
    }
    if (bytes > options.maxOutputBytes || lineBytes > 512 * 1024) stop('planner_output_limit')
    else chunks.push(chunk)
  })
  child.stderr.on('data', (chunk: Buffer) => {
    // Drain, never copy stderr into a returned Error or browser response.
    stderrBytes += chunk.length
    if (stderrBytes > 64 * 1024) stop('planner_output_limit')
  })
  const timer = setTimeout(() => stop('planner_timeout'), options.timeoutMs)
  timer.unref()
  options.signal?.addEventListener('abort', aborted, { once: true })
  if (options.signal?.aborted) aborted()
  if (!failure) child.stdin.end(encoded, 'utf8')
  try {
    const exitCode = await closed
    if (failure) throw failure
    if (exitCode !== 0) {
      // Python protocol details are not trusted on an unsuccessful exit.
      throw new PlannerProcessError('planner_process_failed')
    }
    const lines = Buffer.concat(chunks).toString('utf8').trim().split(/\r?\n/)
    if (lines.length !== 1 || !lines[0]) throw new PlannerProcessError('planner_invalid_result')
    try { return JSON.parse(lines[0]) } catch { throw new PlannerProcessError('planner_invalid_result') }
  } finally {
    clearTimeout(timer)
    if (forceKill) clearTimeout(forceKill)
    options.signal?.removeEventListener('abort', aborted)
  }
}
