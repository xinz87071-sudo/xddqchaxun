import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'

const root = path.dirname(fileURLToPath(import.meta.url))

function read(relative: string) {
  return fs.readFileSync(path.join(root, relative), 'utf8').replace(/\r\n/g, '\n')
}

function miniService(relative: string) {
  const context: Record<string, unknown> = {
    module: { exports: {} }, exports: {},
    require: (name: string) => name === './format' ? miniService('services/format.js') : {},
  }
  vm.runInNewContext(read(relative), context)
  return (context.module as { exports: Record<string, (...args: any[]) => any> }).exports
}

function miniPage(relative: string, dependencies: Record<string, any>) {
  let definition: any
  const context = {
    Page: (page: unknown) => { definition = page },
    wx: dependencies.__wx || {},
    module: { exports: {} },
    exports: {},
    require: (request: string) => dependencies[request] || {},
  }
  vm.runInNewContext(read(relative), context)
  if (!definition) throw new Error(`Page was not registered for ${relative}`)
  definition.setData = (patch: Record<string, unknown>, callback?: () => void) => {
    Object.assign(definition.data, patch)
    callback?.()
  }
  return definition
}

const mountains = (minSid = 1, maxSid = 60) => ({
  minSid,
  maxSid,
  names: Array.from({ length: maxSid }, (_, index) => `山${index + 1}`),
})

function rankingFixture(respond: (url: string) => unknown) {
  const requests: URL[] = []
  const page = miniPage('pages/rankings/rankings.js', {
    '../../services/extraAttributes': miniService('services/extraAttributes.js'),
    '../../services/api': { get: async (url: string) => { requests.push(new URL(url, 'http://mini')); return respond(url) } },
    '../../services/auth': { ensureLogin: async () => {} },
    '../../services/format': {
      formatAttrPercent: (value: unknown) => String(value ?? '—'),
      formatRawAttributeValue: (value: unknown) => String(value ?? '—'),
      formatNumber: (value: unknown) => String(value ?? 0),
      formatPower: (value: unknown) => String(value ?? 0),
    },
    '../../services/theme': { syncPage: () => {} },
    '../../services/share': { createShareMessage: () => ({}) },
    '../../services/mountainRange': miniService('services/mountainRange.js'),
    __wx: {},
  })
  return { page, requests }
}

function crossFixture(respond: (url: string) => any) {
  const requests: URL[] = []
  const page = miniPage('pages/cross/index.js', {
    '../../services/api': { get: async (url: string) => { requests.push(new URL(url, 'http://mini')); return respond(url) } },
    '../../services/auth': { ensureLogin: async () => {} },
    '../../services/format': { formatNumber: String, formatPower: String },
    '../../services/theme': { syncPage: () => {} },
    '../../services/share': { createShareMessage: () => ({}) },
    '../../services/mountainRange': miniService('services/mountainRange.js'),
    '../../services/mergeStages': miniService('services/mergeStages.js'),
    '../../services/crossRegionCards': miniService('services/crossRegionCards.js'),
    __wx: {
      createSelectorQuery: () => ({
        select: () => ({ boundingClientRect: (callback: (rect: unknown) => void) => ({ exec: () => callback({ left: 0, width: 1 }) }) }),
      }),
    },
  })
  page._loadId = 0
  page._allRows = []
  return { page, requests }
}

const rankingResponse = (limited: boolean, catalog = mountains()) => ({
  board: 'alliance_power',
  limited,
  rows: [],
  sort: 'sum',
  allianceTags: [],
  selectedAllianceTags: ['all'],
  mountains: catalog,
  selectedMountainRange: { minSid: catalog.minSid, maxSid: catalog.maxSid },
})

