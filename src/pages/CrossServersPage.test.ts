import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./CrossServersPage.tsx', import.meta.url)), 'utf8')
const styles = fs.readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8').replace(/\r\n/g, '\n')

describe('CrossServersPage loading copy', () => {
  it('retains completed cards during a bounded background refresh and clearly labels their as-of time', () => {
    expect(source).toContain('setLoading(!receivedData.current)')
    expect(source).toContain('setRows(data.rows)')
    expect(source).toContain('最近完整快照')
    expect(source).toContain('projection?.refreshing || projection?.refreshFailed')
    expect(source).toContain('setReloadKey((key) => key + 1), 15_000')
    expect(source).toContain("timeZone: 'Asia/Shanghai'")
    expect(styles).toContain('.distribution-update-note {')
  })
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

  it('uses a compact two-row alliance grid on mobile instead of clipping desktop columns', () => {
    expect(styles).toContain('grid-template-areas:')
    expect(styles).toContain('"rank name power"')
    expect(styles).toContain('"rank id server"')
    expect(styles).toContain('.main-cross-servers .distribution-table {\n    min-width: 0;')
  })

  it('keeps shareable distribution filters in the URL as well as local preferences', () => {
    expect(source).toContain('useSearchParams')
    expect(source).toContain("searchParams.get('q')")
    expect(source).toContain("searchParams.get('sid_min')")
    expect(source).toContain("searchParams.get('sid_max')")
    expect(source).toContain("searchParams.get('alliance')")
    expect(source).toContain('setSearchParams')
  })
})
