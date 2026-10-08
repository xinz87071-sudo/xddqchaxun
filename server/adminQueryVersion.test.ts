import { mkdtemp, mkdir, rm, stat, unlink, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readAdminQueryVersion } from './adminQueryVersion.ts'

const roots: string[] = []

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'wendingtai-admin-query-version-'))
  roots.push(root)
  const dbPath = path.join(root, 'history.sqlite3')
  const filePath = path.join(root, 'configuration.json')
  const jobsDirectory = path.join(root, 'collection_jobs')
  await mkdir(jobsDirectory)
  await writeFile(dbPath, 'database-one')
  await writeFile(filePath, '{"setting":"one"}')
  return { root, dbPath, filePath, jobsDirectory }
}

async function setTimes(filePath: string, time: string) {
  const date = new Date(time)
  await utimes(filePath, date, date)
}

afterEach(async () => {
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true })
})

describe('readAdminQueryVersion', () => {
  it('returns a stable opaque SHA-256 key for unchanged inputs', async () => {
    const { dbPath, filePath, jobsDirectory } = await fixture()
    const input = {
      dbPath,
      files: [filePath],
      jsonDirectories: [jobsDirectory],
      context: ['day=2026-10-08', 'month=2026-10', 'excluded=targets-v1'],
    }

    const first = await readAdminQueryVersion(input)
    const second = await readAdminQueryVersion(input)

    expect(first).toMatch(/^[a-f0-9]{64}$/)
    expect(second).toBe(first)
    expect(first).not.toContain(dbPath)
    expect(first).not.toContain('targets-v1')
  })

  it('changes for database and non-empty WAL metadata while ignoring empty WAL and SHM', async () => {
    const { dbPath } = await fixture()
    await setTimes(dbPath, '2001-01-01T00:00:00.000Z')
    const walPath = `${dbPath}-wal`
    const shmPath = `${dbPath}-shm`
    const input = { dbPath }
    const baseline = await readAdminQueryVersion(input)

    await writeFile(walPath, '')
    expect(await readAdminQueryVersion(input)).toBe(baseline)
    await writeFile(shmPath, 'shm-one')
    expect(await readAdminQueryVersion(input)).toBe(baseline)
    await writeFile(shmPath, 'shm-two')
    expect(await readAdminQueryVersion(input)).toBe(baseline)

    await writeFile(walPath, 'wal-one')
    const walCreated = await readAdminQueryVersion(input)
    expect(walCreated).not.toBe(baseline)
    await writeFile(walPath, 'wal-two')
    await setTimes(walPath, '2001-01-02T00:00:00.000Z')
    expect(await readAdminQueryVersion(input)).not.toBe(walCreated)
    await unlink(walPath)
    expect(await readAdminQueryVersion(input)).toBe(baseline)

    const databaseBefore = await stat(dbPath, { bigint: true })
    await writeFile(dbPath, 'database-two')
    await setTimes(dbPath, '2001-01-03T00:00:00.000Z')
    const databaseAfter = await stat(dbPath, { bigint: true })
    expect(databaseAfter.size).toBe(databaseBefore.size)
    expect(databaseAfter.mtimeNs).not.toBe(databaseBefore.mtimeNs)
    expect(await readAdminQueryVersion(input)).not.toBe(baseline)
  })

  it('tracks listed-file create, same-size modification, and deletion by metadata', async () => {
    const { dbPath, filePath } = await fixture()
    await unlink(filePath)
    const input = { dbPath, files: [filePath] }
    const missing = await readAdminQueryVersion(input)

    await writeFile(filePath, '{"setting":"one"}')
    await setTimes(filePath, '2001-02-01T00:00:00.000Z')
    const created = await readAdminQueryVersion(input)
    expect(created).not.toBe(missing)
    const metadataBefore = await stat(filePath, { bigint: true })

    await writeFile(filePath, '{"setting":"two"}')
    await setTimes(filePath, '2001-02-01T00:00:00.000Z')
    const metadataWithNewContent = await stat(filePath, { bigint: true })
    expect(metadataWithNewContent.size).toBe(metadataBefore.size)
    expect(metadataWithNewContent.mtimeNs).toBe(metadataBefore.mtimeNs)
    expect(metadataWithNewContent.ino).toBe(metadataBefore.ino)
    expect(await readAdminQueryVersion(input)).toBe(created)

    await setTimes(filePath, '2001-02-02T00:00:00.000Z')
    const metadataAfter = await stat(filePath, { bigint: true })
    expect(metadataAfter.size).toBe(metadataBefore.size)
    expect(metadataAfter.mtimeNs).not.toBe(metadataBefore.mtimeNs)
    const modified = await readAdminQueryVersion(input)
    expect(modified).not.toBe(created)

    await unlink(filePath)
    expect(await readAdminQueryVersion(input)).toBe(missing)
  })

  it('tracks only direct JSON files in a job directory as they are created, changed, and deleted', async () => {
    const { dbPath, jobsDirectory } = await fixture()
    const input = { dbPath, jsonDirectories: [jobsDirectory] }
    const empty = await readAdminQueryVersion(input)
    const jobPath = path.join(jobsDirectory, 'job-1.json')

    await writeFile(path.join(jobsDirectory, 'ignored.txt'), 'not-json')
    await mkdir(path.join(jobsDirectory, 'nested'))
    await writeFile(path.join(jobsDirectory, 'nested', 'nested.json'), '{"ignored":true}')
    expect(await readAdminQueryVersion(input)).toBe(empty)

    await writeFile(jobPath, '{"job":"one"}')
    const created = await readAdminQueryVersion(input)
    expect(created).not.toBe(empty)
    await writeFile(jobPath, '{"job":"two"}')
    await setTimes(jobPath, '2001-03-02T00:00:00.000Z')
    const modified = await readAdminQueryVersion(input)
    expect(modified).not.toBe(created)
    await unlink(jobPath)
    expect(await readAdminQueryVersion(input)).toBe(empty)
  })

  it('changes when caller context changes without changing the files', async () => {
    const { dbPath } = await fixture()
    const yesterday = await readAdminQueryVersion({ dbPath, context: ['day=2026-10-07'] })
    const today = await readAdminQueryVersion({ dbPath, context: ['day=2026-10-08'] })

    expect(today).not.toBe(yesterday)
  })

  it('rethrows I/O failures as a fixed message without leaking paths', async () => {
    const { dbPath, root } = await fixture()
    const invalidPath = `${root}${path.sep}invalid\0.json`
    let caught: unknown
    try {
      await readAdminQueryVersion({ dbPath, files: [invalidPath] })
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(Error)
    expect((caught as Error).message).toBe('Unable to compute admin query version')
    expect((caught as Error).message).not.toContain(root)
  })
})
