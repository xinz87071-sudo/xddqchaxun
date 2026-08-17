import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./AdminGuildAccountPanel.tsx', import.meta.url)), 'utf8')

describe('AdminGuildAccountPanel', () => {
  it('supports catalog selection with account and password while retaining manual entry', () => {
    expect(source).toContain('fetchAdminCrossRegionOptions')
    expect(source).toContain('saveCatalogCrossRegionCredential')
    expect(source).toContain('选择已有跨服')
    expect(source).toContain('筛选跨服')
    expect(source).toContain('region.mountainRange')
    expect(source).toContain('跨服、山头或服段')
    expect(source).toContain('手动录入')
    expect(source).toContain("accountImportMode === 'manual'")
    expect(source).toContain('admin-account-catalog-error')
    expect(source).toContain('暂无可用跨服')
    expect(source).toContain('采集编号：')
    expect(source).toContain('{account.id}')
  })

  it('keeps rating accounts and all login-material states in the shared account pool', () => {
    expect(source).toContain('当前 MuMu 获取 JSON')
    expect(source).toContain('登录 JSON 采集')
    expect(source).toContain('最近采集失败原因')
    expect(source).toContain('评级账号')
    expect(source).toContain('登录 JSON 可用')
    expect(source).toContain('登录 JSON 不可用')
  })
})
