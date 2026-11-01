import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const scriptsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)))
const projectRoot = path.resolve(scriptsRoot, '../..')
const wrapper = fs.readFileSync(path.join(scriptsRoot, 'run_jiuyou_pool.sh'), 'utf8')
const service = fs.readFileSync(
  path.join(projectRoot, 'deploy/systemd/wendingtai-jiuyou-pool.service'),
  'utf8',
)
const timer = fs.readFileSync(
  path.join(projectRoot, 'deploy/systemd/wendingtai-jiuyou-pool.timer'),
  'utf8',
)
const example = fs.readFileSync(
  path.join(projectRoot, 'deploy/jiuyou_schedule.example.json'),
  'utf8',
)

describe('Jiuyou pool systemd deployment', () => {
  it('uses a low-frequency persistent wake-up and leaves the timer disabled until explicitly enabled', () => {
    expect(timer).toContain('OnCalendar=*-*-* *:*:00 Asia/Shanghai')
    expect(timer).toContain('Persistent=true')
    expect(timer).toContain('AccuracySec=1min')
    expect(timer).toContain('Unit=wendingtai-jiuyou-pool.service')
    expect(timer).not.toContain('systemctl enable')
    expect(example).toContain('"enabled": false')
    expect(wrapper).toContain('schedule is disabled')
  })

  it('runs the production venv coordinator without putting credentials in deployment files', () => {
    expect(service).toContain('User=wendingtai')
    expect(service).toContain('Environment=XDDQ_PYTHON=/srv/wendingtai/venv/bin/python')
    expect(service).toContain('Environment=XDDQ_JIUYOU_DB=/srv/wendingtai/runtime/data/jiuyou.sqlite3')
    expect(service).toContain('EnvironmentFile=/etc/wendingtai/wendingtai.env')
    expect(service).toContain('ReadWritePaths=/srv/wendingtai/runtime')
    expect(wrapper).toContain('--pool "$pool_file"')
    expect(wrapper).toContain('--config "$config_file"')
    expect(wrapper).toContain('--state-dir "$state_dir"')
    expect(wrapper).toContain(' tick \\')
    expect(wrapper).toContain('--execute')
    expect(wrapper).toContain('--continue-on-error')
    expect(service).not.toMatch(/(?:password|cookie|secret_id|signature)\s*=/i)
    expect(wrapper).not.toMatch(/(?:password|cookie|secret_id|signature)\s*=/i)
  })

  it('takes a scheduler-only lock without blocking other collection types', () => {
    expect(wrapper).toContain('jiuyou-scheduled-run.lock')
    expect(wrapper).not.toContain('daily-collection.lock')
    expect(wrapper).toContain('exec 9>"$lock_file"')
    expect(wrapper).toContain('/usr/bin/flock -n 9')
    expect(wrapper.indexOf('exec 9>"$lock_file"')).toBeLessThan(wrapper.indexOf('exec "$python_command"'))
    expect(wrapper).not.toContain('collector_pattern=')
    expect(wrapper).not.toContain('/usr/bin/pgrep')
  })

  it('keeps schedule and authoritative SQLite merge boundaries explicit in the operator runbook', () => {
    const runbook = fs.readFileSync(path.join(scriptsRoot, 'JIUYOU_POOL_SYSTEMD.md'), 'utf8')
    expect(runbook).toContain('disable --now wendingtai-jiuyou-pool.timer')
    expect(runbook).toContain('enable --now wendingtai-jiuyou-pool.timer')
    expect(runbook).toContain('XDDQ_JIUYOU_DB')
    expect(runbook).toContain('refreshLogin')
  })
})
