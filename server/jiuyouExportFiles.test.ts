import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { readJiuyouExportFile, safeJiuyouExportRelativePath } from './jiuyouExportFiles.js'

const id = '9f3d1f4e-2c9d-4a9e-93d5-f3d1b8c1c2aa'
const name = `问鼎台-九幽分组-2026-10-第4周-第1战区决赛-${id}.json`
it('accepts matching capture month/week paths and rejects escapes or mismatched metadata', () => {
  expect(safeJiuyouExportRelativePath(`2026-10/week4/${name}`)).toBe(`2026-10/week4/${name}`)
  for (const value of [`../${name}`, `2026-10\\week4\\${name}`, `2026-10/week3/${name}`, `C:/${name}`, '2026-13/week4/x.json']) {
    expect(safeJiuyouExportRelativePath(value)).toBeNull()
  }
})
it('reads nested packages and remains compatible with UUID legacy exports', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'jiuyou-exports-'))
  try {
    await mkdir(path.join(root, '2026-10/week4'), { recursive: true })
    await writeFile(path.join(root, '2026-10/week4', name), '{"nested":true}')
    expect((await readJiuyouExportFile(root, id, { exportRelativePath: `2026-10/week4/${name}` })).toString()).toBe('{"nested":true}')
    await writeFile(path.join(root, `${id}.json`), '{"legacy":true}')
    expect((await readJiuyouExportFile(root, id, {})).toString()).toBe('{"legacy":true}')
    await expect(readJiuyouExportFile(root, id, { exportRelativePath: '../outside.json' })).rejects.toThrow()
  } finally { await rm(root, { recursive: true, force: true }) }
})
