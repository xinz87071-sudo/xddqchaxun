import { mkdtemp, mkdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { importJiuyouLocalPackage } from './jiuyou.ts'
import { buildJiuyouCaptureJsonExport } from './jiuyouCaptureExport.ts'

const id = 'a54d3d85-0724-4b93-b7b4-9248dbca67b2'
const at = '2026-10-03T04:00:00Z'
function originalPackage() {
  return { format: 'wendingtai-jiuyou-import', version: 1, exportedAt: at, capture: {
    eventMonth: '2026-10', weekIndex: 1, resultWeekIndex: 0, createdAt: at,
    zone: 1, half: 'upper', detectedZone: 1, detectedHalf: 'upper',
    primaryGameType: 2, primaryGroupId: 100001, hasSettledScores: false,
    groups: [100001, 100002].map((groupId, index) => ({ gameType: 2, groupId,
      groupLabel: `原分组${index}`, tier: 'divine', alliances: [{ seedRank: 1,
        unionId: String(9000000000000001n + BigInt(index)), name: `测试妖盟${index}`,
        leaderName: '测试盟主', power: '12345678901234567890', score: null as number | null, overallRank: null }] })),
  } }
}
function captureFixture() {
  return importJiuyouLocalPackage({ version: 1, captures: [] }, originalPackage(), { id }).capture
}
let directory: string, exportsRoot: string
beforeEach(async () => { directory = await mkdtemp(path.join(os.tmpdir(), 'jiuyou-capture-export-')); exportsRoot = path.join(directory, 'exports') })
afterEach(async () => { await rm(directory, { recursive: true, force: true }) })
async function putOriginal(payload: unknown, uuid = id) {
  const relative = `2026-10/week1/问鼎台-九幽分组-2026-10-第1周-第1战区上半区-${uuid}.json`
  const file = path.join(exportsRoot, relative)
  await mkdir(path.dirname(file), { recursive: true })
  const body = Buffer.from(`  ${JSON.stringify(payload, null, 3)}\r\n`)
  await writeFile(file, body)
  return { file, body }
}

describe('whole-capture Jiuyou JSON export', () => {
  it('downloads a validated matching original byte-for-byte, including all groups', async () => {
    const { file, body } = await putOriginal(originalPackage())
    const capture = captureFixture()
    capture.zone = 13 // Manual display corrections must not lose original provenance.
    capture.half = 'lower'
    const result = await buildJiuyouCaptureJsonExport(capture, { exportsRoot })
    expect(result.source).toBe('original')
    expect(result.body.equals(body)).toBe(true)
    expect(result.filename).toContain('2026-10-第1周-第13战区下半区-原始采集')
    expect(JSON.parse(result.body.toString()).capture.groups).toHaveLength(2)
    expect(await readFile(file)).toEqual(body)
  })

  it('exports all stored business data with an explicit fallback and no credentials or mutation', async () => {
    const capture = captureFixture()
    capture.accountId = 'private-account'
    capture.settlementAccountIds = ['other-private-account']
    capture.groups[0].factions = [{ label: '阵营甲', unionIds: [capture.groups[0].alliances[0].unionId], neutral: false }]
    Object.assign(capture, { token: 'secret-token', password: 'secret-password' })
    Object.assign(capture.groups[0].alliances[0], { finalRank: 1, weeklyPoints: 12, privateField: 'private-value' })
    const before = structuredClone(capture)
    const result = await buildJiuyouCaptureJsonExport(capture, { exportsRoot, now: at })
    const data = JSON.parse(result.body.toString())
    expect(result.source).toBe('stored')
    expect(result.filename).toContain('入库数据')
    expect(data).toMatchObject({ format: 'wendingtai-jiuyou-capture-export', source: 'stored', originalAvailable: false })
    expect(data.notice).toContain('原始采集文件未保留')
    expect(data.capture.groups).toHaveLength(2)
    expect(data.capture.groups[0].alliances[0]).toMatchObject({ unionId: '9000000000000001',
      power: '12345678901234567890', score: null, finalRank: 1, weeklyPoints: 12 })
    expect(data.capture.groups[0].factions).toEqual(capture.groups[0].factions)
    for (const text of ['private-account', 'secret-token', 'secret-password', 'private-value', 'settlementAccountIds']) {
      expect(result.body.toString()).not.toContain(text)
    }
    expect(capture).toEqual(before)
  })

  it('never calls a single-group subset an original for the whole card', async () => {
    const pkg = originalPackage(); pkg.capture.groups.pop()
    await putOriginal(pkg)
    expect((await buildJiuyouCaptureJsonExport(captureFixture(), { exportsRoot })).source).toBe('stored')
  })

  it('rejects a credential-bearing archive, invalid JSON and an unrelated period', async () => {
    await putOriginal({ ...originalPackage(), password: 'must-not-export' })
    expect((await buildJiuyouCaptureJsonExport(captureFixture(), { exportsRoot })).source).toBe('stored')
    await writeFile(path.join(exportsRoot, `${id}.json`), 'not JSON')
    const wrong = originalPackage(); wrong.capture.eventMonth = '2026-09'
    await putOriginal(wrong, 'd61c7551-834c-470b-abaf-b43411cdff32')
    const result = await buildJiuyouCaptureJsonExport(captureFixture(), { exportsRoot })
    expect(result.source).toBe('stored')
    expect(result.body.toString()).not.toContain('must-not-export')
  })

  it('does not mislabel a newer same-group package with different business rows as original', async () => {
    const olderMatching = await putOriginal(originalPackage())
    await utimes(olderMatching.file, new Date('2026-10-01'), new Date('2026-10-01'))
    const newerPackage = originalPackage()
    newerPackage.capture.groups[0].alliances[0].name = '新版原文件妖盟'
    const newerBody = Buffer.from(JSON.stringify(newerPackage))
    await writeFile(path.join(exportsRoot, `${id}.json`), newerBody)
    const result = await buildJiuyouCaptureJsonExport(captureFixture(), { exportsRoot })
    expect(result.source).toBe('original')
    expect(result.body).toEqual(olderMatching.body)
    expect(result.body).not.toEqual(newerBody)
  })

  it('reads a complete matching legacy UUID package byte-for-byte', async () => {
    await mkdir(exportsRoot, { recursive: true })
    const body = Buffer.from(`  ${JSON.stringify(originalPackage(), null, 3)}\r\n`)
    await writeFile(path.join(exportsRoot, `${id}.json`), body)
    const result = await buildJiuyouCaptureJsonExport(captureFixture(), { exportsRoot })
    expect(result.source).toBe('original')
    expect(result.body).toEqual(body)
  })

  it('does not pass through an archived stored-data export as an original package', async () => {
    const storedExport = await buildJiuyouCaptureJsonExport(captureFixture(), { exportsRoot })
    expect(storedExport.source).toBe('stored')
    await putOriginal(JSON.parse(storedExport.body.toString()))
    const result = await buildJiuyouCaptureJsonExport(captureFixture(), { exportsRoot })
    expect(result.source).toBe('stored')
    expect(JSON.parse(result.body.toString()).source).toBe('stored')
  })

  it.each([
    ['a different capture timestamp', (pkg: ReturnType<typeof originalPackage>) => {
      pkg.capture.createdAt = '2026-10-03T05:00:00Z'
    }],
    ['a replacement alliance in the same group', (pkg: ReturnType<typeof originalPackage>) => {
      pkg.capture.groups[0].alliances[0].unionId = '9000000000000009'
    }],
    ['a different alliance score', (pkg: ReturnType<typeof originalPackage>) => {
      pkg.capture.groups[0].alliances[0].score = 3
    }],
  ])('falls back to stored data for %s', async (_label, mutate) => {
    const pkg = originalPackage()
    mutate(pkg)
    await putOriginal(pkg)
    const result = await buildJiuyouCaptureJsonExport(captureFixture(), { exportsRoot })
    expect(result.source).toBe('stored')
  })

  it('falls back to stored data when only a same-group package with a different name exists', async () => {
    const pkg = originalPackage()
    pkg.capture.groups[0].alliances[0].name = '另一份采集的妖盟名'
    await putOriginal(pkg)
    expect((await buildJiuyouCaptureJsonExport(captureFixture(), { exportsRoot })).source).toBe('stored')
  })

  it('does not follow archive directory symlinks outside the export root', async () => {
    const outside = path.join(directory, 'outside')
    await mkdir(path.join(outside, 'week1'), { recursive: true })
    await mkdir(exportsRoot, { recursive: true })
    await symlink(outside, path.join(exportsRoot, '2026-10'), process.platform === 'win32' ? 'junction' : 'dir')
    await writeFile(path.join(outside, 'week1', `问鼎台-九幽分组-2026-10-第1周-第1战区上半区-${id}.json`), JSON.stringify(originalPackage()))
    expect((await buildJiuyouCaptureJsonExport(captureFixture(), { exportsRoot })).source).toBe('stored')
  })
})
