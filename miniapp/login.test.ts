import fs from 'node:fs'
import vm from 'node:vm'
import { expect, it, vi } from 'vitest'

const read = (file: string) => fs.readFileSync(new URL(file, import.meta.url), 'utf8')
const input = (value: string) => ({ detail: { value } })

function fixture() {
  const identity = { bound: true, siteUser: { id: 12, username: 'existing' } }
  const api = { post: vi.fn().mockResolvedValue({ ok: true, token: 'rotated-token', identity }), saveToken: vi.fn() }
  const auth = { ensureLogin: vi.fn().mockResolvedValue({ bound: false }), saveIdentity: vi.fn() }
  const wx = { showToast: vi.fn(), switchTab: vi.fn(), navigateTo: vi.fn() }
  let page: any
  vm.runInNewContext(read('./pages/login/index.js'), {
    wx,
    Page: (definition: object) => { page = { ...definition, setData(data: object) { Object.assign(this.data, data) } } },
    require: (key: string) => key.endsWith('/auth') ? auth : key.endsWith('/api') ? api : { syncPage: vi.fn() },
  })
  page.onLoad()
  page.onUsername(input(' existing '))
  page.onPassword(input('Fixture123'))
  return { page, wx, api, auth, identity }
}

it('exposes password login as the existing account entry without removing the binding code', () => {
  expect(JSON.parse(read('./app.json')).pages).toContain('pages/login/index')
  const profile = read('./pages/profile/index.wxml')
  const loginButton = profile.match(/<button\b[^>]*bindtap="openLogin"[^>]*>.*?<\/button>/)?.[0]
  expect(loginButton).toContain('<text>账号登录</text>')
  expect(loginButton).not.toMatch(/网站|↗/)
  const loginForm = read('./pages/login/index.wxml')
  expect(loginForm).toContain('<view class="title">账号登录</view>')
  expect(loginForm).toContain('placeholder="请输入账号"')
  expect(loginForm).toMatch(/<input\b[^>]*\bpassword\b[^>]*placeholder="请输入密码"/)
  expect(loginForm).not.toContain('<web-view')
  expect(profile).toContain('bindtap="openBinding"')
  expect(profile).not.toContain('visitor-panel__mark')
})

it('opens the registered login page from profile and explains an unavailable page instead of failing silently', () => {
  const pages = JSON.parse(read('./app.json')).pages as string[]
  const wx = { navigateTo: vi.fn(), showModal: vi.fn(), showToast: vi.fn() }
  const console = { warn: vi.fn() }
  let profile: any
  vm.runInNewContext(read('./pages/profile/index.js'), {
    wx,
    console,
    Page: (definition: object) => { profile = definition },
    require: () => ({}),
  })
  profile.openLogin()
  expect(wx.navigateTo).toHaveBeenCalledOnce()
  const navigation = wx.navigateTo.mock.calls[0][0]
  const route = navigation.url.slice(1)
  expect(pages).toContain(route)
  for (const extension of ['js', 'json', 'wxml', 'wxss']) expect(read(`./${route}.${extension}`)).not.toBe('')
  expect(wx.showModal).not.toHaveBeenCalled()
  expect(wx.showToast).not.toHaveBeenCalled()

  expect(navigation.fail).toBeTypeOf('function')
  navigation.fail({ errMsg: 'navigateTo:fail page "pages/login/index" is not found' })
  expect(wx.showModal).toHaveBeenCalledWith(expect.objectContaining({
    content: expect.stringContaining('重新编译'),
    showCancel: false,
  }))
})

it('logs in and binds the current WeChat once, saves the new session, then returns to profile', async () => {
  const { page, wx, api, auth, identity } = fixture()
  await Promise.all([page.submit(), page.submit()])
  expect(auth.ensureLogin).toHaveBeenCalledOnce()
  expect(api.post).toHaveBeenCalledExactlyOnceWith('/api/mini/auth/login-account', { username: 'existing', password: 'Fixture123' })
  expect(api.saveToken).toHaveBeenCalledExactlyOnceWith('rotated-token')
  expect(auth.saveIdentity).toHaveBeenCalledExactlyOnceWith(identity)
  expect(page.data.password).toBe('')
  expect(wx.switchTab).toHaveBeenCalledExactlyOnceWith({ url: '/pages/profile/index' })
})

it('does not save or navigate on wrong credentials and allows manual retry', async () => {
  const { page, wx, api, auth } = fixture()
  api.post.mockRejectedValueOnce({ response: { status: 401, data: { error: 'invalid_credentials', message: '账号或密码错误' } } })
  await page.submit()
  expect(api.post).toHaveBeenCalledOnce()
  expect(api.saveToken).not.toHaveBeenCalled()
  expect(auth.saveIdentity).not.toHaveBeenCalled()
  expect(wx.switchTab).not.toHaveBeenCalled()
  expect(page.data.error).toBe('账号或密码错误')
  await page.submit()
  expect(api.post).toHaveBeenCalledTimes(2)
  expect(wx.switchTab).toHaveBeenCalledOnce()
})
