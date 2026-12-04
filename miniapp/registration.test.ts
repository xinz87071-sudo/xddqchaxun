import fs from 'node:fs'
import vm from 'node:vm'
import { expect, it, vi } from 'vitest'

const file = (name: string) => new URL(name, import.meta.url)
const value = (value: string) => ({ detail: { value } })
const choice = (index: number) => ({ currentTarget: { dataset: { index } } })

it('exposes registration without replacing the existing binding entry', () => {
  const app = JSON.parse(fs.readFileSync(file('./app.json'), 'utf8'))
  const profile = fs.readFileSync(file('./pages/profile/index.wxml'), 'utf8')
  expect(app.pages).toContain('pages/register/index')
  expect(profile).toContain('bindtap="openRegister"')
  expect(profile).toContain('bindtap="openBinding"')
})

it('renders the four-step website flow with searchable lists instead of pickers', () => {
  const template = fs.readFileSync(file('./pages/register/index.wxml'), 'utf8')
  expect(template).not.toContain('<picker')
  for (const step of [1, 2, 3, 4]) expect(template).toContain(`step === ${step}`)
  for (const marker of ['filteredRegions', 'filteredAlliances', 'item.allianceCount', 'item.unionId', '更换山头', '返回登录', 'submitDiscovery']) {
    expect(template).toContain(marker)
  }
})

it('keeps the role fields and verification action without the removed help sentence', () => {
  const template = fs.readFileSync(file('./pages/register/index.wxml'), 'utf8')
  expect(template).toContain('aria-label="游戏角色 ID"')
  expect(template).toContain('aria-label="游戏角色名称"')
  expect(template).toContain('bindtap="verify"')
  expect(template).not.toContain('角色 ID、名称与所选妖盟必须和最新成员数据完全一致。')
})

it('submits a missing alliance with the current WeChat session and refreshes the catalog after completion', async () => {
  let page: any
  const jobId = '123e4567-e89b-42d3-a456-426614174000'
  const catalog = '/api/registration/regions'
  const discovery = '/api/mini/registration/discovery'
  const api = {
    get: vi.fn(async (url: string) => url === `${discovery}/${jobId}`
      ? { id: jobId, status: 'success', message: '妖盟已添加' }
      : { rows: [{ id: 410, name: '测试山头', allianceCount: 1 }] }),
    post: vi.fn().mockResolvedValue({ jobId }),
  }
  const auth = { ensureLogin: vi.fn().mockResolvedValue({ bound: false }) }
  const wx = { redirectTo: vi.fn() }
  vm.runInNewContext(fs.readFileSync(file('./pages/register/index.js'), 'utf8'), {
    Page: (definition: object) => { page = { ...definition, setData(data: object) { Object.assign(this.data, data) } } },
    wx,
    require: (key: string) => key.endsWith('/api') ? api : key.endsWith('/auth') ? auth : { syncPage: vi.fn() },
  })
  await page.onLoad()
  await page.openDiscovery()
  page.onDiscoveryInput(value('123'))
  await page.submitDiscovery()
  expect(api.post).not.toHaveBeenCalled()
  page.onDiscoveryInput(value('#3112702255'))
  await page.submitDiscovery()
  expect(auth.ensureLogin).toHaveBeenCalledOnce()
  expect(api.post).toHaveBeenCalledExactlyOnceWith(discovery, { unionId: '3112702255' })
  expect(api.get).toHaveBeenLastCalledWith(`${discovery}/${jobId}`)
  expect(page.data.discoveryJob.status).toBe('success')
  await page.finishDiscovery()
  expect(api.get.mock.calls.map(([url]) => url)).toEqual([catalog, `${discovery}/${jobId}`, catalog])
  expect(page.data.step).toBe(1)
  expect(page.data.discoveryOpen).toBe(false)
  page.backToLogin()
  expect(wx.redirectTo).toHaveBeenCalledWith({ url: '/pages/login/index' })
})

it('gates account setup on current role verification and stores the rotated WeChat session', async () => {
  let page: any
  const identity = { bound: true, siteUser: { id: 7 } }
  const region = { id: 410, name: '测试山头', allianceCount: 1 }
  const alliance = { unionId: '3112702255', allianceName: '测试妖盟' }
  let acceptVerification!: (value: { ok: boolean }) => void
  const api = {
    get: vi.fn(async (url: string) => ({ rows: url.endsWith('/alliances') ? [alliance] : [region] })),
    post: vi.fn().mockImplementationOnce(() => new Promise(resolve => { acceptVerification = resolve }))
      .mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: true, token: 'fixture-rotated', identity }),
    saveToken: vi.fn(),
  }
  const auth = { ensureLogin: vi.fn(async () => ({ bound: false })), saveIdentity: vi.fn() }
  const wx = { switchTab: vi.fn(), showToast: vi.fn(), redirectTo: vi.fn() }
  vm.runInNewContext(fs.readFileSync(file('./pages/register/index.js'), 'utf8'), {
    Page: (definition: object) => { page = { ...definition, setData(data: object) { Object.assign(this.data, data) } } },
    wx,
    require: (key: string) => key.endsWith('/api') ? api : key.endsWith('/auth') ? auth : { syncPage: vi.fn() },
  })
  await page.onLoad()
  expect(page.data.step).toBe(1)
  await page.submit()
  expect(api.post).not.toHaveBeenCalled()
  page.onQuery(value('不存在'))
  expect(page.data.filteredRegions).toEqual([])
  await page.selectRegion(choice(0))
  expect(api.get).toHaveBeenCalledTimes(1)
  page.onQuery(value('410'))
  expect(page.data.filteredRegions).toEqual([region])
  await page.selectRegion(choice(0))
  expect(page.data.step).toBe(2)
  expect(api.get).toHaveBeenCalledWith('/api/registration/regions/410/alliances')
  page.onQuery(value('311270'))
  expect(page.data.filteredAlliances).toEqual([alliance])
  page.selectAlliance(choice(0))
  expect(page.data.step).toBe(3)
  page.onRoleId(value('31127467000'))
  page.onRoleName(value('测试角色'))
  const stale = page.verify()
  await vi.waitFor(() => expect(api.post).toHaveBeenCalledTimes(1))
  page.onRoleName(value('新名字'))
  acceptVerification({ ok: true })
  await stale
  expect(page.data.verified).toBe(false)
  await page.verify()
  expect(page.data.verified).toBe(true)
  expect(page.data.step).toBe(4)
  expect(api.post).toHaveBeenLastCalledWith('/api/mini/registration/member/verify', {
    regionId: 410, unionId: '3112702255', gameRoleId: '31127467000', gameRoleName: '新名字',
  })
  page.editRole()
  page.onRoleName(value('测试角色'))
  expect(page.data.verified).toBe(false)
  await page.verify()
  page.onUsername(value('fixture_user'))
  page.onPassword(value('FixturePass123'))
  page.onConfirm(value('FixturePass123'))
  await Promise.all([page.submit(), page.submit()])
  expect(api.post.mock.calls.filter(([url]) => url === '/api/mini/auth/register')).toHaveLength(1)
  expect(api.post).toHaveBeenLastCalledWith('/api/mini/auth/register', {
    regionId: 410, unionId: '3112702255', gameRoleId: '31127467000', gameRoleName: '测试角色',
    username: 'fixture_user', password: 'FixturePass123',
  })
  expect(api.saveToken).toHaveBeenCalledWith('fixture-rotated')
  expect(auth.saveIdentity).toHaveBeenCalledWith(identity)
  expect(page.data.password).toBe('')
  expect(wx.switchTab).toHaveBeenCalledWith({ url: '/pages/profile/index' })
})
