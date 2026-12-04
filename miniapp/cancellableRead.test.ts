import fs from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

function fixture() {
  const storage = new Map<string, unknown>([['wendingtai_mini_token', 'fixture-token']])
  const calls: any[] = []
  const wx = {
    getStorageSync: (key: string) => storage.get(key),
    setStorageSync: (key: string, value: unknown) => storage.set(key, value),
    removeStorageSync: (key: string) => storage.delete(key),
    request: (options: any) => {
      const task = { abort: vi.fn(() => options.fail({ errMsg: 'request:fail abort' })) }
      calls.push({ options, task })
      return task
    },
  }
  const context = { wx, module: { exports: {} as any }, require: () => ({ API_BASE_URL: 'https://fixture.invalid' }) }
  vm.runInNewContext(fs.readFileSync(new URL('./services/api.js', import.meta.url), 'utf8'), context)
  return { api: context.module.exports, storage, calls }
}

describe('mini cancelable JSON reads', () => {
  it('keeps the current WeChat session when a website password is wrong', async () => {
    const { api, calls, storage } = fixture()
    storage.set('wendingtai_mini_identity', { bound: false })
    const login = api.post('/api/mini/auth/login-account', { username: 'test', password: 'wrong' })
    calls[0].options.success({ statusCode: 401, data: { error: 'invalid_credentials' } })
    await expect(login).rejects.toMatchObject({ response: { status: 401, data: { error: 'invalid_credentials' } } })
    expect(storage.get('wendingtai_mini_token')).toBe('fixture-token')
    expect(storage.get('wendingtai_mini_identity')).toEqual({ bound: false })
  })

  it('keeps Bearer auth and the normal successful JSON contract', async () => {
    const { api, calls } = fixture()
    const task = api.getCancelable('/api/mini/data/cross/regions?q=山')
    expect(calls[0].options.method).toBe('GET')
    expect(calls[0].options.header.Authorization).toBe('Bearer fixture-token')
    calls[0].options.success({ statusCode: 200, data: { rows: [], total: 0 } })
    await expect(task.promise).resolves.toEqual({ rows: [], total: 0 })
    task.abort()
    expect(calls[0].task.abort).not.toHaveBeenCalled()
  })
  it('aborts exactly once and ignores late results and their auth side effects', async () => {
    const { api, calls, storage } = fixture()
    const task = api.getCancelable('/api/mini/data/cross/regions?q=旧')
    const result = expect(task.promise).rejects.toMatchObject({ canceled: true, name: 'AbortError' })
    task.abort(); task.abort()
    await result
    storage.set('wendingtai_mini_token', 'new-fixture-token')
    calls[0].options.success({ statusCode: 401, data: {} })
    expect(calls[0].task.abort).toHaveBeenCalledOnce()
    expect(storage.get('wendingtai_mini_token')).toBe('new-fixture-token')
  })
  it('preserves actual HTTP authorization failures for active reads', async () => {
    const { api, calls, storage } = fixture()
    const task = api.getCancelable('/api/mini/data/cross/regions?q=新')
    calls[0].options.success({ statusCode: 401, data: { error: 'mini_token_expired' } })
    await expect(task.promise).rejects.toMatchObject({ response: { status: 401 } })
    expect(storage.has('wendingtai_mini_token')).toBe(false)
  })
})
