import { describe, expect, it } from 'vitest'
import config from './vite.config'

describe('Vite test discovery', () => {
  it('ignores protected local code backups', () => {
    const testConfig = config as { test?: { exclude?: string[] } }

    expect(testConfig.test?.exclude).toContain('**/.local-code-backups/**')
  })
})
