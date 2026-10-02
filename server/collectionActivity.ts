import fs from 'node:fs/promises'

/** Observe the existing flock without taking it or launching a competing job. */
export async function isCollectionLockHeld(file: string, platform: string = process.platform): Promise<boolean> {
  if (platform !== 'linux') return false
  try {
    const [stat, locks] = await Promise.all([fs.stat(file, { bigint: true }), fs.readFile('/proc/locks', 'utf8')])
    const major = ((stat.dev >> 8n) & 0xfffn) | ((stat.dev >> 32n) & 0xfffff000n)
    const minor = (stat.dev & 0xffn) | ((stat.dev >> 12n) & 0xffffff00n)
    return locks.split('\n').some((line) => {
      const fields = line.trim().split(/\s+/)
      if (fields[1] !== 'FLOCK' || fields[3] !== 'WRITE') return false
      const identity = fields[5]?.split(':')
      return identity?.length === 3 && BigInt('0x' + identity[0]) === major
        && BigInt('0x' + identity[1]) === minor && BigInt(identity[2]) === stat.ino
    })
  } catch { return false }
}
