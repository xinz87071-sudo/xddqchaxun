import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./CrossServersPage.tsx', import.meta.url)), 'utf8')

describe('CrossServersPage loading copy', () => {
  it('uses user-facing loading text without exposing the storage source', () => {
    expect(source).toContain('<div className="distribution-empty">加载中…</div>')
    expect(source).not.toContain('正在读取本机采集的跨区数据')
  })

  it('renders large cross-region lists progressively without manual pagination', () => {
    expect(source).toContain('const INITIAL_REGION_BATCH = 48')
    expect(source).toContain('const REGION_BATCH_SIZE = 80')
    expect(source).toContain('requestIdleCallback')
    expect(source).toContain('rows.slice(0, visibleCount).map')
    expect(source).toContain('setVisibleCount((count) => Math.min(rows.length, count + REGION_BATCH_SIZE))')
  })
})
