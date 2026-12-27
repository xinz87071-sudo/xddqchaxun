import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { runPlannerJsonProcess } from './plannerJsonProcess.ts'

const opts = { cwd: process.cwd(), timeoutMs: 1500, maxInputBytes: 65536, maxOutputBytes: 2097152 }
const run = (script: string, options = opts, input: unknown = {}) =>
  runPlannerJsonProcess(process.execPath, ['-e', script], input, options)

it('passes stdin JSON without changing big integer strings', async () => {
  const script = `let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>console.log(JSON.stringify({type:'result',value:JSON.parse(s)})));`
  expect(await run(script, opts, { power: '9007199254740993123' })).toEqual({ type: 'result', value: { power: '9007199254740993123' } })
})
it.each([
  [`console.log('not-json')`, 'planner_invalid_result'],
  [`console.log('{}');console.log('{}')`, 'planner_invalid_result'],
  [`process.stderr.write('private-path-secret');process.exit(3)`, 'planner_process_failed'],
  [`console.log(JSON.stringify({type:'error',code:'planner_timeout'}));process.exitCode=1`, 'planner_timeout'],
  [`console.log(JSON.stringify({type:'error',code:'planner_timeout'}));process.exitCode=2`, 'planner_process_failed'],
  [`process.stdout.write('x'.repeat(600000))`, 'planner_output_limit'],
])('rejects bounded invalid process output (%s)', async (script, code) => {
  await expect(run(script)).rejects.toMatchObject({ message: code, code })
})
it('bounds UTF-8 input before spawning', async () => {
  await expect(run('process.exit(9)', { ...opts, maxInputBytes: 10 }, { x: '测试测试' }))
    .rejects.toMatchObject({ code: 'planner_input_limit' })
})
it('never spawns a pre-cancelled process', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'planner-cancel-'))
  const marker = path.join(dir, 'marker')
  try {
    const signal = AbortSignal.abort()
    await expect(runPlannerJsonProcess(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)},'bad')`], {}, { ...opts, signal }))
      .rejects.toMatchObject({ code: 'planner_cancelled' })
    await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally { await rm(dir, { recursive: true, force: true }) }
})
it('waits for a timed-out child to exit', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'planner-timeout-'))
  const marker = path.join(dir, 'pid')
  try {
    await expect(run(`require('fs').writeFileSync(${JSON.stringify(marker)},String(process.pid));setInterval(()=>{},100)`, { ...opts, timeoutMs: 500 }))
      .rejects.toMatchObject({ code: 'planner_timeout' })
    const pid = Number(await readFile(marker, 'utf8'))
    expect(() => process.kill(pid, 0)).toThrow()
  } finally { await rm(dir, { recursive: true, force: true }) }
})
it('cancels and reaps a live process', async () => {
  const controller = new AbortController()
  const pending = runPlannerJsonProcess(process.execPath, ['-e', 'setInterval(()=>{},100)'], {}, { ...opts, signal: controller.signal })
  setTimeout(() => controller.abort(), 100)
  await expect(pending).rejects.toMatchObject({ code: 'planner_cancelled' })
})
it('recognizes only allowlisted protocol error codes on their specified exit status', async () => {
  await expect(run(`console.log(JSON.stringify({type:'error',code:'planner_invalid_input'}));process.exit(2)`))
    .rejects.toMatchObject({ code: 'planner_invalid_input' })
  await expect(run(`console.log(JSON.stringify({type:'error',code:'private-path-secret'}));process.exit(1)`))
    .rejects.toMatchObject({ message: 'planner_process_failed' })
})
it('allows a bounded large snapshot line only when explicitly configured', async () => {
  const raw = await runPlannerJsonProcess(process.execPath,['-e',"process.stdout.write(JSON.stringify({value:'x'.repeat(600000)}))"],{},
    { ...opts,maxLineBytes:2097152 }) as {value:string}
  expect(raw.value).toHaveLength(600000)
})
