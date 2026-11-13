import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const systemdRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../systemd')
function unitFile(name: string) {
  const file = path.join(systemdRoot, name)
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
}

function properties(source: string, section: string) {
  let current = ''
  const result = new Map<string, string[]>()
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    if (line.startsWith('[') && line.endsWith(']')) {
      current = line.slice(1, -1)
      continue
    }
    if (current !== section) continue
    const separator = line.indexOf('=')
    if (separator === -1) continue
    const key = line.slice(0, separator)
    const values = result.get(key) || []
    values.push(line.slice(separator + 1))
    result.set(key, values)
  }
  return result
}

const serviceSource = unitFile('wendingtai-supreme-daily.service')
const timerSource = unitFile('wendingtai-supreme-daily.timer')
const service = properties(serviceSource, 'Service')
const unit = properties(serviceSource, 'Unit')
const timer = properties(timerSource, 'Timer')

describe('daily frozen supreme lines deployment', () => {
  it('schedules one persistent daily wake-up at 06:00 Beijing time', () => {
    expect(timer.get('OnCalendar')).toEqual(['*-*-* 06:00:00 Asia/Shanghai'])
    expect(timer.get('Unit')).toEqual(['wendingtai-supreme-daily.service'])
    expect(timer.get('Persistent')).toEqual(['true'])
    expect(timer.get('AccuracySec')).toEqual(['1min'])
    expect(properties(timerSource, 'Install').get('WantedBy')).toEqual(['timers.target'])
    expect(timer.has('OnUnitActiveSec')).toBe(false)
    expect(timer.has('OnUnitInactiveSec')).toBe(false)
  })

  it('runs the independent precomputation entry under the website runtime account', () => {
    expect(service.get('Type')).toEqual(['oneshot'])
    expect(service.get('User')).toEqual(['wendingtai'])
    expect(service.get('Group')).toEqual(['wendingtai'])
    expect(service.get('WorkingDirectory')).toEqual(['/srv/wendingtai/current'])
    expect(service.get('EnvironmentFile')).toEqual(['/etc/wendingtai/wendingtai.env'])
    expect(service.get('Environment')).toContain('TZ=Asia/Shanghai')
    expect(service.get('Environment')).toContain('XDDQ_RUNTIME_ROOT=/srv/wendingtai/runtime')
    expect(service.get('ExecStart')).toEqual([
      '/usr/bin/node /srv/wendingtai/current/dist-server/supremeDailyJob.mjs',
    ])
    expect(service.get('TimeoutStartSec')).toEqual(['30min'])
    expect(service.get('Nice')).toEqual(['10'])
    expect(serviceSource).not.toMatch(/(?:password|cookie|token)\s*=/i)
  })

  it('retries unsuccessful publication in the background with a 15-minute delay', () => {
    expect(service.get('Restart')).toEqual(['on-failure'])
    expect(service.get('RestartSec')).toEqual(['15min'])
    expect(unit.get('StartLimitIntervalSec')).toEqual(['0'])
    expect(service.has('RemainAfterExit')).toBe(false)
  })

  it('orders after an already scheduled collection without starting collectors or the web service', () => {
    expect((unit.get('After') || []).join(' ').split(/\s+/)).toContain('wendingtai-daily-collection.service')
    const activating = ['Wants', 'Requires', 'BindsTo', 'PartOf']
      .flatMap(key => unit.get(key) || [])
      .join(' ')
    expect(activating).not.toContain('wendingtai-daily-collection.service')
    expect(activating).not.toContain('wendingtai.service')
    expect(serviceSource).not.toMatch(/ExecStart(?:Pre|Post)?=.*(?:run_daily_collection|collect_.*\.py|systemctl)/)
    expect(serviceSource).not.toContain('OnSuccess=')
  })

  it('confines writable paths and retains the existing production service isolation', () => {
    expect(service.get('ReadWritePaths')).toEqual(['/srv/wendingtai/runtime'])
    expect(service.get('UMask')).toEqual(['0077'])
    expect(service.get('ProtectSystem')).toEqual(['strict'])
    for (const key of [
      'NoNewPrivileges', 'PrivateTmp', 'PrivateDevices', 'ProtectHome', 'ProtectClock',
      'ProtectHostname', 'ProtectKernelLogs', 'ProtectKernelModules', 'ProtectKernelTunables',
      'ProtectControlGroups', 'RestrictNamespaces', 'RestrictRealtime', 'RestrictSUIDSGID',
      'LockPersonality',
    ]) expect(service.get(key)).toEqual(['true'])
    expect(service.get('CapabilityBoundingSet')).toEqual([''])
    expect(service.get('AmbientCapabilities')).toEqual([''])
    expect(service.get('SystemCallArchitectures')).toEqual(['native'])
  })
})
