import fs from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isCollectionLockHeld } from './collectionActivity.ts'

afterEach(() => vi.restoreAllMocks())

describe('non-invasive collection lock observation', () => {
  function fixture(lines: string) {
    vi.spyOn(fs, 'stat').mockResolvedValue({ dev: 0x801n, ino: 12345n } as Awaited<ReturnType<typeof fs.stat>>)
    vi.spyOn(fs, 'readFile').mockResolvedValue(lines)
  }

  it('detects only the matching active exclusive flock without acquiring or writing it', async () => {
    fixture('12: FLOCK ADVISORY WRITE 123 08:01:12345 0 EOF\n')
    expect(await isCollectionLockHeld('fixture.lock', 'linux')).toBe(true)
    expect(fs.readFile).toHaveBeenCalledWith('/proc/locks', 'utf8')
  })

  it.each([
    '12: FLOCK ADVISORY WRITE 123 08:02:12345 0 EOF',
    '12: FLOCK ADVISORY WRITE 123 08:01:54321 0 EOF',
    '12: POSIX ADVISORY WRITE 123 08:01:12345 0 EOF',
    '12: FLOCK ADVISORY READ 123 08:01:12345 0 EOF',
    '12: -> FLOCK ADVISORY WRITE 123 08:01:12345 0 EOF',
  ])('ignores unrelated or waiting locks: %s', async (line) => {
    fixture(line)
    expect(await isCollectionLockHeld('fixture.lock', 'linux')).toBe(false)
  })

  it('does not read proc on Windows and tolerates missing optional locks', async () => {
    const stat = vi.spyOn(fs, 'stat').mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }))
    expect(await isCollectionLockHeld('fixture.lock', 'win32')).toBe(false)
    expect(stat).not.toHaveBeenCalled()
    expect(await isCollectionLockHeld('fixture.lock', 'linux')).toBe(false)
  })
})