describe('miniapp shared mountain range behavior', () => {
  it('allows a blank draft until commit, then restores invalid drafts and clamps endpoints', () => {
    const range = miniService('services/mountainRange.js')
    const catalog = mountains(4, 12)
    const current = { minSid: 5, maxSid: 10 }

    expect(range.commitMountainRangeDraft(current, catalog, 'min', '').value).toEqual(current)
    expect(range.commitMountainRangeDraft(current, catalog, 'min', '').draft).toBe('5')
    expect(range.commitMountainRangeDraft(current, catalog, 'min', 'bad').draft).toBe('5')
    expect(range.commitMountainRangeDraft(current, catalog, 'min', '99').value).toEqual({ minSid: 10, maxSid: 10 })
    expect(range.commitMountainRangeDraft(current, catalog, 'max', '2').value).toEqual({ minSid: 5, maxSid: 5 })
    expect(range.buildMountainRangePresentation({ minSid: 4, maxSid: 12 }, catalog).rangeMaxName).toBe('山12山')
  })

  it('does not add mountain filters to limited ranking requests or expose member controls to guests', async () => {
    const { page, requests } = rankingFixture(() => rankingResponse(true))
    await page.load()

    expect(requests[0].searchParams.has('min_sid')).toBe(false)
    expect(requests[0].searchParams.has('max_sid')).toBe(false)
    expect(page.data.memberAccess).toBe(false)
    expect(read('pages/rankings/rankings.wxml')).toMatch(/wx:if="\{\{memberAccess\}\}" class="ranking-controls"[\s\S]*?class="ranking-range"/)
  })

  it('sends bounded ranking ranges after member access, preserves empty drafts, and follows catalog bounds', async () => {
    let currentCatalog = mountains(4, 12)
    const { page, requests } = rankingFixture(() => rankingResponse(false, currentCatalog))
    await page.load()
    expect(page.data.memberAccess).toBe(true)
    expect(page.data.rangeMin).toBe(4)
    expect(page.data.rangeMax).toBe(12)

    page.onRangeInput({ currentTarget: { dataset: { rangeHandle: 'min' } }, detail: { value: '' } })
    expect(page.data.rangeMinDraft).toBe('')
    page.commitRangeDraft('min', '')
    expect(page.data.rangeMin).toBe(4)
    expect(page.data.rangeMinDraft).toBe('4')

    page.setMountainRange('min', 7)
    expect(page.data.rangeMin).toBe(7)
    await page.load()
    expect(requests[1].searchParams.get('min_sid')).toBe('7')
    expect(requests[1].searchParams.get('max_sid')).toBe('12')

    page.setMountainRange('max', 999)
    expect(page.data.rangeMax).toBe(12)
    page.setMountainRange('min', 999)
    expect(page.data.rangeMin).toBe(12)
    expect(page.data.rangeMax).toBe(12)
    await page.load()
    expect(requests[2].searchParams.get('min_sid')).toBe('12')
    expect(requests[2].searchParams.get('max_sid')).toBe('12')
    expect(page.data.rangeMinName).toBe('山12山')

    page.resetMountainRange()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const resetRequest = requests[requests.length - 1]
    expect(resetRequest.searchParams.get('min_sid')).toBe('4')
    expect(resetRequest.searchParams.get('max_sid')).toBe('12')
    expect(page.data.rangeMin).toBe(4)
    expect(page.data.rangeMax).toBe(12)

    // A catalog extension expands an existing 全部 range. The page makes a
    // second request so the newly included boundary is not omitted by the
    // just-finished request, and names continue to follow their sid slots even
    // when the catalog's name order is not lexicographic.
    currentCatalog = {
      minSid: 3,
      maxSid: 12,
      names: Array.from({ length: 12 }, (_, index) => `第${12 - index}名`),
    }
    await page.load()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(requests[requests.length - 1].searchParams.get('min_sid')).toBe('3')
    expect(requests[requests.length - 1].searchParams.get('max_sid')).toBe('12')
    expect(page.data.rangeMinName).toBe('第10名山')
    expect(page.data.rangeMaxName).toBe('第1名山')
  })
})

