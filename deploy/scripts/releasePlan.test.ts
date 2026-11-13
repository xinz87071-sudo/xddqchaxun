import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseReleaseArguments, REMOTE_RELEASE_SCRIPT, remoteArchivePath } from './releasePlan.mjs'

const gitBash = process.platform === 'win32'
  ? join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'bin', 'bash.exe')
  : 'bash'
const cygpath = process.platform === 'win32'
  ? join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'usr', 'bin', 'cygpath.exe')
  : ''

function shellPath(filePath: string) {
  if (process.platform !== 'win32') return filePath
  const converted = spawnSync(cygpath, ['-u', filePath], { encoding: 'utf8' })
  if (converted.status !== 0) throw new Error(converted.stderr || `Could not convert path: ${filePath}`)
  return converted.stdout.trim()
}

function writeExecutable(filePath: string, contents: string) {
  writeFileSync(filePath, contents)
  chmodSync(filePath, 0o755)
}

function writeState(stateDirectory: string, unit: string, property: string, value: string) {
  writeFileSync(join(stateDirectory, `${unit}.${property}`), value)
}

function createFakeReleaseHarness(options: { candidateHealthFails?: boolean; dailyCollectorActive?: boolean; jiuyouTimerActive?: boolean; pythonProcessActive?: boolean; currentSymlink?: boolean; supremeTimerState?: string; supremeServiceState?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'wendingtai-release-safety-'))
  const appDirectory = join(root, 'app')
  const fakeBin = join(root, 'fake-bin')
  const stateDirectory = join(root, 'systemd-state')
  const sourceDirectory = join(root, 'candidate')
  const oldRelease = options.currentSymlink ? join(appDirectory, 'releases', 'release-prior') : join(appDirectory, 'current')
  const archivePath = join(root, 'candidate.tar.gz')
  const logPath = join(root, 'commands.log')
  const commit = 'deadbeef1234567890'
  const invocationId = '15cbb3429d744324b0346892a6941ca6'
  mkdirSync(join(appDirectory, 'runtime', 'scripts'), { recursive: true })
  mkdirSync(join(appDirectory, 'releases'), { recursive: true })
  mkdirSync(join(oldRelease, 'deploy', 'scripts'), { recursive: true })
  mkdirSync(join(sourceDirectory, 'runtime', 'scripts'), { recursive: true })
  mkdirSync(join(sourceDirectory, 'deploy', 'scripts'), { recursive: true })
  mkdirSync(fakeBin, { recursive: true })
  mkdirSync(stateDirectory, { recursive: true })
  writeFileSync(join(appDirectory, 'runtime', 'scripts', 'old-only.py'), 'old-script\n')
  writeFileSync(join(appDirectory, 'runtime', 'scripts', 'shared.py'), 'old-version\n')
  writeFileSync(join(sourceDirectory, 'runtime', 'scripts', 'new-only.py'), 'new-script\n')
  writeFileSync(join(sourceDirectory, 'runtime', 'scripts', 'shared.py'), 'new-version\n')
  writeFileSync(join(sourceDirectory, 'deploy', 'scripts', 'check_health.mjs'), '// fake health helper\n')
  writeFileSync(join(sourceDirectory, 'requirements.txt'), 'fixture-package==1.0\n')
  writeFileSync(join(oldRelease, 'deploy', 'scripts', 'check_health.mjs'), '// old health helper\n')
  if (options.currentSymlink) symlinkSync(oldRelease, join(appDirectory, 'current'), 'dir')

  for (const [unit, property, value] of [
    ['wendingtai-backup.service', 'InvocationID', invocationId],
    ['wendingtai-backup.service', 'ActiveState', 'inactive'],
    ['wendingtai-backup.service', 'Result', 'success'],
    ['wendingtai-backup.service', 'ExecMainStatus', '0'],
    ['wendingtai-daily-collection.timer', 'ActiveState', 'active'],
    ['wendingtai-jiuyou-pool.timer', 'ActiveState', options.jiuyouTimerActive ? 'active' : 'inactive'],
    ['wendingtai-daily-collection.service', 'ActiveState', options.dailyCollectorActive ? 'active' : 'inactive'],
    ['wendingtai-jiuyou-pool.service', 'ActiveState', 'inactive'],
    ['wendingtai-supreme-daily.timer', 'LoadState', options.supremeTimerState ? 'loaded' : 'not-found'],
    ['wendingtai-supreme-daily.timer', 'ActiveState', options.supremeTimerState || 'inactive'],
    ['wendingtai-supreme-daily.service', 'LoadState', options.supremeServiceState ? 'loaded' : 'not-found'],
    ['wendingtai-supreme-daily.service', 'ActiveState', options.supremeServiceState || 'inactive'],
    ['wendingtai.service', 'ActiveState', 'active'],
    ['wendingtai.service', 'User', 'wendingtai'],
  ]) writeState(stateDirectory, unit, property, value)

  writeExecutable(join(fakeBin, 'sudo'), [
    '#!/usr/bin/env bash',
    'set -eu',
    'if [ "$1" = "-n" ]; then shift; fi',
    'if [ "${FAKE_SUDO_SH_FAIL:-0}" = "1" ] && [ "$1" = "sh" ]; then exit 1; fi',
    'exec "$@"',
  ].join('\n'))
  writeExecutable(join(fakeBin, 'systemctl'), [
    '#!/usr/bin/env bash',
    'set -eu',
    'printf "systemctl %s\\n" "$*" >> "$FAKE_LOG"',
    'action="$1"; shift',
    'if [ "$action" = "show" ]; then',
    '  property=""; unit=""',
    '  for argument in "$@"; do',
    '    case "$argument" in --property=*) property="${argument#--property=}" ;; --value) ;; *) unit="$argument" ;; esac',
    '  done',
    '  state_file="$FAKE_STATE_DIR/$unit.$property"',
    '  if [ -f "$state_file" ]; then cat "$state_file"; else',
    '    case "$property:$unit" in',
    '      ActiveState:*) printf inactive ;;',
    '      InvocationID:*) printf "$FAKE_BACKUP_ID" ;;',
    '      Result:*) printf success ;;',
    '      ExecMainStatus:*) printf 0 ;;',
    '      User:*) printf wendingtai ;;',
    '      *) exit 2 ;;',
    '    esac',
    '  fi',
    '  exit 0',
    'fi',
    'unit="${@: -1}"',
    'if [ "$action" = "start" ] || [ "$action" = "stop" ]; then',
    '  if [ "$action" = "stop" ] && [ "$unit" = "wendingtai.service" ] && [ "${FAKE_FAIL_WEB_STOP:-0}" = "1" ]; then exit 8; fi',
    '  if [ "$action" = "start" ] && [ "${FAKE_FAIL_TIMER_START:-}" = "$unit" ]; then exit 7; fi',
    '  if [ "$action" = "stop" ] && [ "${FAKE_KEEP_TIMER_ACTIVE:-}" = "$unit" ]; then exit 0; fi',
    '  if [ "$unit" = "wendingtai-backup.service" ] && [ "$action" = "start" ]; then',
    '    printf "$FAKE_BACKUP_ID" > "$FAKE_STATE_DIR/$unit.InvocationID"',
    '    printf success > "$FAKE_STATE_DIR/$unit.Result"',
    '    printf 0 > "$FAKE_STATE_DIR/$unit.ExecMainStatus"',
    '    printf inactive > "$FAKE_STATE_DIR/$unit.ActiveState"',
    '  elif [ "$unit" != "wendingtai-backup.service" ]; then',
    '    if [ "$action" = "start" ]; then printf active > "$FAKE_STATE_DIR/$unit.ActiveState"; else printf inactive > "$FAKE_STATE_DIR/$unit.ActiveState"; fi',
    '  fi',
    'fi',
    'exit 0',
  ].join('\n'))
  writeExecutable(join(fakeBin, 'pgrep'), [
    '#!/usr/bin/env bash',
    'printf "pgrep %s\\n" "$*" >> "$FAKE_LOG"',
    'exit "${FAKE_PGREP_STATUS:-1}"',
  ].join('\n'))
  writeExecutable(join(fakeBin, 'npm'), [
    '#!/usr/bin/env bash',
    'printf "npm %s\\n" "$*" >> "$FAKE_LOG"',
    'exit 0',
  ].join('\n'))
  writeExecutable(join(fakeBin, 'python-in-venv'), [
    '#!/usr/bin/env bash',
    'printf "venv-python %s\\n" "$*" >> "$FAKE_LOG"',
    'exit 0',
  ].join('\n'))
  writeExecutable(join(fakeBin, 'node'), [
    '#!/usr/bin/env bash',
    'printf "node %s\\n" "$*" >> "$FAKE_LOG"',
    'if [ "${FAKE_CANDIDATE_HEALTH_FAIL:-0}" = "1" ] && [[ "$1" == *deadbeef*/deploy/scripts/check_health.mjs ]]; then exit 1; fi',
    'exit 0',
  ].join('\n'))
  writeExecutable(join(fakeBin, 'python3'), [
    '#!/usr/bin/env bash',
    'printf "python3 %s\\n" "$*" >> "$FAKE_LOG"',
    'if [ "$1" = "-m" ] && [ "$2" = "venv" ]; then',
    '  mkdir -p "$3/bin"',
    '  cp "$FAKE_PYTHON" "$3/bin/python"',
    '  chmod +x "$3/bin/python"',
    'fi',
    'exit 0',
  ].join('\n'))
  writeExecutable(join(fakeBin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n')
  writeExecutable(join(fakeBin, 'rm'), [
    '#!/usr/bin/env bash',
    'printf "rm %s\\n" "$*" >> "$FAKE_LOG"',
    'if [ "${FAKE_FAIL_PREVIOUS_RM:-0}" = "1" ]; then',
    '  for argument in "$@"; do if [[ "$argument" == */.scripts-previous-* ]]; then exit 1; fi; done',
    'fi',
    'if [ "${FAKE_FAIL_STALE_RM:-0}" = "1" ]; then',
    '  for argument in "$@"; do if [[ "$argument" == */release-a ]]; then exit 1; fi; done',
    'fi',
    'exec /usr/bin/rm "$@"',
  ].join('\n'))

  const archiveResult = spawnSync(gitBash, [
    '--noprofile', '--norc', '-c', 'tar -czf "$FAKE_ARCHIVE" -C "$FAKE_SOURCE" .',
  ], {
    encoding: 'utf8',
    env: {
      ...process.env,
      FAKE_ARCHIVE: shellPath(archivePath),
      FAKE_SOURCE: shellPath(sourceDirectory),
      PATH: `${shellPath(fakeBin)}:/usr/bin:/bin`,
    },
  })
  if (archiveResult.status !== 0) throw new Error(archiveResult.stderr || archiveResult.stdout || 'Could not create fake release archive.')

  return {
    root,
    appDirectory,
    archivePath,
    commit,
    fakeBin,
    invocationId,
    logPath,
    oldRelease,
    stateDirectory,
    runRemote(overrides: Record<string, string> = {}, backupInvocation: string | null = invocationId, skipBackup = false) {
      const scriptPath = join(root, 'remote-release.sh')
      // Exercise the same failure/rollback branches without 120 fake command launches.
      writeFileSync(scriptPath, REMOTE_RELEASE_SCRIPT.replace('for attempt in $(seq 1 120); do', 'for attempt in 1; do'))
      const remoteArguments = [
        '--noprofile', '--norc', shellPath(scriptPath),
        shellPath(appDirectory), shellPath(archivePath), commit, '5', '0', skipBackup ? '1' : '0',
      ]
      if (backupInvocation !== null) remoteArguments.push(backupInvocation)
      const result = spawnSync(gitBash, [
        ...remoteArguments,
      ], {
        encoding: 'utf8',
        env: {
          ...process.env,
          FAKE_BACKUP_ID: invocationId,
          FAKE_LOG: shellPath(logPath),
          FAKE_STATE_DIR: shellPath(stateDirectory),
          FAKE_APP: shellPath(appDirectory),
          FAKE_PYTHON: shellPath(join(fakeBin, 'python-in-venv')),
          FAKE_PGREP_STATUS: options.pythonProcessActive ? '0' : '1',
          FAKE_CANDIDATE_HEALTH_FAIL: options.candidateHealthFails ? '1' : '0',
          FAKE_SUDO_SH_FAIL: '0',
          FAKE_FAIL_STALE_RM: '0',
          FAKE_FAIL_PREVIOUS_RM: '0',
          FAKE_FAIL_TIMER_START: '',
          FAKE_KEEP_TIMER_ACTIVE: '',
          PATH: `${shellPath(fakeBin)}:/usr/bin:/bin`,
          ...overrides,
        },
      })
      return result
    },
  }
}

describe('release plan', () => {
  it('accepts only non-secret SSH deployment options', () => {
    expect(parseReleaseArguments(['--host', 'deploy.example.test', '--user', 'wendingtai'])).toMatchObject({
      host: 'deploy.example.test',
      user: 'wendingtai',
      appDir: '/srv/wendingtai',
      installService: false,
      skipBackup: false,
    })
    expect(parseReleaseArguments([
      '--host', 'deploy.example.test', '--user', 'wendingtai', '--skip-backup',
    ])).toMatchObject({ skipBackup: true })
    expect(() => parseReleaseArguments(['--password', 'not-allowed'])).toThrow('Unknown release option')
  })

  it('keeps generated archives commit-bound and validates their identifier', () => {
    expect(remoteArchivePath('a1b2c3d')).toBe('/tmp/wendingtai-release-a1b2c3d.tar.gz')
    expect(() => remoteArchivePath('../invalid')).toThrow('Git object ID')
  })

  it('validates a prepared backup InvocationID and rejects skip-backup reuse', () => {
    expect(parseReleaseArguments([
      '--host', 'deploy.example.test', '--user', 'wendingtai',
      '--backup-invocation', '15cbb3429d744324b0346892a6941ca6',
    ])).toMatchObject({ backupInvocation: '15cbb3429d744324b0346892a6941ca6', skipBackup: false })
    expect(() => parseReleaseArguments([
      '--host', 'deploy.example.test', '--user', 'wendingtai', '--backup-invocation', 'abcd',
    ])).toThrow('32-character hexadecimal')
    expect(() => parseReleaseArguments([
      '--host', 'deploy.example.test', '--user', 'wendingtai', '--backup-invocation',
    ])).toThrow('32-character hexadecimal')
    expect(() => parseReleaseArguments([
      '--host', 'deploy.example.test', '--user', 'wendingtai',
      '--backup-invocation', '15cbb3429d744324b0346892a6941ca6', '--skip-backup',
    ])).toThrow('cannot be combined with --skip-backup')
  })

  it('backs up before switching and rolls back on an unhealthy candidate', () => {
    expect(REMOTE_RELEASE_SCRIPT.indexOf('systemctl start wendingtai-backup.service'))
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('mv -Tf "$next_link" "$app_dir/current"'))
    expect(REMOTE_RELEASE_SCRIPT).toContain('if [ "$skip_backup" != \'1\' ]; then')
    expect(REMOTE_RELEASE_SCRIPT).toContain('Health check failed. Previous release, scripts, and timers will be restored.')
    expect(REMOTE_RELEASE_SCRIPT).toContain('ln -s "$runtime_dir" "$release_dir/runtime"')
    expect(REMOTE_RELEASE_SCRIPT).toContain("-name 'release-*'")
    expect(REMOTE_RELEASE_SCRIPT).toContain('rm -rf -- "$candidate"')
    expect(REMOTE_RELEASE_SCRIPT).toContain('[ -L "$current_path" ]')
    expect(REMOTE_RELEASE_SCRIPT).toContain('wait_for_health()')
    expect(REMOTE_RELEASE_SCRIPT).toContain('for attempt in $(seq 1 120)')
    expect(REMOTE_RELEASE_SCRIPT).toContain(
      'sudo -n systemctl start wendingtai-backup.service </dev/null >/dev/null 2>&1',
    )
    expect(REMOTE_RELEASE_SCRIPT).toContain(
      'sudo -n systemctl start wendingtai.service </dev/null >/dev/null 2>&1',
    )
  })

  it('builds and installs the main venv before backing up and staging shared scripts', () => {
    expect(REMOTE_RELEASE_SCRIPT.indexOf('npm run build'))
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('systemctl start wendingtai-backup.service'))
    expect(REMOTE_RELEASE_SCRIPT.indexOf('systemctl start wendingtai-backup.service'))
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('sudo -n cp -a "$runtime_dir/scripts" "$snapshot_dir/runtime-scripts"'))
    expect(REMOTE_RELEASE_SCRIPT.indexOf('pip install --disable-pip-version-check'))
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('sudo -n cp -a "$runtime_dir/scripts" "$snapshot_dir/runtime-scripts"'))
    expect(REMOTE_RELEASE_SCRIPT.indexOf('sudo -n cp -a "$runtime_dir/scripts" "$snapshot_dir/runtime-scripts"'))
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('web_stop_started=1\nsudo -n systemctl stop wendingtai.service'))
    expect(REMOTE_RELEASE_SCRIPT.indexOf('web_stop_started=1\nsudo -n systemctl stop wendingtai.service'))
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('sudo -n mv -- "$runtime_dir/scripts" "$scripts_previous_dir"'))
  })

  it('keeps candidate scripts independent until the short site switch', () => {
    expect(REMOTE_RELEASE_SCRIPT).toContain('sudo -n cp -a "$release_dir/runtime/scripts" "$scripts_next_dir"')
    expect(REMOTE_RELEASE_SCRIPT).toContain('sudo -n mv -- "$scripts_next_dir" "$runtime_dir/scripts"')
    expect(REMOTE_RELEASE_SCRIPT).toContain('rm -rf -- "$release_dir/runtime"')
    expect(REMOTE_RELEASE_SCRIPT.indexOf('sudo -n mv -- "$scripts_next_dir" "$runtime_dir/scripts"'))
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('ln -s "$runtime_dir" "$release_dir/runtime"'))
  })

  it('reuses a prepared backup only after matching and checking its final systemd result', () => {
    const preparedBranch = REMOTE_RELEASE_SCRIPT.match(/if \[ -n "\$backup_invocation" \]; then([\s\S]*?)  else([\s\S]*?)  fi/)
    expect(preparedBranch).not.toBeNull()
    expect(preparedBranch?.[1]).toContain('if [ "$backup_id" != "$backup_invocation" ]')
    expect(preparedBranch?.[1]).not.toContain('systemctl start wendingtai-backup.service')
    expect(REMOTE_RELEASE_SCRIPT).toContain('completed_backup_id')
    expect(REMOTE_RELEASE_SCRIPT).toContain('backup_result')
    expect(REMOTE_RELEASE_SCRIPT).toContain('backup_status')
    expect(REMOTE_RELEASE_SCRIPT).toContain('The backup service InvocationID does not match --backup-invocation.')
  })

  it('pauses and restores only timer activation state, then fails closed on collector work', () => {
    expect(REMOTE_RELEASE_SCRIPT).toContain('read_timer_state wendingtai-daily-collection.timer')
    expect(REMOTE_RELEASE_SCRIPT).toContain('read_timer_state wendingtai-jiuyou-pool.timer')
    expect(REMOTE_RELEASE_SCRIPT).toContain('sudo -n systemctl stop wendingtai-daily-collection.timer')
    expect(REMOTE_RELEASE_SCRIPT).toContain('sudo -n systemctl stop wendingtai-jiuyou-pool.timer')
    expect(REMOTE_RELEASE_SCRIPT).toContain('check_collector_inactive wendingtai-daily-collection.service')
    expect(REMOTE_RELEASE_SCRIPT).toContain('check_collector_inactive wendingtai-jiuyou-pool.service')
    expect(REMOTE_RELEASE_SCRIPT).toContain('assert_collector_idle ||')
    expect(REMOTE_RELEASE_SCRIPT).toContain('The current release target changed during preparation; website was not stopped.')
    expect(REMOTE_RELEASE_SCRIPT).toContain('sudo -n sh -c')
    expect(REMOTE_RELEASE_SCRIPT).toContain('pgrep -u "$1" -f "$2"')
    expect(REMOTE_RELEASE_SCRIPT).toContain('website was not stopped.')
    expect(REMOTE_RELEASE_SCRIPT).not.toContain('systemctl disable wendingtai-daily-collection.timer')
    expect(REMOTE_RELEASE_SCRIPT).not.toContain('systemctl stop wendingtai-daily-collection.service')
    expect(REMOTE_RELEASE_SCRIPT).not.toContain('systemctl stop wendingtai-jiuyou-pool.service')
  })

  it('rolls back the complete shared scripts tree, current target, and timer states', () => {
    expect(REMOTE_RELEASE_SCRIPT).toContain('restore_shared_scripts()')
    expect(REMOTE_RELEASE_SCRIPT).toContain('sudo -n rm -rf -- "$runtime_dir/scripts"')
    expect(REMOTE_RELEASE_SCRIPT).toContain('sudo -n mv -- "$scripts_previous_dir" "$runtime_dir/scripts"')
    expect(REMOTE_RELEASE_SCRIPT).toContain('sudo -n cp -a "$snapshot_dir/runtime-scripts" "$runtime_dir/scripts"')
    expect(REMOTE_RELEASE_SCRIPT).toContain('restore_current()')
    expect(REMOTE_RELEASE_SCRIPT).toContain('restore_timers')
    expect(REMOTE_RELEASE_SCRIPT).toContain('timer_restore_failed=1')
    expect(REMOTE_RELEASE_SCRIPT).toContain('return "$timer_restore_failed"')
    expect(REMOTE_RELEASE_SCRIPT).toContain('[ "$rollback_current_target" = "$release_dir" ]')
    expect(REMOTE_RELEASE_SCRIPT.indexOf('[ "$rollback_current_target" = "$release_dir" ]'))
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('rm -rf -- "$release_dir"'))
    expect(REMOTE_RELEASE_SCRIPT.indexOf('release_activated=1'))
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('sudo -n rm -rf -- "$scripts_previous_dir"'))
    expect(REMOTE_RELEASE_SCRIPT).toContain('post-activation cleanup failed, so the live release was left untouched.')
    expect(REMOTE_RELEASE_SCRIPT).toContain('sudo -n systemctl stop wendingtai.service')
  })

  it('builds the standalone Node server before pruning all development dependencies', () => {
    expect(REMOTE_RELEASE_SCRIPT.indexOf('npm run build'))
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('npm prune --omit=dev'))
  })

  it('installs collector Python requirements into the persistent application venv before service changes', () => {
    expect(REMOTE_RELEASE_SCRIPT).toContain('python_venv="$app_dir/venv"')
    expect(REMOTE_RELEASE_SCRIPT).toContain('python3 -m venv "$python_venv"')
    expect(REMOTE_RELEASE_SCRIPT).toContain(
      '"$python_venv/bin/python" -m pip install --disable-pip-version-check --requirement "$release_dir/requirements.txt"',
    )
    expect(REMOTE_RELEASE_SCRIPT.indexOf('pip install --disable-pip-version-check'))
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('sudo -n cp -a "$runtime_dir/scripts" "$snapshot_dir/runtime-scripts"'))
  })

  it('installs and enables the versioned daily collection timer only on requested service installs', () => {
    expect(REMOTE_RELEASE_SCRIPT).toContain('wendingtai-backup.service')
    expect(REMOTE_RELEASE_SCRIPT).toContain('wendingtai-daily-collection.service')
    expect(REMOTE_RELEASE_SCRIPT).toContain('wendingtai-daily-collection.timer')
    expect(REMOTE_RELEASE_SCRIPT).toContain('wendingtai-jiuyou-pool.service')
    expect(REMOTE_RELEASE_SCRIPT).toContain('wendingtai-jiuyou-pool.timer')
    expect(REMOTE_RELEASE_SCRIPT).toContain(
      'install -m 0644 "$release_dir/deploy/systemd/wendingtai-backup.service" /etc/systemd/system/wendingtai-backup.service',
    )
    expect(REMOTE_RELEASE_SCRIPT.indexOf('install -m 0644 "$release_dir/deploy/systemd/wendingtai-backup.service"'))
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('systemctl start wendingtai-backup.service'))
    expect(REMOTE_RELEASE_SCRIPT).toContain('systemctl enable --now wendingtai-daily-collection.timer')
    expect(REMOTE_RELEASE_SCRIPT).not.toContain('systemctl enable --now wendingtai-jiuyou-pool.timer')
    expect(REMOTE_RELEASE_SCRIPT.indexOf('systemctl enable --now wendingtai-daily-collection.timer'))
      .toBeGreaterThan(REMOTE_RELEASE_SCRIPT.indexOf('if ! wait_for_health "$release_dir"; then'))
    expect(REMOTE_RELEASE_SCRIPT.indexOf('systemctl daemon-reload'))
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('systemctl enable --now wendingtai-daily-collection.timer'))
  })
})

