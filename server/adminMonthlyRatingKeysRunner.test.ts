import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { queryAdminMonthlyRatingKeys } from './adminMonthlyRatingKeysRunner.ts'

async function withFixtureScript<T>(source: string, run: (scriptPath: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'monthly-rating-keys-'))
  const scriptPath = path.join(directory, 'fixture.mjs')
  await writeFile(scriptPath, source, 'utf8')
  try {
    return await run(scriptPath)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

function options(scriptPath: string, overrides: { timeoutMs?: number; signal?: AbortSignal } = {}) {
  return {
    pythonCommand: process.execPath,
    scriptPath,
    dbPath: 'fixture-only.sqlite3',
    ratingMonth: '2026-10',
    ...overrides,
  }
}

describe('queryAdminMonthlyRatingKeys process bridge', () => {
  it('spawns without a shell and returns only validated monthly keys', async () => {
    const result = await withFixtureScript(
      "process.stdout.write(JSON.stringify({keys:['1:union-a','408:union-b']}))",
      (scriptPath) => queryAdminMonthlyRatingKeys(options(scriptPath)),
    )
    expect(result).toEqual({
      dataAvailable: true,
      message: null,
      keys: ['1:union-a', '408:union-b'],
    })
  })

  it('fails closed on invalid JSON, invalid keys, duplicate keys, and more than 20,000 keys', async () => {
    const cases = [
      { source: "process.stdout.write('not-json')", message: 'rating_keys_invalid_response' },
      { source: "process.stdout.write(JSON.stringify({keys:['0:union']}))", message: 'rating_keys_invalid_response' },
      { source: "process.stdout.write(JSON.stringify({keys:['1:union','1:union']}))", message: 'rating_keys_invalid_response' },
      { source: "process.stdout.write(JSON.stringify({keys:Array.from({length:20001},(_,i)=>'1:u'+i)}))", message: 'rating_keys_invalid_response' },
    ]

    for (const testCase of cases) {
      const result = await withFixtureScript(testCase.source, (scriptPath) => (
        queryAdminMonthlyRatingKeys(options(scriptPath))
      ))
      expect(result).toEqual({ dataAvailable: false, message: testCase.message, keys: [] })
    }
  })

  it('bounds stdout and stderr without exposing stderr content', async () => {
    const stdoutResult = await withFixtureScript(
      "process.stdout.write('x'.repeat(1024*1024+1)); setInterval(()=>{},1000)",
      (scriptPath) => queryAdminMonthlyRatingKeys(options(scriptPath)),
    )
    expect(stdoutResult).toEqual({ dataAvailable: false, message: 'rating_keys_output_too_large', keys: [] })

    const stderrResult = await withFixtureScript(
      "process.stderr.write('private-diagnostic-'.repeat(2000)); setInterval(()=>{},1000)",
      (scriptPath) => queryAdminMonthlyRatingKeys(options(scriptPath)),
    )
    expect(stderrResult).toEqual({ dataAvailable: false, message: 'rating_keys_output_too_large', keys: [] })
    expect(stderrResult.message).not.toContain('private-diagnostic')
  })

  it('returns safe unavailable for a failing process without returning stderr', async () => {
    const result = await withFixtureScript(
      "console.error('private-diagnostic'); process.exit(1)",
      (scriptPath) => queryAdminMonthlyRatingKeys(options(scriptPath)),
    )
    expect(result).toEqual({ dataAvailable: false, message: 'rating_keys_unavailable', keys: [] })
    expect(result.message).not.toContain('private-diagnostic')
  })

  it('kills a timed-out child and resolves unavailable', async () => {
    const startedAt = Date.now()
    const result = await withFixtureScript(
      'setInterval(()=>{},1000)',
      (scriptPath) => queryAdminMonthlyRatingKeys(options(scriptPath, { timeoutMs: 1_000 })),
    )
    expect(result).toEqual({ dataAvailable: false, message: 'rating_keys_timeout', keys: [] })
    expect(Date.now() - startedAt).toBeLessThan(3_000)
  }, 5_000)

  it('kills an aborted child and resolves without waiting for the deadline', async () => {
    const controller = new AbortController()
    const pending = withFixtureScript(
      'setInterval(()=>{},1000)',
      (scriptPath) => queryAdminMonthlyRatingKeys(options(scriptPath, {
        timeoutMs: 15_000,
        signal: controller.signal,
      })),
    )
    setTimeout(() => controller.abort(), 25)
    const result = await pending
    expect(result).toEqual({ dataAvailable: false, message: 'rating_keys_cancelled', keys: [] })
  }, 5_000)

  it('rejects an invalid month without spawning a process', async () => {
    const result = await queryAdminMonthlyRatingKeys({
      pythonCommand: process.execPath,
      scriptPath: 'unused',
      dbPath: 'unused',
      ratingMonth: '2026-13',
    })
    expect(result).toEqual({ dataAvailable: false, message: 'rating_keys_invalid_request', keys: [] })
  })
})
