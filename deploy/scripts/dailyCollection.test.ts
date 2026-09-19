import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const scriptsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)))
const shellSource = fs.readFileSync(path.join(scriptsRoot, 'run_daily_collection.sh'), 'utf8')
const serviceSource = fs.readFileSync(path.resolve(scriptsRoot, '../systemd/wendingtai-daily-collection.service'), 'utf8')
const timerSource = fs.readFileSync(path.resolve(scriptsRoot, '../systemd/wendingtai-daily-collection.timer'), 'utf8')
const unionCollectorSource = fs.readFileSync(path.resolve(scriptsRoot, '../../runtime/scripts/collect_full_union_pool.py'), 'utf8')
const memberCollectorSource = fs.readFileSync(path.resolve(scriptsRoot, '../../runtime/scripts/collect_full_member_pool.py'), 'utf8')

describe('daily collection deployment', () => {
  it('starts at 02:00 Beijing time and makes missed timer events persistent', () => {
    expect(timerSource).toContain('OnCalendar=*-*-* 02:00:00 Asia/Shanghai')
    expect(timerSource).toContain('Persistent=true')
    expect(timerSource).toContain('AccuracySec=1min')
    expect(timerSource).not.toContain('RandomizedDelaySec')
    expect(timerSource).toContain('Unit=wendingtai-daily-collection.service')
  })

  it('uses the persistent runtime and bounded administrator-equivalent concurrency', () => {
    expect(serviceSource).toContain('WorkingDirectory=/srv/wendingtai/runtime')
    expect(serviceSource).toContain('EnvironmentFile=/etc/wendingtai/wendingtai.env')
    expect(serviceSource).toContain('ReadWritePaths=/srv/wendingtai/runtime')
    expect(shellSource).toContain('runtime_root="${XDDQ_RUNTIME_ROOT:-/srv/wendingtai/runtime}"')
    expect(shellSource).toContain('export XDDQ_RUNTIME_ROOT="$runtime_root"')
    expect(serviceSource).toContain('XDDQ_RUNTIME_ROOT=/srv/wendingtai/runtime')
    expect(unionCollectorSource).toContain('RUNTIME_ROOT = pathlib.Path(os.environ.get("XDDQ_RUNTIME_ROOT") or ROOT)')
    expect(memberCollectorSource).toContain('RUNTIME_ROOT = pathlib.Path(os.environ.get("XDDQ_RUNTIME_ROOT") or ROOT)')
    expect(shellSource).toContain('XDDQ_FULL_UNION_POOL_SIZE 6 1 12')
    expect(shellSource).toContain('XDDQ_FULL_MEMBER_POOL_SIZE 12 1 24')
    expect(shellSource).toContain('XDDQ_FULL_MEMBER_ATTRIBUTE_WINDOW 3 1 4')
    expect(shellSource).toContain('exec 9>"$lock_file"')
    expect(shellSource).toContain('/usr/bin/flock -n 9')
  })

  it('runs complete alliance collection before complete member collection without credential arguments', () => {
    const unionOffset = shellSource.indexOf('Starting scheduled full-union collection')
    const memberOffset = shellSource.indexOf('Starting scheduled full-member collection')
    const levelOffset = shellSource.indexOf('Starting scheduled missing-level retry')
    expect(unionOffset).toBeGreaterThan(-1)
    expect(memberOffset).toBeGreaterThan(unionOffset)
    expect(levelOffset).toBeGreaterThan(memberOffset)
    expect(shellSource.indexOf('"$union_collector"', unionOffset)).toBeGreaterThan(unionOffset)
    expect(shellSource.indexOf('"$member_collector"', memberOffset)).toBeGreaterThan(memberOffset)
    expect(shellSource).toContain('--job-id "scheduled-full-union-$today"')
    expect(shellSource).toContain('--job-id "scheduled-full-member-$today"')
    expect(shellSource).toContain('--job-id "scheduled-missing-levels-$today"')
    expect(shellSource.match(/--only-pending-levels/g)).toHaveLength(1)
    expect(shellSource).toContain('Scheduled full-member collection was not started because the Beijing date changed.')
    expect(shellSource).not.toContain('--only-pending-today')
    expect(shellSource).not.toMatch(/--(?:account|password|token)\b/i)
    expect(shellSource).toContain('collector_pattern=')
  })
})
