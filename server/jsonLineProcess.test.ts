import { describe, expect, it } from 'vitest'
import { runJsonLineProcess } from './jsonLineProcess.ts'

describe('bounded progressive process I/O', () => {
  it('delivers first batches without waiting for process completion', async () => {
    const values: unknown[] = []
    let first!: () => void, done = false
    const arrived = new Promise<void>(resolve => { first = resolve })
    const task = runJsonLineProcess(process.execPath, ['-e', `
      console.log(JSON.stringify({type:'members',name:'道友'}));
      setTimeout(()=>console.log(JSON.stringify({type:'member-total',total:1})),250);
    `], { cwd: process.cwd(), onValue: async value => { values.push(value); first() } })
      .then(() => { done = true })
    await arrived
    expect(values).toEqual([{ type: 'members', name: '道友' }])
    expect(done).toBe(false)
    await task
    expect(values).toHaveLength(2)
  })

  it('terminates a process on disconnect rather than leaving an orphan scan', async () => {
    const controller = new AbortController()
    let pid = 0
    await expect(runJsonLineProcess(process.execPath, ['-e', `
      console.log(JSON.stringify({pid:process.pid}));setInterval(()=>{},1000);
    `], { cwd: process.cwd(), signal: controller.signal, onValue: async value => {
      pid = (value as { pid: number }).pid
      controller.abort()
    } })).rejects.toThrow('search_cancelled')
    expect(pid).toBeGreaterThan(0)
    expect(() => process.kill(pid, 0)).toThrow()
  })

  it('times out and does not disclose stderr', async () => {
    await expect(runJsonLineProcess(process.execPath, ['-e', `
      console.error('private fixture diagnostic');setInterval(()=>{},1000);
    `], { cwd: process.cwd(), timeoutMs: 100, onValue: async () => {} })).rejects.toThrow('search_timeout')
    await expect(runJsonLineProcess(process.execPath, ['-e', `console.error('private fixture diagnostic');process.exit(1)`],
      { cwd: process.cwd(), onValue: async () => {} })).rejects.toThrow('search_process_failed')
  })

  it('rejects a large unterminated line and kills its producer', async () => {
    await expect(runJsonLineProcess(process.execPath, ['-e', `process.stdout.write('x'.repeat(600000));setInterval(()=>{},1000)`],
      { cwd: process.cwd(), onValue: async () => {} })).rejects.toThrow('search_output_limit')
  })
})
