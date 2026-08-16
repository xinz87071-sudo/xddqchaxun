import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./JiuyouGuildPage.tsx', import.meta.url)), 'utf8')

describe('JiuyouGuildPage', () => {
  it('renders an activity snapshot without member, export, or rating controls', () => {
    expect(source).toContain('fetchJiuyouGuildSnapshot')
    expect(source).toContain('九幽活动快照')
    expect(source).toContain('返回九幽')
    expect(source).not.toContain('成员列表')
    expect(source).not.toContain('导出')
    expect(source).not.toContain('评级')
  })
})
