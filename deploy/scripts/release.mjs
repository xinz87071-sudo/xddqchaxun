#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseReleaseArguments, REMOTE_RELEASE_SCRIPT, remoteArchivePath } from './releasePlan.mjs'

const USAGE = `Usage: node deploy/scripts/release.mjs --host <host> --user <user> [options]

Options:
  --app-dir <path>       Remote application root (default: /srv/wendingtai)
  --install-service      Install the versioned systemd unit before restart
  --skip-backup          Explicitly skip pre-switch SQLite and code snapshots
  --backup-invocation <32-hex>
                         Reuse this exact systemd backup InvocationID; it must finish successfully
                         before switching. This does not skip the SQLite backup.
  --keep-releases <n>    Recorded retention target, from 2 to 20 (default: 5)
  --dry-run              Validate Git state and print the release plan only

SSH authentication must use a trusted host key and SSH key/agent. The script does not
accept passwords, API tokens, cookies, or login material as arguments.`

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: options.input == null ? 'pipe' : ['pipe', 'pipe', 'pipe'],
    input: options.input,
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || `exit ${result.status}`).trim()
    throw new Error(`${command} failed: ${detail}`)
  }
  return (result.stdout || '').trim()
}

function gitOutput(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim()
}

function assertReadyToRelease() {
  if (gitOutput('status', '--porcelain')) {
    throw new Error('Working tree is not clean. Commit or stash local changes before a release.')
  }
  run('git', ['diff', '--check'])
  const commit = gitOutput('rev-parse', 'HEAD')
  const upstream = gitOutput('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}')
  const unpublished = gitOutput('log', '--format=%H', `${upstream}..HEAD`)
  if (unpublished) throw new Error(`HEAD is not pushed to ${upstream}. Push it before release.`)
  return { commit, upstream }
}

function main() {
  const options = parseReleaseArguments(process.argv.slice(2))
  if ('help' in options) {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  const { commit, upstream } = assertReadyToRelease()
  const archivePath = remoteArchivePath(commit)
  const target = `${options.user}@${options.host}`
  const plan = {
    target,
    appDir: options.appDir,
    commit,
    upstream,
    archivePath,
    installService: options.installService,
    skipBackup: options.skipBackup,
    backupInvocation: options.backupInvocation,
    keepReleases: options.keepReleases,
  }

  if (options.dryRun) {
    process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`)
    return
  }

  const temporaryDirectory = mkdtempSync(join(tmpdir(), 'wendingtai-release-'))
  const localArchive = join(temporaryDirectory, 'release.tar.gz')
  try {
    run('git', ['archive', '--format=tar.gz', '--output', localArchive, commit])
    const sshOptions = [
      '-o', 'BatchMode=yes',
      '-o', 'StrictHostKeyChecking=yes',
      '-o', 'RequestTTY=no',
      '-o', 'ConnectTimeout=20',
      '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=4',
    ]
    run('ssh', [...sshOptions, target, 'true'])
    run('scp', [...sshOptions, localArchive, `${target}:${archivePath}`])
    const output = run('ssh', [
      ...sshOptions,
      target,
      'bash', '-s', '--', options.appDir, archivePath, commit,
      String(options.keepReleases), options.installService ? '1' : '0',
      options.skipBackup ? '1' : '0',
      options.backupInvocation,
    ], { input: REMOTE_RELEASE_SCRIPT })
    process.stdout.write(`${output}\n`)
  } finally {
    rmSync(temporaryDirectory, { recursive: true, force: true })
  }
}

try {
  main()
} catch (error) {
  process.stderr.write(`Wendingtai release aborted: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
