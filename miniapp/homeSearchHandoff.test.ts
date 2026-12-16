import fs from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

function page(path: string, wx: object = {}) {
  let definition: any
  vm.runInNewContext(fs.readFileSync(new URL(path, import.meta.url), 'utf8'), {
    Page: (value: object) => { definition = value },
    require: () => ({ syncPage() {} }), wx,
  })
  return Object.assign(definition, {
    setData(update: object, after?: () => void) {
      Object.assign(this.data, update)
      after?.()
    },
  })
}

describe('miniapp home search handoff', () => {
  it('passes the original phrase to search and submits it only once', () => {
    const navigateTo = vi.fn()
    const home = page('./pages/index/index.js', { navigateTo })
    home.data.premiumAccess = true
    home.onHomeSearchInput({ detail: { value: '  问鼎 #111 & 100%  ' } })
    home.submitHomeSearch({ detail: {} })
    const url = navigateTo.mock.calls[0][0].url as string
    expect(url).toBe(`/pages/search/index?q=${encodeURIComponent('问鼎 #111 & 100%')}`)
    const search = page('./pages/search/index.js')
    search.search = vi.fn()
    search.onLoad({ q: url.split('?q=')[1] })
    search.onShow()
    search.onShow()
    expect(search.data.input).toBe('问鼎 #111 & 100%')
    expect(search.search).toHaveBeenCalledTimes(1)
    expect(home.data.recentSearches).toEqual(['问鼎 #111 & 100%'])
  })

  it('does not route guests or record a recent query before membership is confirmed', () => {
    const navigateTo = vi.fn()
    const home = page('./pages/index/index.js', { navigateTo })
    home.submitHomeSearch({ detail: { value: '测试妖盟' } })
    expect(home.data.membershipOpen).toBe(true)
    expect(home.data.recentSearches).toEqual([])
    expect(navigateTo).not.toHaveBeenCalled()
  })
})
