import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CURRENT_APP_VERSION, RELEASE_NOTES } from './releaseNotes'

describe('release notes', () => {
  it('keeps the 0.0.1 baseline and the current 0.0.7 release in version order', () => {
    expect(CURRENT_APP_VERSION).toBe('0.0.7')
    expect(RELEASE_NOTES.map((item) => item.version)).toEqual(['0.0.7', '0.0.6', '0.0.5', '0.0.4', '0.0.3', '0.0.2', '0.0.1'])
    expect(RELEASE_NOTES[0].changes).toContain('账号库采集在读取九幽基础分组前失败时，明确提示登录材料或游戏 WSS 会话未完成。')
  })

  it('matches the package version so the UI cannot drift from the release artifact', () => {
    const packageJson = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')) as { version: string }
    expect(packageJson.version).toBe(CURRENT_APP_VERSION)
  })
})
