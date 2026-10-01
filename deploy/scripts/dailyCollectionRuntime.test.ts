import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const scriptsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)))

function toBashPath(value: string): string {
  return value
    .replaceAll('\\', '/')
    .replace(/^([A-Za-z]):/, (_, drive: string) => `/${drive.toLowerCase()}`)
}

function bashQuote(value: string): string {
  return `'${value.replaceAll("'", "'\"'\"'")}'`
}

function findBash(): string | null {
  const candidates = [
    process.env.BASH,
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
    'bash',
  ].filter((value): value is string => Boolean(value))
  for (const candidate of candidates) {
    if (candidate !== 'bash' && !existsSync(candidate)) continue
    const result = spawnSync(candidate, ['--version'], { encoding: 'utf8' })
    if (result.status === 0) return candidate
  }
  return null
}

const bashExecutable = findBash()
const runRuntimeTest = bashExecutable ? it : it.skip

interface HarnessOptions {
  lockBusy?: boolean
  processBusy?: boolean
  failSecondRetryUnion?: boolean
  rolloverAfterDateChecks?: number
}

interface HarnessResult {
  status: number | null
  records: string[][]
  output: string
  dateChecks: number
}

function runHarness(options: HarnessOptions = {}): HarnessResult {
  if (!bashExecutable) throw new Error('bash is unavailable')
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'daily-collection-runtime-'))
  const runtimeRoot = path.join(tempRoot, 'runtime')
  const scriptsPath = path.join(runtimeRoot, 'scripts')
  const logPath = path.join(tempRoot, 'collector.log')
  const wrapperPath = path.join(tempRoot, 'run-wrapper.sh')
  const dateCountPath = path.join(tempRoot, 'date-count')
  const collectorStub = `#!/usr/bin/env bash
job_id=''
previous=''
for argument in "$@"; do
  if [ "$previous" = '--job-id' ]; then job_id="$argument"; fi
  previous="$argument"
done
printf '%s|' "$0" "$@" >> "$XDDQ_STUB_LOG"
printf '\\n' >> "$XDDQ_STUB_LOG"
if [ "\${XDDQ_STUB_FAIL_SECOND_RETRY_UNION:-0}" = 1 ] && [[ "$job_id" == *retry-union-*-2 ]]; then
  exit 7
fi
exit 0
`
  try {
    mkdirSync(scriptsPath, { recursive: true })
    writeFileSync(path.join(scriptsPath, 'collect_full_union_pool.py'), collectorStub)
    writeFileSync(path.join(scriptsPath, 'collect_full_member_pool.py'), collectorStub)
    writeFileSync(wrapperPath, `#!/usr/bin/env bash
function /usr/bin/flock {
if [ "\${XDDQ_STUB_LOCK_BUSY:-0}" = 1 ]; then return 1; fi
return 0
}
function /usr/bin/pgrep {
if [ "\${XDDQ_STUB_PROCESS_BUSY:-0}" = 1 ]; then return 0; fi
return 1
}
function /usr/bin/nice {
if [ "$1" = '-n' ]; then shift 2; fi
"$@"
}
function date {
count=0
if [ -f "\${XDDQ_STUB_DATE_COUNT_FILE}" ]; then count="$(cat "\${XDDQ_STUB_DATE_COUNT_FILE}")"; fi
count=$((count + 1))
printf '%s' "$count" > "\${XDDQ_STUB_DATE_COUNT_FILE}"
if [ "\${XDDQ_STUB_DATE_ROLLOVER_AT:-0}" -gt 0 ] && (( count >= \${XDDQ_STUB_DATE_ROLLOVER_AT} )); then
  printf '20990102'
else
  printf '20990101'
fi
}
source ${bashQuote(toBashPath(path.join(scriptsRoot, 'run_daily_collection.sh')))}
`)
    writeFileSync(logPath, '')
    writeFileSync(dateCountPath, '0')
    const bashPath = toBashPath(bashExecutable)

    const result = spawnSync(bashExecutable, [toBashPath(wrapperPath)], {
      encoding: 'utf8',
      env: {
        ...process.env,
        XDDQ_RUNTIME_ROOT: toBashPath(runtimeRoot),
        XDDQ_SCRIPTS_ROOT: toBashPath(scriptsPath),
        XDDQ_PYTHON: bashPath,
        XDDQ_FULL_UNION_POOL_SIZE: '6',
        XDDQ_FULL_POOL_VALIDATION_CONCURRENCY: '4',
        XDDQ_FULL_MEMBER_POOL_SIZE: '12',
        XDDQ_FULL_MEMBER_ATTRIBUTE_WINDOW: '3',
        XDDQ_STUB_LOG: toBashPath(logPath),
        XDDQ_STUB_DATE_COUNT_FILE: toBashPath(dateCountPath),
        ...(options.lockBusy ? { XDDQ_STUB_LOCK_BUSY: '1' } : {}),
        ...(options.processBusy ? { XDDQ_STUB_PROCESS_BUSY: '1' } : {}),
        ...(options.failSecondRetryUnion ? { XDDQ_STUB_FAIL_SECOND_RETRY_UNION: '1' } : {}),
        ...(options.rolloverAfterDateChecks != null
          ? { XDDQ_STUB_DATE_ROLLOVER_AT: String(options.rolloverAfterDateChecks) }
          : {}),
      },
    })
    const records = readFileSync(logPath, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => line.split('|'))
    return {
      status: result.status,
      records,
      output: `${result.stdout || ''}${result.stderr || ''}`,
      dateChecks: Number(readFileSync(dateCountPath, 'utf8')),
    }
  } finally {
    rmSync(tempRoot, { recursive: true, force: true })
  }
}

