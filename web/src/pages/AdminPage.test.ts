import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const adminPageSource = fs.readFileSync(fileURLToPath(new URL('./AdminPage.tsx', import.meta.url)), 'utf8')

describe('AdminPage', () => {
  it('does not render retired account-entry and coverage modules', () => {
    expect(adminPageSource).not.toContain('已保存小号账号')
    expect(adminPageSource).not.toContain('新增跨服账号')
    expect(adminPageSource).not.toContain('已录入跨服账号')
    expect(adminPageSource).not.toContain('跨服数据概览')
  })
})
