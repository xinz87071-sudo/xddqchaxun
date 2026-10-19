import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./CrossServersPage.tsx', import.meta.url)), 'utf8')
const styles = fs.readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8').replace(/\r\n/g, '\n')

describe('CrossServersPage loading copy', () => {
  it('retains completed cards and bounded background refresh without rendering a snapshot notice', () => {
    expect(source).toContain('setLoading(!receivedData.current)')
    expect(source).toContain('setRows(data.rows)')
    expect(source).not.toContain('最近完整快照')
    expect(source).not.toContain('跨服数据正在后台更新')
    expect(source).not.toContain('distribution-update-note')
    expect(source).toContain('if (!projection?.refreshing && !projection?.refreshFailed) return')
    expect(source).toContain('setReloadKey((key) => key + 1), 15_000')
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

  it('places merge-stage shortcuts below the mountain filter using complete catalog ranges', () => {
    expect(source.indexOf('<CrossMergeStageShortcuts')).toBeGreaterThan(source.indexOf('<MountainRangeFilter'))
    expect(source).toContain('setMergeRegions(data.mergeRegions ?? data.rows)')
    expect(source).toContain('buildCrossMergeStageSummaries(mergeRegions, mountains)')
    expect(source).toContain('selected={mergeTier}')
    expect(source).toContain('onSelect={selectMergeStage}')
  })

  it('selects the exact merge tier, resets conflicting filters, and jumps to results', () => {
    expect(source).toContain('setMergeTier(summary.tier)')
    expect(source).toContain('setRange({ minSid: summary.minSid, maxSid: summary.maxSid })')
    expect(source).toContain('setJumpRequest((request) => request + 1)')
    expect(source).toContain('listRef.current?.scrollIntoView')
    expect(source).toContain('listRef.current?.focus({ preventScroll: true })')
    expect(source).toContain('id="cross-region-list"')
    expect(source).toContain("params.set('merge', String(mergeTier))")
    expect(source).toContain('onChange={changeMountainRange}')
    expect(source).toContain("initialUrlRange.current ? data.mountains : savedCatalogRef.current")
  })

  it('keeps selected merge bounds current and reconciles history changes without replaying its own URL writes', () => {
    expect(source).toContain('mergeStageSummaries.find((stage) => stage.tier === mergeTier)')
    expect(source).toContain('if (summary?.minSid == null || summary.maxSid == null) setMergeTier(null)')
    expect(source).toContain('current.minSid === minSid && current.maxSid === maxSid')
    expect(source).toContain('if (appliedSearchRef.current === search) return')
    expect(source).toContain('appliedSearchRef.current = params.toString()')
  })
})
