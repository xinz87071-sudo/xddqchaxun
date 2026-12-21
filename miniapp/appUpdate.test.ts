import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { expect, it, vi } from 'vitest'

function launch(supported = true) {
  const manager = { onUpdateReady: vi.fn(), onUpdateFailed: vi.fn(), applyUpdate: vi.fn() }
  const showModal = vi.fn()
  const getUpdateManager = vi.fn(() => manager)
  const identity = { username: 'fixture' }
  const modules: Record<string, unknown> = {
    './services/auth': { readStoredIdentity: () => identity },
    './services/theme': { readTheme: () => 'light', applyTheme: (theme: string) => theme },
  }
  let app!: { globalData: { authState: unknown; theme: string }; onLaunch(): void; onShow(): void; onHide(): void }
  vm.runInNewContext(readFileSync(new URL('./app.js', import.meta.url), 'utf8'), {
    App: (definition: typeof app) => { app = definition },
    require: (path: string) => modules[path],
    wx: { getUpdateManager: supported ? getUpdateManager : undefined, showModal },
  })
  app.onLaunch()
  return { app, manager, showModal, getUpdateManager, identity }
}

it('keeps the current login and does nothing on ordinary launches and resumes', () => {
  for (const supported of [false, true]) {
    const { app, manager, showModal, getUpdateManager, identity } = launch(supported)
    app.onShow()
    app.onHide()
    app.onShow()
    expect(app.globalData.authState).toBe(identity)
    expect(app.globalData.theme).toBe('light')
    expect(getUpdateManager).toHaveBeenCalledTimes(supported ? 1 : 0)
    expect(showModal).not.toHaveBeenCalled()
    expect(manager.applyUpdate).not.toHaveBeenCalled()
  }
})

it('offers only restart once the new package is ready and applies it once', () => {
  const { app, manager, showModal } = launch()
  app.onShow()
  const ready = manager.onUpdateReady.mock.calls[0][0]
  ready()
  ready()
  app.onShow()
  expect(showModal).toHaveBeenCalledTimes(1)
  expect(showModal.mock.calls[0][0]).toMatchObject({ showCancel: false, confirmText: '立即重启' })
  expect(manager.applyUpdate).not.toHaveBeenCalled()
  showModal.mock.calls[0][0].success({ confirm: true })
  ready()
  app.onShow()
  expect(manager.applyUpdate).toHaveBeenCalledTimes(1)
  expect(showModal).toHaveBeenCalledTimes(1)
})

it('defers a background download and retries an interrupted prompt on foregrounding', () => {
  const { app, manager, showModal } = launch()
  app.onShow()
  app.onHide()
  manager.onUpdateReady.mock.calls[0][0]()
  expect(showModal).not.toHaveBeenCalled()
  app.onShow()
  showModal.mock.calls[0][0].fail()
  expect(manager.applyUpdate).not.toHaveBeenCalled()
  app.onHide()
  app.onShow()
  showModal.mock.calls[1][0].success({ confirm: true })
  expect(manager.applyUpdate).toHaveBeenCalledTimes(1)
})

it('does not apply a failed download or repeat the failure notice on every return', () => {
  const { app, manager, showModal } = launch()
  manager.onUpdateFailed.mock.calls[0][0]()
  expect(showModal).not.toHaveBeenCalled()
  app.onShow()
  expect(showModal.mock.calls[0][0].content).toContain('重新打开')
  app.onHide()
  app.onShow()
  expect(showModal).toHaveBeenCalledTimes(1)
  expect(manager.applyUpdate).not.toHaveBeenCalled()
})
