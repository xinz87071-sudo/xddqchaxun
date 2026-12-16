import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const root = path.dirname(fileURLToPath(import.meta.url))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function loadHome(api: any, ensureLogin: () => Promise<any>) {
  let definition: any
  const dependencies: Record<string, any> = {
    '../../services/api': api,
    '../../services/auth': { ensureLogin: vi.fn(ensureLogin), refreshIdentity: vi.fn() },
    '../../services/theme': { syncPage() {} },
    '../../services/share': { createShareMessage: () => ({}) },
    '../../services/format': { formatNumber: String, formatTrillionPower: String },
  }
  vm.runInNewContext(fs.readFileSync(path.join(root, 'pages/index/index.js'), 'utf8'), {
    Page: (value: any) => { definition = value },
    require: (name: string) => dependencies[name],
    wx: {},
    setTimeout,
    clearTimeout,
  })
  const page = { ...definition, data: { ...definition.data }, setData(values: any) { Object.assign(this.data, values) } }
  return { page, auth: dependencies['../../services/auth'] }
}

async function flushPromises() {
  for (let index = 0; index < 16; index += 1) await Promise.resolve()
}

describe('mini homepage loading', () => {
  it('starts the public summary and top-ten requests without waiting for WeChat identity', async () => {
    const identity = deferred<any>()
    const status = deferred<any>()
    const ranking = deferred<any>()
    const api = { get: vi.fn((url: string) => url.includes('rankings') ? ranking.promise : status.promise) }
    const { page, auth } = loadHome(api, () => identity.promise)

    const loading = page.load()
    expect(api.get).toHaveBeenCalledTimes(2)
    expect(api.get).toHaveBeenCalledWith('/api/mini/data/status?home=1', { anonymous: true })
    expect(api.get).toHaveBeenCalledWith('/api/mini/data/rankings?board=alliance_power&preview=1', { anonymous: true })
    expect(auth.ensureLogin).toHaveBeenCalledOnce()

    status.resolve({ catalog: { allianceCount: 9, memberCount: 100, lastUpdated: '2026-12-16' } })
    await flushPromises()
    expect(page.data.catalog.allianceCount).toBe('9')
    expect(page.data.summaryLoading).toBe(false)

    ranking.resolve({ rows: [{ regionId: 1, unionId: 'x', allianceName: '首屏妖盟', totalPower: '100' }] })
    await flushPromises()
    expect(page.data.ranking).toHaveLength(1)
    expect(page.data.loading).toBe(false)
    expect(auth.refreshIdentity).not.toHaveBeenCalled()

    identity.resolve({ bound: false, reviewAccess: false, siteUser: null })
    await loading
  })

  it('ignores older home requests after a newer page-show refresh starts', async () => {
    const statuses = [deferred<any>(), deferred<any>()]
    const rankings = [deferred<any>(), deferred<any>()]
    let statusIndex = 0
    let rankingIndex = 0
    const api = { get: vi.fn((url: string) => url.includes('rankings')
      ? rankings[rankingIndex++].promise
      : statuses[statusIndex++].promise) }
    const { page } = loadHome(api, async () => ({ bound: false, siteUser: null }))

    const oldLoad = page.load()
    const newLoad = page.load()
    statuses[1].resolve({ catalog: { allianceCount: 2, memberCount: 20, lastUpdated: 'new' } })
    rankings[1].resolve({ rows: [{ regionId: 2, unionId: 'new', allianceName: '新数据', totalPower: '2' }] })
    await newLoad
    statuses[0].resolve({ catalog: { allianceCount: 1, memberCount: 10, lastUpdated: 'old' } })
    rankings[0].resolve({ rows: [{ regionId: 1, unionId: 'old', allianceName: '旧数据', totalPower: '1' }] })
    await oldLoad

    expect(page.data.catalog.allianceCount).toBe('2')
    expect(page.data.ranking[0].allianceName).toBe('新数据')
  })
})