describe('daily collection runtime harness', () => {
  runRuntimeTest('executes exactly three initial stages and three serial pending retries', () => {
    const result = runHarness({ failSecondRetryUnion: true })
    expect(result.status).toBe(1)
    expect(result.records).toHaveLength(9)

    const jobIds = result.records.map((record) => {
      const index = record.indexOf('--job-id')
      return record[index + 1]
    })
    const dateMatch = jobIds[0].match(/^scheduled-full-union-(\d{8})$/)
    expect(dateMatch).not.toBeNull()
    const today = dateMatch?.[1]
    expect(jobIds).toEqual([
      `scheduled-full-union-${today}`,
      `scheduled-full-member-${today}`,
      `scheduled-missing-levels-${today}`,
      `scheduled-retry-union-${today}-1`,
      `scheduled-retry-member-${today}-1`,
      `scheduled-retry-union-${today}-2`,
      `scheduled-retry-member-${today}-2`,
      `scheduled-retry-union-${today}-3`,
      `scheduled-retry-member-${today}-3`,
    ])
    expect(new Set(jobIds).size).toBe(9)
    expect(result.records.filter((record) => record.includes('--only-pending-levels'))).toHaveLength(1)
    expect(result.records.filter((record) => record.includes('--only-pending-today'))).toHaveLength(6)
    expect(result.records[5]).toContain('--only-pending-today')
    expect(result.records[6]).toContain('--only-pending-today')
    expect(result.output).toContain('pending-union retry round')

    for (const record of result.records) {
      const jobId = record[record.indexOf('--job-id') + 1]
      if (jobId.includes('union')) {
        expect(record).toEqual(expect.arrayContaining([
          '--pool-size', '6', '--validation-concurrency', '4', '--report-every', '200',
        ]))
      } else {
        expect(record).toEqual(expect.arrayContaining([
          '--pool-size', '12', '--validation-concurrency', '4', '--attribute-window', '3',
        ]))
      }
      expect(record.join(' ')).not.toMatch(/--(?:account|password|token)\b/i)
    }
  })

  runRuntimeTest('returns success when all initial and retry stages succeed', () => {
    const result = runHarness()
    expect(result.status).toBe(0)
    expect(result.records).toHaveLength(9)
  })

  runRuntimeTest('does not invoke collectors when the shared lock or process guard is busy', () => {
    const lockBusy = runHarness({ lockBusy: true })
    expect(lockBusy.status).toBe(0)
    expect(lockBusy.records).toHaveLength(0)

    const processBusy = runHarness({ processBusy: true })
    expect(processBusy.status).toBe(0)
    expect(processBusy.records).toHaveLength(0)
  })

  runRuntimeTest('stops before a retry member stage when Beijing date changes mid-round', () => {
    const result = runHarness({ rolloverAfterDateChecks: 5 })
    expect(result.status).toBe(1)
    expect(result.dateChecks).toBe(5)
    expect(result.records).toHaveLength(4)
    expect(result.records[3][result.records[3].indexOf('--job-id') + 1]).toMatch(/^scheduled-retry-union-/)
    expect(result.output).toContain('Scheduled pending-member retry round 1 was not started because the Beijing date changed.')
  })

  runRuntimeTest('fails after the final member retry if Beijing date changes', () => {
    const result = runHarness({ rolloverAfterDateChecks: 10 })
    expect(result.dateChecks).toBe(10)
    expect(result.status).toBe(1)
    expect(result.records).toHaveLength(9)
    expect(result.output).toContain('Scheduled retry rounds finished after the Beijing date changed.')
  })
})
