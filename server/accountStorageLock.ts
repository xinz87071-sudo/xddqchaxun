import { AsyncLocalStorage } from 'node:async_hooks'
import { spawn } from 'node:child_process'
import path from 'node:path'

/** A short storage transaction, never a lock around a login or collection. */
export function createAccountStorageLock(options: {
  pythonCommand: string; scriptsRoot: string; runtimeRoot: string; directory: string
}) {
  const context = new AsyncLocalStorage<{ env: NodeJS.ProcessEnv; active: boolean }>()
  const baseEnvironment = () => ({ ...process.env, XDDQ_RUNTIME_ROOT: options.runtimeRoot, PYTHONIOENCODING: 'utf-8' })
  async function run<T>(operation: () => Promise<T>): Promise<T> {
    if (context.getStore()?.active) return operation()
    const child = spawn(options.pythonCommand,
      [path.join(options.scriptsRoot, 'account_task_lock.py'), '--storage-lock', options.directory],
      { env: baseEnvironment(), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    // EOF releases the Python-held OS lease if Node exits unexpectedly.
    const closed = new Promise<number | null>(resolve => {
      child.once('close', resolve)
      child.once('error', () => resolve(-1))
    })
    child.stdin.on('error', () => undefined)
    let output = ''
    const ready = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(new Error('账号资料写入锁等待超时')) }, 20_000)
      const fail = () => { clearTimeout(timer); reject(new Error('账号资料写入锁不可用')) }
      child.once('error', fail)
      child.once('close', fail)
      child.stdout.on('data', chunk => {
        output += String(chunk)
        if (output.length > 16_384) { child.kill(); fail(); return }
        if (!output.includes('\n')) return
        try {
          const value = JSON.parse(output.split('\n')[0]) as { leases?: unknown }
          if (typeof value.leases !== 'string' || !Object.keys(JSON.parse(value.leases)).length) { fail(); return }
          clearTimeout(timer)
          resolve(value.leases)
        } catch { fail() }
      })
    })
    let owner: { env: NodeJS.ProcessEnv; active: boolean } | undefined
    try {
      const leases = await ready
      owner = { env: { ...baseEnvironment(), XDDQ_ACCOUNT_TASK_LEASES: leases }, active: true }
      return await context.run(owner, operation)
    } finally {
      if (owner) owner.active = false
      child.stdin.end()
      const timer = setTimeout(() => child.kill(), 5000)
      const code = await closed
      clearTimeout(timer)
      if (owner && code !== 0) throw new Error('账号资料写入锁异常退出')
    }
  }
  return { run, environment: (): NodeJS.ProcessEnv => context.getStore()?.active ? context.getStore()!.env : baseEnvironment() }
}
