import { mkdtemp, rm } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { createAccountStorageLock } from './accountStorageLock.ts'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'account-store-lock-'))
  roots.push(root)
  const options = { pythonCommand: process.env.XDDQ_PYTHON || 'python',
    scriptsRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../runtime/scripts'),
    runtimeRoot: root, directory: path.join(root, 'secrets') }
  return { a: createAccountStorageLock(options), b: createAccountStorageLock(options), options }
}

it('serializes independent Node/Python transactions and supports nested workbook ownership', async () => {
  const { a, b } = await fixture()
  const order: string[] = []
  let release!: () => void
  let entered!: () => void
  const ready = new Promise<void>(resolve => { entered = resolve })
  const hold = new Promise<void>(resolve => { release = resolve })
  const first = a.run(async () => {
    order.push('a-start'); entered()
    await a.run(async () => { order.push('nested') })
    expect(JSON.parse(a.environment().XDDQ_ACCOUNT_TASK_LEASES || '{}')).not.toEqual({})
    await hold
    order.push('a-end')
  })
  void first.catch(() => undefined)
  await ready
  const second = b.run(async () => { order.push('b') })
  try {
    await delay(120)
    expect(order).toEqual(['a-start', 'nested'])
  } finally { release(); await Promise.all([first, second]) }
  expect(order).toEqual(['a-start', 'nested', 'a-end', 'b'])
})

it('releases storage ownership after callback errors', async () => {
  const { a, b } = await fixture()
  await expect(a.run(async () => { throw new Error('fixture failure') })).rejects.toThrow('fixture failure')
  await expect(b.run(async () => 42)).resolves.toBe(42)
})

it('passes storage ownership to the real Python workbook subprocess boundary', async () => {
  const { a, options } = await fixture()
  await a.run(async () => {
    const result = await promisify(execFile)(options.pythonCommand, ['-c',
      'import sys; from account_task_lock import storage_lock\nwith storage_lock(sys.argv[1], timeout=.5): print("owned")',
      options.directory], { cwd: options.scriptsRoot, env: a.environment(), windowsHide: true, timeout: 4000 })
    expect(result.stdout.trim()).toBe('owned')
  })
})