describe('miniapp cross merge shortcuts', () => {
  const catalog = mountains(1, 50)
  const mergeRegions = [
    { size: 32, minSid: 20, maxSid: 22 },
    { size: 32, minSid: 5, maxSid: 10, label: 'misleading 4合' },
    { size: 32, minSid: 9, maxSid: 12 },
    { size: 16, minSid: 10, maxSid: 30 },
    { size: '8', minSid: 1, maxSid: 49 },
    { size: 32, minSid: null, maxSid: 41 },
    { size: 32, minSid: 100, maxSid: 110 },
  ]

  it('summarizes explicit tier bounds, merging overlaps while retaining gaps and disabling empty tiers', () => {
    const stages = miniService('services/mergeStages.js')
    const summaries = stages.buildCrossMergeStageSummaries(mergeRegions, catalog)
    expect(summaries.map((summary: any) => summary.tier)).toEqual([32, 16, 8, 4])
    expect(summaries[0]).toMatchObject({
      minSid: 5,
      maxSid: 22,
      mountainCount: 11,
      ranges: [
        { minSid: 5, maxSid: 12, startName: '山5山', endName: '山12山' },
        { minSid: 20, maxSid: 22, startName: '山20山', endName: '山22山' },
      ],
    })
    const buttons = stages.buildCrossMergeStageButtons(summaries, null)
    expect(buttons[0]).toMatchObject({ rangeText: '5—22山头', namesText: '山5山—山22山', disabled: false })
    expect(buttons[2]).toMatchObject({ disabled: true, rangeText: '暂无数据' })
    expect(buttons[3]).toMatchObject({ disabled: true, rangeText: '暂无数据' })
  })

  it('derives global shortcuts from mergeRegions rather than result rows/pages and filters selected tier strictly', async () => {
    const baseRow = (id: number, size: number, minSid: number, maxSid: number) => ({
      id,
      size,
      minSid,
      maxSid,
      label: `region-${id}`,
      bandLabel: `${size}合区`,
      alliances: [{ id: `guild-${id}`, unionId: String(id), name: `guild-${id}`, memberCount: 1, totalPower: '100', rank: 1 }],
    })
    let activeMergeRegions = mergeRegions
    const firstPageRows = [baseRow(1, 4, 1, 4)]
    const allRows = [baseRow(1, 4, 1, 4), baseRow(2, 16, 10, 30)]
    const { page, requests } = crossFixture((url) => {
      const request = new URL(url, 'http://mini')
      const selectedMin = Number(request.searchParams.get('sid_min'))
      const selectedMax = Number(request.searchParams.get('sid_max'))
      if (request.searchParams.has('offset')) {
        return { rows: allRows.slice(1), total: 2, mountains: catalog, mergeRegions: activeMergeRegions }
      }
      if (request.searchParams.has('sid_min') && selectedMin === 5 && selectedMax === 22) {
        return {
          rows: [baseRow(3, 32, 5, 10), baseRow(4, 16, 10, 30), baseRow(5, 4, 20, 22)],
          total: 3,
          mountains: catalog,
          mergeRegions: activeMergeRegions,
        }
      }
      if (request.searchParams.has('sid_min') && selectedMin === 30 && selectedMax === 40) {
        return { rows: [baseRow(6, 32, 30, 40), baseRow(7, 8, 31, 32)], total: 2, mountains: catalog, mergeRegions: activeMergeRegions }
      }
      return { rows: firstPageRows, total: 2, mountains: catalog, mergeRegions: activeMergeRegions }
    })

    await page.load()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(page.data.mergeStages[0]).toMatchObject({ minSid: 5, maxSid: 22 })
    expect(page.data.mergeStages[2].disabled).toBe(true)
    expect(page.data.rows.map((row: any) => row.id)).toEqual([1, 2])
    // The first response and the fetched page contain no 32-tier row, yet the
    // shortcut is still computed from the complete mergeRegions catalog.
    expect(requests.some((request) => request.searchParams.has('offset'))).toBe(true)

    page.onRangeInput({ currentTarget: { dataset: { rangeHandle: 'min' } }, detail: { value: '' } })
    expect(page.data.rangeMinDraft).toBe('')
    page.onRangeInputConfirm({ currentTarget: { dataset: { rangeHandle: 'min' } }, detail: { value: '' } })
    expect(page.data.rangeMin).toBe(1)
    expect(page.data.rangeMinDraft).toBe('1')
    page.setRange('min', 3)
    expect(page.data.rangeMin).toBe(3)
    expect(page.data.rangeMax).toBe(50)
    expect(page.data.mergeTier).toBe(null)

    page.data.query = 'stale query'
    page.data.selectedAlliance = 'old-alliance-tag'
    page.selectMergeStage({ currentTarget: { dataset: { tier: 32 } } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const stageRequest = requests.findLast((request) => request.searchParams.get('sid_min') === '5')!
    expect(stageRequest.searchParams.has('q')).toBe(false)
    expect(page.data.query).toBe('')
    expect(page.data.selectedAlliance).toBe('all')
    expect(page.data.mergeTier).toBe(32)
    expect(page.data.rows.map((row: any) => row.id)).toEqual([3])

    // A refreshed complete merge catalog can move the stage; the page retries
    // the updated bounds instead of retaining a stale or page-derived summary.
    activeMergeRegions = [
      { size: 32, minSid: 30, maxSid: 40 },
      { size: 16, minSid: 32, maxSid: 35 },
    ]
    await page.load()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(requests.filter((request) => request.searchParams.has('sid_min')).at(-1)?.searchParams.get('sid_min')).toBe('30')
    expect(page.data.rangeMin).toBe(30)
    expect(page.data.rangeMax).toBe(40)
    expect(page.data.rows.map((row: any) => row.id)).toEqual([6])
  })

  it('renders four compact shortcut boxes with exact bound and name fields, not only a span count', () => {
    const view = read('pages/cross/index.wxml')
    const css = read('pages/cross/index.wxss')
    expect(view).toContain('wx:for="{{mergeStages}}"')
    expect(view).toContain('{{item.rangeText}}')
    expect(view).toContain('{{item.namesText}}')
    expect(css).toMatch(/\.cross-merge-shortcuts\s*\{[^}]*grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/)
    expect(view).not.toContain('{{item.mountainCount}}')
  })
})
