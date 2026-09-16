import { describe, expect, it } from 'vitest'
import { parseReleaseArguments, REMOTE_RELEASE_SCRIPT, remoteArchivePath } from './releasePlan.mjs'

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

  it('backs up before switching and rolls back on an unhealthy candidate', () => {
    expect(REMOTE_RELEASE_SCRIPT.indexOf('systemctl start wendingtai-backup.service'))
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('mv -Tf "$next_link" "$app_dir/current"'))
    expect(REMOTE_RELEASE_SCRIPT).toContain('if [ "$skip_backup" != \'1\' ]; then')
    expect(REMOTE_RELEASE_SCRIPT).toContain('Health check failed. Previous release was restored.')
    expect(REMOTE_RELEASE_SCRIPT).toContain('ln -s "$runtime_dir" "$release_dir/runtime"')
    expect(REMOTE_RELEASE_SCRIPT).toContain("-name 'release-*'")
    expect(REMOTE_RELEASE_SCRIPT).toContain('rm -rf -- "$candidate"')
    expect(REMOTE_RELEASE_SCRIPT).toContain('[ -L "$current_path" ] && [ -e "$current_path" ]')
    expect(REMOTE_RELEASE_SCRIPT).toContain('ln -s "$legacy_dir" "$current_path"')
    expect(REMOTE_RELEASE_SCRIPT).toContain('wait_for_health()')
    expect(REMOTE_RELEASE_SCRIPT).toContain('for attempt in $(seq 1 120)')
    expect(REMOTE_RELEASE_SCRIPT).toContain(
      'sudo -n systemctl start wendingtai-backup.service </dev/null >/dev/null 2>&1',
    )
    expect(REMOTE_RELEASE_SCRIPT).toContain(
      'sudo -n systemctl restart wendingtai.service </dev/null >/dev/null 2>&1',
    )
  })

  it('syncs versioned runtime scripts into the persistent runtime before linking it', () => {
    expect(REMOTE_RELEASE_SCRIPT).toContain('sudo -n cp -a "$release_dir/runtime/scripts/." "$runtime_dir/scripts/"')
    expect(REMOTE_RELEASE_SCRIPT).toContain('rm -rf -- "$release_dir/runtime"')
    expect(REMOTE_RELEASE_SCRIPT.indexOf('sudo -n cp -a "$release_dir/runtime/scripts/." "$runtime_dir/scripts/"'))
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('ln -s "$runtime_dir" "$release_dir/runtime"'))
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
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('systemctl start wendingtai-backup.service'))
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
      .toBeGreaterThan(REMOTE_RELEASE_SCRIPT.indexOf('if ! wait_for_health; then'))
    expect(REMOTE_RELEASE_SCRIPT.indexOf('systemctl daemon-reload'))
      .toBeLessThan(REMOTE_RELEASE_SCRIPT.indexOf('systemctl enable --now wendingtai-daily-collection.timer'))
  })
})