const fakeShellAvailable = process.platform === 'win32'
  ? existsSync(gitBash) && existsSync(cygpath)
  : spawnSync(gitBash, ['--version'], { stdio: 'ignore' }).status === 0
const fakeRemoteDescribe = fakeShellAvailable ? describe : describe.skip
const supportsRealSymlinks = process.platform !== 'win32'

fakeRemoteDescribe('release script with local fake commands', () => {
  it('skips both database and code snapshots when no backup is explicitly requested', () => {
    const fixture = createFakeReleaseHarness()
    try {
      // Stop before any cutover so this regression also runs without Windows symlinks.
      const result = fixture.runRemote({ FAKE_FAIL_WEB_STOP: '1' }, null, true)
      expect(result.status).not.toBe(0)
      const commands = readFileSync(fixture.logPath, 'utf8')
      expect(commands).toContain('systemctl stop wendingtai.service')
      expect(commands).not.toContain('systemctl start wendingtai-backup.service')
      expect(existsSync(join(fixture.appDirectory, 'code-backups'))).toBe(false)
      expect(readFileSync(join(fixture.appDirectory, 'runtime', 'scripts', 'shared.py'), 'utf8')).toBe('old-version\n')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  }, 20000)

  it.skipIf(!supportsRealSymlinks)('reuses the exact prepared backup without starting a second backup unit', () => {
    const fixture = createFakeReleaseHarness({ currentSymlink: true })
    try {
      const result = fixture.runRemote()
      expect(result.status, result.stderr || result.stdout).toBe(0)
      const commandLog = readFileSync(fixture.logPath, 'utf8')
      expect(commandLog).not.toContain('systemctl start wendingtai-backup.service')
      expect(commandLog.indexOf('npm run build')).toBeLessThan(commandLog.indexOf('systemctl stop wendingtai.service'))
      expect(realpathSync(join(fixture.appDirectory, 'current'))).not.toBe(fixture.oldRelease)
      expect(readFileSync(join(fixture.appDirectory, 'runtime', 'scripts', 'new-only.py'), 'utf8')).toBe('new-script\n')
      expect(existsSync(join(fixture.appDirectory, 'runtime', 'scripts', 'old-only.py'))).toBe(false)
      expect(readdirSync(join(fixture.appDirectory, 'code-backups'))).toHaveLength(1)
      expect(readFileSync(join(fixture.stateDirectory, 'wendingtai-daily-collection.timer.ActiveState'), 'utf8')).toBe('active')
      expect(readFileSync(join(fixture.stateDirectory, 'wendingtai-jiuyou-pool.timer.ActiveState'), 'utf8')).toBe('inactive')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  })

  it.skipIf(!supportsRealSymlinks)('starts the standard backup when no prepared InvocationID is supplied', () => {
    const fixture = createFakeReleaseHarness()
    try {
      const result = fixture.runRemote({}, null)
      expect(result.status, result.stderr || result.stdout).toBe(0)
      expect(readFileSync(fixture.logPath, 'utf8')).toContain('systemctl start wendingtai-backup.service')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  })

  it('fails closed on a busy collector without stopping the website and restores timers', () => {
    const fixture = createFakeReleaseHarness({ dailyCollectorActive: true })
    try {
      const result = fixture.runRemote()
      expect(result.status).not.toBe(0)
      const commandLog = readFileSync(fixture.logPath, 'utf8')
      expect(commandLog).not.toContain('systemctl stop wendingtai.service')
      expect(readFileSync(join(fixture.stateDirectory, 'wendingtai-daily-collection.timer.ActiveState'), 'utf8')).toBe('active')
      expect(realpathSync(join(fixture.appDirectory, 'current'))).toBe(fixture.oldRelease)
      expect(readFileSync(join(fixture.appDirectory, 'runtime', 'scripts', 'shared.py'), 'utf8')).toBe('old-version\n')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  }, 20000)

  it('checks optional daily Supreme units and skips absent units on first deployment', () => {
    const fixture = createFakeReleaseHarness({ pythonProcessActive: true })
    try {
      fixture.runRemote()
      const commandLog = readFileSync(fixture.logPath, 'utf8')
      expect(commandLog).toContain('show --property=LoadState --value wendingtai-supreme-daily.timer')
      expect(commandLog).toContain('show --property=LoadState --value wendingtai-supreme-daily.service')
      expect(commandLog).not.toContain('systemctl stop wendingtai-supreme-daily.timer')
      expect(commandLog).not.toContain('systemctl start wendingtai-supreme-daily.timer')
      expect(commandLog).not.toContain('systemctl stop wendingtai-supreme-daily.service')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  }, 20000)

  it.each(['active', 'activating'])('blocks release during a %s daily Supreme computation without stopping it', (state) => {
    const fixture = createFakeReleaseHarness({ supremeTimerState: 'active', supremeServiceState: state })
    try {
      const result = fixture.runRemote()
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('Supreme daily workload is active or could not be checked.')
      const commandLog = readFileSync(fixture.logPath, 'utf8')
      expect(commandLog).not.toContain('systemctl stop wendingtai.service')
      expect(commandLog).not.toContain('systemctl stop wendingtai-supreme-daily.service')
      expect(readFileSync(join(fixture.stateDirectory, 'wendingtai-supreme-daily.timer.ActiveState'), 'utf8')).toBe('active')
      expect(realpathSync(join(fixture.appDirectory, 'current'))).toBe(fixture.oldRelease)
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  }, 20000)

  it('verifies an existing Supreme timer stopped before preparing the switch', () => {
    const fixture = createFakeReleaseHarness({ supremeTimerState: 'active', supremeServiceState: 'inactive' })
    try {
      const result = fixture.runRemote({ FAKE_KEEP_TIMER_ACTIVE: 'wendingtai-supreme-daily.timer' })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('Could not confirm that the Supreme daily timer is stopped.')
      expect(readFileSync(fixture.logPath, 'utf8')).not.toContain('systemctl stop wendingtai.service')
      expect(readFileSync(join(fixture.stateDirectory, 'wendingtai-supreme-daily.timer.ActiveState'), 'utf8')).toBe('active')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  }, 20000)

  it.each(['timer', 'service'])('fails closed when the optional Supreme %s load state is unknown', (kind) => {
    const fixture = createFakeReleaseHarness()
    try {
      writeState(fixture.stateDirectory, `wendingtai-supreme-daily.${kind}`, 'LoadState', 'error')
      const result = fixture.runRemote()
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('Cannot safely determine load state')
      expect(readFileSync(fixture.logPath, 'utf8')).not.toContain('systemctl stop wendingtai.service')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  }, 20000)

  it.each(['active', 'inactive'])('restores the original %s Supreme timer after successful activation', (state) => {
    const fixture = createFakeReleaseHarness({ supremeTimerState: state, supremeServiceState: 'inactive' })
    try {
      const result = fixture.runRemote()
      expect(result.status, result.stderr || result.stdout).toBe(0)
      const commandLog = readFileSync(fixture.logPath, 'utf8')
      expect(commandLog).toContain('systemctl stop wendingtai-supreme-daily.timer')
      expect(commandLog.match(/show --property=ActiveState --value wendingtai-supreme-daily.service/g)).toHaveLength(2)
      expect(commandLog).not.toContain('systemctl start wendingtai-supreme-daily.service')
      expect(readFileSync(join(fixture.stateDirectory, 'wendingtai-supreme-daily.timer.ActiveState'), 'utf8')).toBe(state)
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  }, 20000)

  it.each(['active', 'inactive'])('restores the original %s Supreme timer after candidate health failure', (state) => {
    const fixture = createFakeReleaseHarness({ candidateHealthFails: true, supremeTimerState: state, supremeServiceState: 'failed' })
    try {
      const result = fixture.runRemote()
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('Health check failed.')
      expect(readFileSync(join(fixture.stateDirectory, 'wendingtai-supreme-daily.timer.ActiveState'), 'utf8')).toBe(state)
      const commandLog = readFileSync(fixture.logPath, 'utf8')
      expect(commandLog).toContain('systemctl stop wendingtai-supreme-daily.timer')
      expect(commandLog).not.toContain('systemctl stop wendingtai-supreme-daily.service')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  }, 20000)

  it('fails closed on a service-user Python process without killing it or stopping the website', () => {
    const fixture = createFakeReleaseHarness({ pythonProcessActive: true })
    try {
      const result = fixture.runRemote()
      expect(result.status).not.toBe(0)
      const commandLog = readFileSync(fixture.logPath, 'utf8')
      expect(commandLog).toContain('pgrep -u wendingtai')
      expect(commandLog).not.toContain('systemctl stop wendingtai.service')
      expect(commandLog).not.toContain('pkill')
      expect(realpathSync(join(fixture.appDirectory, 'current'))).toBe(fixture.oldRelease)
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  }, 20000)

  it('fails closed when sudo cannot run the service-user process check', () => {
    const fixture = createFakeReleaseHarness()
    try {
      const result = fixture.runRemote({ FAKE_SUDO_SH_FAIL: '1' })
      expect(result.status).not.toBe(0)
      const commandLog = readFileSync(fixture.logPath, 'utf8')
      expect(commandLog).not.toContain('systemctl stop wendingtai.service')
      expect(realpathSync(join(fixture.appDirectory, 'current'))).toBe(fixture.oldRelease)
      expect(readFileSync(join(fixture.appDirectory, 'runtime', 'scripts', 'shared.py'), 'utf8')).toBe('old-version\n')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  }, 20000)

  it.skipIf(!supportsRealSymlinks)('reports daily timer restoration failure without silently treating it as success', () => {
    const fixture = createFakeReleaseHarness({ jiuyouTimerActive: true })
    try {
      const result = fixture.runRemote({ FAKE_FAIL_TIMER_START: 'wendingtai-daily-collection.timer' })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('Rollback could not restore one or more collection timer states.')
      expect(realpathSync(join(fixture.appDirectory, 'current'))).toBe(fixture.oldRelease)
      expect(readFileSync(join(fixture.appDirectory, 'runtime', 'scripts', 'shared.py'), 'utf8')).toBe('old-version\n')
      expect(readFileSync(fixture.logPath, 'utf8')).toContain('systemctl start wendingtai-jiuyou-pool.timer')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  }, 20000)

  it.skipIf(!supportsRealSymlinks)('reports Jiuyou timer restoration failure independently', () => {
    const fixture = createFakeReleaseHarness({ jiuyouTimerActive: true })
    try {
      const result = fixture.runRemote({ FAKE_FAIL_TIMER_START: 'wendingtai-jiuyou-pool.timer' })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('Rollback could not restore one or more collection timer states.')
      expect(realpathSync(join(fixture.appDirectory, 'current'))).toBe(fixture.oldRelease)
      expect(readFileSync(join(fixture.stateDirectory, 'wendingtai-daily-collection.timer.ActiveState'), 'utf8')).toBe('active')
      expect(readFileSync(fixture.logPath, 'utf8')).toContain('systemctl start wendingtai-jiuyou-pool.timer')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  }, 20000)

  it.skipIf(!supportsRealSymlinks)('restores every old script on a candidate health failure and preserves the rollback snapshot', () => {
    const fixture = createFakeReleaseHarness({ candidateHealthFails: true, currentSymlink: true })
    try {
      const result = fixture.runRemote()
      expect(result.status).not.toBe(0)
      expect(realpathSync(join(fixture.appDirectory, 'current'))).toBe(fixture.oldRelease)
      expect(readFileSync(join(fixture.appDirectory, 'runtime', 'scripts', 'old-only.py'), 'utf8')).toBe('old-script\n')
      expect(readFileSync(join(fixture.appDirectory, 'runtime', 'scripts', 'shared.py'), 'utf8')).toBe('old-version\n')
      expect(existsSync(join(fixture.appDirectory, 'runtime', 'scripts', 'new-only.py'))).toBe(false)
      const snapshots = join(fixture.appDirectory, 'code-backups')
      const releaseSnapshots = existsSync(snapshots) ? readdirSync(snapshots) : []
      expect(releaseSnapshots).toHaveLength(1)
      expect(readFileSync(join(snapshots, releaseSnapshots[0], 'runtime-scripts', 'old-only.py'), 'utf8')).toBe('old-script\n')
      expect(readFileSync(join(fixture.stateDirectory, 'wendingtai-daily-collection.timer.ActiveState'), 'utf8')).toBe('active')
      expect(readFileSync(join(fixture.stateDirectory, 'wendingtai-jiuyou-pool.timer.ActiveState'), 'utf8')).toBe('inactive')
      const commandLog = readFileSync(fixture.logPath, 'utf8')
      expect(commandLog).toContain('systemctl stop wendingtai.service')
      expect(commandLog).toContain('systemctl start wendingtai.service')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  })

  it.skipIf(!supportsRealSymlinks)('keeps the healthy symlink release when previous scripts cleanup fails', () => {
    const fixture = createFakeReleaseHarness({ currentSymlink: true })
    try {
      const result = fixture.runRemote({ FAKE_FAIL_PREVIOUS_RM: '1' })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('post-activation cleanup failed')
      expect(realpathSync(join(fixture.appDirectory, 'current'))).not.toBe(fixture.oldRelease)
      expect(readFileSync(join(fixture.appDirectory, 'runtime', 'scripts', 'shared.py'), 'utf8')).toBe('new-version\n')
      expect(readFileSync(fixture.logPath, 'utf8').match(/systemctl stop wendingtai\.service/g)).toHaveLength(1)
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  })

  it.skipIf(!supportsRealSymlinks)('does not roll back or stop the healthy release after activation cleanup fails', () => {
    const fixture = createFakeReleaseHarness()
    try {
      for (const releaseName of ['release-a', 'release-b', 'release-c', 'release-d', 'release-e', 'release-f']) {
        mkdirSync(join(fixture.appDirectory, 'releases', releaseName))
      }
      const result = fixture.runRemote({ FAKE_FAIL_STALE_RM: '1' })
      expect(result.status).not.toBe(0)
      expect(realpathSync(join(fixture.appDirectory, 'current'))).not.toBe(fixture.oldRelease)
      expect(readFileSync(join(fixture.appDirectory, 'runtime', 'scripts', 'shared.py'), 'utf8')).toBe('new-version\n')
      const commandLog = readFileSync(fixture.logPath, 'utf8')
      expect(commandLog.split('systemctl stop wendingtai.service').length - 1).toBe(1)
      expect(readFileSync(join(fixture.stateDirectory, 'wendingtai.service.ActiveState'), 'utf8')).toBe('active')
      expect(readFileSync(join(fixture.stateDirectory, 'wendingtai-daily-collection.timer.ActiveState'), 'utf8')).toBe('active')
      expect(readFileSync(join(fixture.stateDirectory, 'wendingtai-jiuyou-pool.timer.ActiveState'), 'utf8')).toBe('inactive')
    } finally {
      rmSync(fixture.root, { recursive: true, force: true })
    }
  })
})
