import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AdminUserPanel } from './AdminUserPanel'

describe('AdminUserPanel', () => {
  it('renders searchable account filters and real management actions', () => {
    const html = renderToStaticMarkup(<AdminUserPanel />)

    expect(html).toContain('账号管理')
    expect(html).toContain('用户名、角色名、角色 ID、妖盟')
    expect(html).toContain('按权限筛选')
    expect(html).toContain('按状态筛选')
    expect(html).toContain('查询')
  })

  it('includes mini binding state and cooldown recovery controls', () => {
    const source = readFileSync(fileURLToPath(new URL('./AdminUserPanel.tsx', import.meta.url)), 'utf8')
    const endpoints = readFileSync(fileURLToPath(new URL('../api/endpoints.ts', import.meta.url)), 'utf8')
    expect(source).toContain('clearAdminMiniBindingCooldown')
    expect(source).toContain('miniRebindAvailableAt')
    expect(source).toContain('解除换绑冷却')
    expect(endpoints).toContain('/mini-binding-cooldown')
  })
})
