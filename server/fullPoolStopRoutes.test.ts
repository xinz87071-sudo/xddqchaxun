import fs from 'node:fs'
import { expect, it } from 'vitest'

const source = fs.readFileSync(new URL('./application.ts', import.meta.url), 'utf8')
it('uses owned child controls and stop files for both batch collectors behind the admin boundary', () => {
  for (const kind of ['Union', 'Member']) {
    const block = source.split(`function startFull${kind}UpdateJob(`)[1].split(/\n(?:async )?function /)[0]
    expect(block).toContain("'--stop-file', fullPoolControl.stopFile(jobId)")
    expect(block).toContain("detached: process.platform !== 'win32'")
    expect(block).toContain(`fullPoolControl.track('${kind.toLowerCase()}'`)
    expect(block).not.toContain('activeManualRatingJobId')
  }
  expect(source).toContain('return spawn(command, args, options)')
  expect(source.indexOf("pathname.startsWith('/local-admin') && (!browserAdmin")).toBeLessThan(source.indexOf('const fullPoolStopMatch'))
  expect(source).toContain("fullPoolControl.project('member'")
  expect(source).toContain("fullPoolControl.project('union'")
})
