import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

describe('deployment file formats and permissions', () => {
  it('keeps shell scripts LF-only in release archives', () => {
    const attributes = fs.readFileSync(path.join(projectRoot, '.gitattributes'), 'utf8')
    expect(attributes).toContain('*.sh text eol=lf')
  })

  it('allows read-only SQLite connections to maintain WAL shared memory', () => {
    const service = fs.readFileSync(
      path.join(projectRoot, 'deploy/systemd/wendingtai-backup.service'),
      'utf8',
    )
    expect(service).toContain(
      'ReadWritePaths=/srv/wendingtai/runtime/data /srv/wendingtai/runtime/backups',
    )
    expect(service).not.toContain('BindReadOnlyPaths=/srv/wendingtai/runtime/data')
  })

  it('runs daily collectors through the persistent Python dependency environment', () => {
    const service = fs.readFileSync(
      path.join(projectRoot, 'deploy/systemd/wendingtai-daily-collection.service'),
      'utf8',
    )
    expect(service).toContain('Environment=XDDQ_PYTHON=/srv/wendingtai/venv/bin/python')
  })

  it('runs the web service read-only Python queries through the same dependency environment', () => {
    const service = fs.readFileSync(
      path.join(projectRoot, 'deploy/systemd/wendingtai.service'),
      'utf8',
    )
    expect(service).toContain('Environment=XDDQ_PYTHON=/srv/wendingtai/venv/bin/python')
  })
})
