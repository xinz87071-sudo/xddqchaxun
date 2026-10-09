import fs from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const read = (name: string) => fs.readFileSync(new URL(name, import.meta.url), 'utf8')
function service() {
  const formatter = { module: { exports: {} } }
  vm.runInNewContext(read('./services/format.js'), formatter)
  const context = { module: { exports: {} as any }, require: () => formatter.module.exports }
  vm.runInNewContext(read('./services/crossRegionCards.js'), context)
  return context.module.exports
}
describe('shared mini cross-region cards', () => {
  it('shares one full-card component and retains source identity across projections', () => {
    const helper = service()
    const row = helper.normalizeCrossRegion({ id: 5000, size: 32, alliances: [
      { sourceRegionId: 1109, unionId: '12345678901234567890', name: 'fixture', totalPower: '90000000000000', memberCount: 62 },
      { regionId: 1108, unionId: 'second', totalPower: '0', memberCount: 0 },
    ] })
    expect(row.alliances[0].regionId).toBe(1109)
    expect(row.alliances[0].unionId).toBe('12345678901234567890')
    expect(row.alliances[1]).toMatchObject({ regionId: 1108, memberCountText: '0', powerText: '0' })
    for (const page of ['cross', 'search']) {
      expect(read(`./pages/${page}/index.wxml`)).toContain('<cross-region-card')
      expect(JSON.parse(read(`./pages/${page}/index.json`)).usingComponents['cross-region-card']).toBe('/components/cross-region-card/index')
    }
  })
  it('emits validated source guild identity without navigating from the reusable component', () => {
    let definition: any
    vm.runInNewContext(read('./components/cross-region-card/index.js'), {
      Component: (value: any) => { definition = value }, require: () => service(),
    })
    const instance = { data: {} as any, setData(patch: any) { Object.assign(this.data, patch) }, triggerEvent: vi.fn() }
    definition.properties.region.observer.call(instance, { id: 1, alliances: [{ sourceRegionId: 1109, unionId: '31154134229', memberCount: 0, totalPower: '0' }] })
    definition.methods.openGuild.call(instance, { currentTarget: { dataset: { alliance: instance.data.card.alliances[0] } } })
    expect(instance.triggerEvent).toHaveBeenCalledWith('openguild', { row: expect.objectContaining({ regionId: 1109, unionId: '31154134229' }) })
    definition.methods.openGuild.call(instance, { currentTarget: { dataset: { alliance: { regionId: 0, unionId: 'bad' } } } })
    expect(instance.triggerEvent).toHaveBeenCalledOnce()
  })
})
