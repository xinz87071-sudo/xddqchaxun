import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'
import { sanitizeLoginGatewayJob } from '../src/localData/loginGateway.ts'

// Execute only the actual start function: importing application.ts would open
// real site databases and initialize unrelated runtime services.
const application = await fs.readFile(new URL('./application.ts', import.meta.url), 'utf8')
const parsed = ts.createSourceFile('application.ts', application, ts.ScriptTarget.ESNext, true)
const declaration = parsed.statements.find(statement => ts.isFunctionDeclaration(statement)
  && statement.name?.text === 'startRefreshLoginMaterialJob')
if (!declaration) throw new Error('Missing refresh-login job entry point')
const executable = ts.transpileModule(declaration.getText(parsed), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText

class FixtureChild extends EventEmitter {
  pid: number | undefined = 12345
  exitCode: number | null = null
  signalCode: string | null = null
  private pending: unknown[] = []

  override once(event: string, listener: (...args: any[]) => unknown) {
    return super.once(event, (...args) => { this.pending.push(listener(...args)) })
  }

  async fire(event: 'exit' | 'close' | 'error', value: unknown = 0) {
    if (event !== 'error') this.exitCode = typeof value === 'number' ? value : null
    this.emit(event, value, null)
    await Promise.all(this.pending.splice(0))
  }
}

const directories: string[] = []
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    if (path.dirname(directory) !== path.resolve(os.tmpdir()) || !path.basename(directory).startsWith('refresh-terminal-test-')) {
      throw new Error('Refusing non-fixture cleanup')
    }
    await fs.rm(directory, { recursive: true, force: true })
  }
})

async function fixture(options: { spawnThrows?: boolean } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'refresh-terminal-test-'))
  directories.push(directory)
  const jobPath = path.join(directory, 'job-1.json')
  const child = new FixtureChild()
  const launches: { args: string[]; env: NodeJS.ProcessEnv }[] = []
  const active = new Map<string, string>()
  const filesystem = { ...fs }
  const write = async (file: string, value: unknown) => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, JSON.stringify(value), 'utf8')
  }
  const read = async () => {
    try { return JSON.parse(await fs.readFile(jobPath, 'utf8')) as Record<string, unknown> }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
  }
  const dependencies = {
    activeCollectionAccounts: active, randomUUID: () => 'job-1', path, fs: filesystem,
    LOCAL_COLLECTION_JOBS_ROOT: directory, LOCAL_SCRIPTS_ROOT: directory,
    LOCAL_PRIVATE_WORKBOOK_FILE: path.join(directory, 'never-opened.secrets.csv'), PYTHON_COMMAND: 'never-spawned-python',
    process: { env: {} },
    spawn: (_command: string, args: string[], spawnOptions: { env: NodeJS.ProcessEnv }) => {
      launches.push({ args, env: spawnOptions.env })
      if (options.spawnThrows) throw new Error('password=spawn-secret')
      return child
    },
    writeJson: write, writeJsonAtomic: write,
    readCollectionJob: async () => { const value = await read(); return value?.type === 'login-gateway' ? sanitizeLoginGatewayJob(value) : value },
    sanitizeLoginGatewayJob,
  }
  const start = new Function(...Object.keys(dependencies), `${executable}\nreturn startRefreshLoginMaterialJob;`)(
    ...Object.values(dependencies),
  ) as (accountId: string, serverId?: number, loginProvider?: string) => string
  return { start, child, active, filesystem, jobPath, read, launches, write: (value: unknown) => write(jobPath, value) }
}

const running = {
  id: 'job-1', accountId: 'account-1', schemaVersion: 2, type: 'login-gateway',
  status: 'running', state: 'running', createdAt: '2026-11-13T00:00:00Z', finishedAt: null,
  regionId: 408, message: 'password=job-secret', token: 'private-token',
}

