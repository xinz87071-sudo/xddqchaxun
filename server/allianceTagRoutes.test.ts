import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = fs.readFileSync(path.join(root, 'server/application.ts'), 'utf8')

describe('administrator alliance tag routes', () => {
  it('shares server-side mountain filtering between GET and full-result batches', () => {
    expect(source).toContain("from './allianceTagAdmin.ts'")
    expect(source).toContain('normalizeAllianceTagFilter')
    expect(source).toContain('projectAllianceTagRows')
    expect(source).toContain('filterAllianceTagRows')
    expect(source).toContain('resolveAllianceTagBatchTargets')
    expect(source).toContain("tagName: requestUrl.searchParams.get('tag')")
    expect(source).toContain('mountains,')
  })

  it('registers the batch route before the compatible single-row route', () => {
    const batchRoute = source.indexOf("pathname === '/api/admin/alliance-tags/batch'")
    const singleRoute = source.indexOf("pathname === '/api/admin/alliance-tags' && req.method === 'POST'")
    expect(batchRoute).toBeGreaterThan(0)
    expect(batchRoute).toBeLessThan(singleRoute)
    expect(source).toContain('siteAuth.setAllianceTagsBatch')
    expect(source).toContain('siteAuth.clearAllianceTagsBatch')
  })

  it('audits one summary without serializing the complete target list', () => {
    expect(source).toContain("auditRequest(req, 'admin_alliance_tags_batch_changed'")
    expect(source).toContain('selectionMode,')
    expect(source).toContain('matched: result.matched')
    expect(source).toContain('changed: result.changed')
    expect(source).toContain('unchanged: result.unchanged')
    expect(source).not.toContain('targetIds: targets')
  })
})
