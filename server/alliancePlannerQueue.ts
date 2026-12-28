import { PlannerProcessError } from './plannerJsonProcess.ts'

export interface PlannerTicket<T> {
  promise: Promise<T>
  cancel(): void
  position(): number | undefined
}

/** One queue per resource. A signalled child still holds its slot until it exits. */
export function createPlannerQueue(concurrency: number, timeoutIncludesWait: boolean) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new RangeError('invalid planner concurrency')
  type Task = { start(): void; cancel(): void; promise: Promise<unknown> }
  const active = new Set<Task>()
  const waiting: Task[] = []
  let closed = false

  function submit<T>(work: (signal: AbortSignal) => Promise<T>): PlannerTicket<T> {
    if (closed) throw new PlannerProcessError('planner_closed')
    if (waiting.length >= 64) throw new PlannerProcessError('planner_busy')
    const controller = new AbortController()
    const { signal } = controller
    let resolve!: (value: T) => void, reject!: (error: unknown) => void
    const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail })
    const deadline = () => setTimeout(() => stop('planner_timeout'), 30_000).unref()
    let timer = timeoutIncludesWait ? deadline() : undefined
    function stop(code: string) {
      if (signal.aborted) return
      controller.abort(new PlannerProcessError(code))
      const index = waiting.indexOf(task)
      if (index !== -1) {
        waiting.splice(index, 1)
        clearTimeout(timer)
        reject(signal.reason)
      }
    }
    async function execute() {
      try {
        signal.throwIfAborted()
        const result = await work(signal)
        signal.throwIfAborted()
        resolve(result)
      } catch (error) {
        reject(signal.aborted ? signal.reason : error)
      } finally {
        clearTimeout(timer)
        active.delete(task)
        if (!closed) waiting.shift()?.start()
      }
    }
    const task: Task = {
      promise, cancel: () => stop('planner_cancelled'),
      start() {
        active.add(task)
        timer ??= deadline()
        // Let the caller register the ticket (including synchronous failures).
        queueMicrotask(execute)
      },
    }
    if (active.size < concurrency) task.start()
    else waiting.push(task)
    return { promise, cancel: task.cancel, position: () => waiting.indexOf(task) + 1 || undefined }
  }

  return {
    submit,
    async close() {
      closed = true
      const outstanding = [...waiting, ...active]
      for (const task of outstanding) task.cancel()
      await Promise.allSettled(outstanding.map(task => task.promise))
    },
  }
}
