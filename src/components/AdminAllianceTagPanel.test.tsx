import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(
  fileURLToPath(new URL('./AdminAllianceTagPanel.tsx', import.meta.url)),
  'utf8',
)
const endpointSource = fs.readFileSync(
  fileURLToPath(new URL('../api/endpoints.ts', import.meta.url)),
  'utf8',
)

describe('AdminAllianceTagPanel batch controls', () => {
  it('uses the shared range filter and native checkbox selection', () => {
    expect(source).toContain('MountainRangeFilter')
    expect(source).toContain('type="checkbox"')
    expect(source).toContain('allianceKey')
    expect(source).toContain('toggleAllianceSelection')
    expect(source).toContain('function changeQuery')
    expect(source).toContain('function changeRange')
    expect(source).toContain('联盟筛选')
    expect(source).toContain('allianceTagFilter')
  })

  it('offers full-filter selection, cancellation, counts, and batch commands', () => {
    expect(source).toContain('全选筛选结果')
    expect(source).toContain('取消选择')
    expect(source).toContain('已选择')
    expect(source).toContain('batchAllianceTags')
    expect(endpointSource).toContain("'/admin/alliance-tags/batch'")
  })

  it('handles a changed server-side selection snapshot explicitly', () => {
    expect(source).toContain('selection_changed')
    expect(source).toContain('筛选结果已变化，请重新选择')
    expect(source).toContain('setRows([])')
  })
})