describe('refresh-login child termination', () => {
  it('permits the explicit refresh worker to consume a separately armed observation', async () => {
    const test = await fixture()
    test.start('account-1')
    expect(test.launches[0].env.XDDQ_AUTO_CAPTCHA_OBSERVE_ALLOWED).toBe('1')
    expect(Object.keys(test.launches[0].env)).not.toContain('XDDQ_AUTO_CAPTCHA_OBSERVE_PATH')
  })

  it('forwards the saved login provider explicitly and omits it when unset', async () => {
    const ni = await fixture()
    ni.start('account-1', 311185, 'ni')
    expect(ni.launches[0].args[0].endsWith('login_gateway.py')).toBe(true)
    expect(ni.launches[0].args.slice(1)).toEqual([
      '--account-id', 'account-1', '--job-id', 'job-1', '--server-id', '311185', '--login-provider', 'ni',
    ])
    const legacy = await fixture()
    legacy.start('account-1')
    expect(legacy.launches[0].args.slice(1)).toEqual(['--account-id', 'account-1', '--job-id', 'job-1'])
  })

  it.each([0, 3])('turns an unfinished job into a safe failure after exit %i', async exitCode => {
    const test = await fixture()
    await test.write({ ...running, loginProvider: 'legacy' })
    expect(test.start('account-1')).toBe('job-1')
    await test.child.fire('exit', exitCode)
    const job = await test.read()
    expect(job).toMatchObject({ id: 'job-1', accountId: 'account-1', schemaVersion: 2,
      type: 'login-gateway', status: 'failed', state: 'failed', loginProvider: 'legacy', createdAt: '2026-11-13T00:00:00Z' })
    expect(Number.isFinite(Date.parse(job?.finishedAt as string))).toBe(true)
    expect(JSON.stringify(job)).not.toMatch(/job-secret|private-token|password=/)
    expect(test.active.has('account-1')).toBe(false)
  })

  it.each(['exit', 'close', 'error'] as const)('creates a missing terminal record for %s', async event => {
    const test = await fixture()
    test.start('account-1')
    if (event === 'error') test.child.pid = undefined
    await test.child.fire(event, event === 'error' ? new Error('argv=password=spawn-secret') : 1)
    const job = await test.read()
    expect(job).toMatchObject({ id: 'job-1', accountId: 'account-1', status: 'failed', state: 'failed', type: 'login-gateway' })
    expect(JSON.stringify(job)).not.toMatch(/spawn-secret|argv|password=/)
    expect(test.active.has('account-1')).toBe(false)
  })

  it.each(['success', 'failed'])('does not overwrite a child-written %s across multiple events', async status => {
    const test = await fixture()
    const terminal = { ...running, status, state: status === 'success' ? 'succeeded' : 'needs_selection',
      errorCode: status === 'failed' ? 'server_selection_required' : undefined, finishedAt: '2026-11-13T00:01:00Z' }
    await test.write(terminal)
    test.start('account-1')
    await test.child.fire('exit', 1)
    await test.child.fire('error', new Error('private-stderr'))
    await test.child.fire('close', 1)
    expect(await test.read()).toEqual(JSON.parse(JSON.stringify(terminal)))
    expect(test.active.has('account-1')).toBe(false)
  })

  it('settles exit/error/close once without releasing a newer account reservation', async () => {
    const test = await fixture()
    await test.write(running)
    test.start('account-1')
    await test.child.fire('exit', 1)
    const first = await fs.readFile(test.jobPath, 'utf8')
    test.active.set('account-1', 'newer-job')
    await test.child.fire('error', new Error('private-stderr'))
    await test.child.fire('close', 1)
    expect(await fs.readFile(test.jobPath, 'utf8')).toBe(first)
    expect(test.active.get('account-1')).toBe('newer-job')
  })

  it('shares pending settlement across overlapping exit/error/close and preserves a replacement reservation', async () => {
    const test = await fixture()
    await test.write(running)
    let releaseRead!: () => void
    let reportReadStarted!: () => void
    const readGate = new Promise<void>(resolve => { releaseRead = resolve })
    const readStarted = new Promise<void>(resolve => { reportReadStarted = resolve })
    let firstRead = true
    let writes = 0
    let renames = 0
    test.filesystem.readFile = (async (...args: Parameters<typeof fs.readFile>) => {
      if (args[0] === test.jobPath && firstRead) {
        firstRead = false
        reportReadStarted()
        await readGate
      }
      return fs.readFile(...args)
    }) as typeof fs.readFile
    test.filesystem.writeFile = (async (...args: Parameters<typeof fs.writeFile>) => {
      writes += 1
      return fs.writeFile(...args)
    }) as typeof fs.writeFile
    test.filesystem.rename = async (from, to) => {
      renames += 1
      return fs.rename(from, to)
    }
    test.start('account-1')
    const exit = test.child.fire('exit', 1)
    await readStarted
    test.active.set('account-1', 'newer-job')
    const error = test.child.fire('error', new Error('private-stderr'))
    const close = test.child.fire('close', 1)
    const writesWhileBlocked = writes
    const reservationWhileBlocked = test.active.get('account-1')
    releaseRead()
    await Promise.all([exit, error, close])
    expect(writesWhileBlocked).toBe(0)
    expect(reservationWhileBlocked).toBe('newer-job')
    expect(writes).toBe(1)
    expect(renames).toBe(1)
    expect(await test.read()).toMatchObject({ id: 'job-1', accountId: 'account-1', status: 'failed' })
    expect(test.active.get('account-1')).toBe('newer-job')
  })

  it.each([{ id: 'other-job' }, { accountId: 'other-account' }, { type: 'other-job-type' }])(
    'does not replace a record belonging to another job, account or type: %j', async override => {
      const test = await fixture()
      const unrelated = { ...running, ...override }
      await test.write(unrelated)
      test.start('account-1')
      await test.child.fire('exit', 1)
      expect(await test.read()).toEqual(unrelated)
      expect(test.active.has('account-1')).toBe(false)
    },
  )

  it('preserves terminal state published while parent settlement is reading', async () => {
    const test = await fixture()
    await test.write(running)
    const terminal = { ...running, status: 'success', state: 'succeeded', finishedAt: '2026-11-13T00:01:00Z' }
    let intercepted = false
    test.filesystem.readFile = (async (...args: Parameters<typeof fs.readFile>) => {
      const value = await fs.readFile(...args)
      if (args[0] === test.jobPath && !intercepted) { intercepted = true; await test.write(terminal) }
      return value
    }) as typeof fs.readFile
    test.start('account-1')
    await test.child.fire('exit', 0)
    expect(await test.read()).toEqual(terminal)
  })

  it('does not treat an error on a still-live child as job termination', async () => {
    const test = await fixture()
    await test.write(running)
    test.start('account-1')
    await test.child.fire('error', new Error('kill failed, child still alive'))
    expect(await test.read()).toEqual(running)
    expect(test.active.get('account-1')).toBe('job-1')
    await test.child.fire('close', 1)
    expect((await test.read())?.status).toBe('failed')
  })

  it('keeps existing output intact when reading fails rather than assuming a missing file', async () => {
    const test = await fixture()
    await test.write(running)
    test.filesystem.readFile = async () => { throw Object.assign(new Error('private-filesystem-path'), { code: 'EACCES' }) }
    test.start('account-1')
    await test.child.fire('exit', 1)
    expect(await test.read()).toEqual(running)
    expect(test.active.has('account-1')).toBe(false)
  })

  it('reports synchronous spawn failure through the safe job result', async () => {
    const test = await fixture({ spawnThrows: true })
    expect(test.start('account-1')).toBe('job-1')
    await expect.poll(async () => (await test.read())?.status).toBe('failed')
    expect(JSON.stringify(await test.read())).not.toContain('spawn-secret')
    expect(test.active.has('account-1')).toBe(false)
  })
})
