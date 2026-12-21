import fs from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { ATTRIBUTE_SECTIONS, EXTRA_ATTRIBUTES, formatExtraAttributeValue } from '../src/localData/attributeCatalog'

const pageSource = fs.readFileSync(new URL('./pages/member-detail/model.js', import.meta.url), 'utf8')
const pageView = fs.readFileSync(new URL('./pages/member-detail/index.wxml', import.meta.url), 'utf8')
const pageStyles = fs.readFileSync(new URL('./pages/member-detail/index.wxss', import.meta.url), 'utf8')

const formatModule = { exports: {} as Record<string, (...args: any[]) => string> }
vm.runInNewContext(fs.readFileSync(new URL('./services/format.js', import.meta.url), 'utf8'), { module: formatModule })
const format = formatModule.exports
const extras = { exports: {} as Record<string, any> }
vm.runInNewContext(fs.readFileSync(new URL('./services/extraAttributes.js', import.meta.url), 'utf8'), { module: extras })

function loadPage(member: Record<string, unknown> = {}) {
  const controller = { exports: {} as Record<string, any> }
  const modalCalls: Record<string, unknown>[] = []
  vm.runInNewContext(pageSource, {
    wx: { showModal: (options: Record<string, unknown>) => modalCalls.push(options) },
    module: controller,
    exports: {},
    require: (request: string) => {
      if (request.endsWith('/api')) {
        return { get: async () => ({ access: { premium: true }, members: [{ id: 'member-1', ...member }] }) }
      }
      if (request.endsWith('/auth')) return { ensureLogin: async () => {} }
      if (request.endsWith('/format')) return format
      if (request.endsWith('/extraAttributes')) return extras.exports
      if (request.endsWith('/theme')) return { syncPage: () => 'light' }
      if (request.endsWith('/share')) return { createShareMessage: () => ({}) }
      return {}
    },
  })
  const definition = controller.exports
  return { page: definition, modalCalls }
}

async function loadMember(member: Record<string, unknown>) {
  const { page, modalCalls } = loadPage(member)
  const instance: any = {
    ...page,
    _regionId: 407,
    _unionId: 'union-1',
    _memberId: 'member-1',
    data: { ...(page.data as Record<string, unknown>) },
    setData(patch: Record<string, unknown>) {
      this.data = { ...this.data, ...patch }
    },
  }
  // The route load is kept narrow: skip its setData callback so history stays out of this attribute test.
  await instance.load()
  return { instance, modalCalls }
}

describe('miniapp member detail attributes', () => {
  it('uses the same 48 keys, units and category assignments as the web drawer', () => {
    expect(extras.exports.EXTRA_ATTRIBUTES).toEqual(EXTRA_ATTRIBUTES.map(({ key, group, label, format }) => ({ key, group, label, format })))
    expect(extras.exports.ATTRIBUTE_SECTIONS).toEqual(ATTRIBUTE_SECTIONS)
    for (const raw of [0, '230', '19051', '-7', 'invalid', '', 1e25, null, '9007199254740993123456789']) {
      expect(extras.exports.formatExtraAttributeValue(raw, 'percent')).toBe(formatExtraAttributeValue(raw, 'percent'))
    }
  })

  it('switches all 58 attributes locally, keeps big numbers and zero, and hides unavailable categories', async () => {
    const huge = '9007199254740993123456789'
    const { instance } = await loadMember({
      damage_buff: 1, damage_reduction: 2, strong_heal: 3, weak_heal: 4, strong_spirit: 5, weak_spirit: 6,
      parry: '0', reduce_parry: '2', breaking_armor: '3', reduce_breaking_armor: '4',
      extra_attributes: Object.fromEntries(EXTRA_ATTRIBUTES.map(attr => [attr.key, attr.key === 'attack' ? huge : '0'])),
    })
    const { member } = instance.data
    expect(member.attributeCount).toBe(58)
    expect(member.attributeSections.map((s: any) => s.name)).toEqual(['核心', '基础', '战斗', '术法', '玩法'])
    instance.load = instance.loadHistory = () => { throw new Error('must not reload on tab change') }
    const labels = new Set()
    for (const [index, section] of member.attributeSections.entries()) {
      instance.selectAttributeSection({ currentTarget: { dataset: { index } } })
      expect(instance.data.attributeSectionIndex).toBe(index)
      const entries = index === 0 ? member.attributes : section.groups.flatMap((group: any) => group.attributes)
      expect(entries).toHaveLength([10, 6, 14, 10, 18][index])
      for (const item of entries) labels.add(item.label)
      if (index === 1) expect(entries[0].value).toBe(huge)
      if (index === 2) expect(entries[0].value).toBe('0%')
    }
    expect(labels.size).toBe(58)
    const partial = await loadMember({ extra_attributes: { attack: '', dodge: '0' } })
    expect(partial.instance.data.member.attributeSections.map((s: any) => s.name)).toEqual(['核心', '战斗'])
    expect(pageView).toContain('bindtap="selectAttributeSection"')
    expect(pageView).toContain('member.attributeSections[attributeSectionIndex].groups')
  })

  it('uses the same two-column grid for all six basic values without losing the full-number toggle', () => {
    expect(pageView).toContain('class="member-attribute-grid member-attribute-grid--paired"')
    expect(pageView).not.toContain("group.id === 'basic' ? 'wide'")
    expect(pageStyles).not.toContain('member-attribute-grid--wide')
    expect(pageStyles).toMatch(/\.member-attribute-grid--paired\s*\{[^}]*repeat\(2, minmax\(0, 1fr\)\)/)
    expect(pageView).toContain('bindtap="toggleAttributeValue"')
    expect(pageView).toContain('expandedAttribute !== item.key ? item.compactValue : item.value')
  })

  it('keeps the six legacy percentages and adds four exact raw combat values', async () => {
    const { instance } = await loadMember({
      damage_buff: '1234',
      damage_reduction: '0',
      strong_spirit: null,
      weak_spirit: '',
      strong_heal: 'invalid',
      weak_heal: undefined,
      parry: '0',
      reduce_parry: null,
      breaking_armor: 'invalid',
      reduce_breaking_armor: '900719925474099312345.067890123',
    })

    expect(instance.data.member.attributes.map((item: any) => [item.key, item.label, item.value])).toEqual([
      ['damage_buff', '增伤', '123.40%'],
      ['damage_reduction', '减伤', '0.00%'],
      ['strong_spirit', '强灵', '—'],
      ['weak_spirit', '弱灵', '—'],
      ['strong_heal', '强疗', 'invalid'],
      ['weak_heal', '弱疗', '—'],
      ['parry', '格挡', '0'],
      ['reduce_parry', '抗格挡', '—'],
      ['breaking_armor', '破甲', '—'],
      ['reduce_breaking_armor', '抗破甲', '900719925474099312345.067890123'],
    ])
    expect(instance.data.member.attributes.slice(6).every((item: any) => item.format === 'raw')).toBe(true)
    expect(instance.data.member.attributes.slice(6).every((item: any) => !item.value.includes('%'))).toBe(true)
  })

  it('preserves the raw formatter contract for absent, empty, invalid, zero, large, and decimal values', () => {
    expect(format.formatRawAttributeValue(null)).toBe('—')
    expect(format.formatRawAttributeValue(undefined)).toBe('—')
    expect(format.formatRawAttributeValue('')).toBe('—')
    expect(format.formatRawAttributeValue('invalid')).toBe('invalid')
    expect(format.formatRawAttributeValue(0)).toBe('0')
    expect(format.formatRawAttributeValue('900719925474099312345')).toBe('900719925474099312345')
    expect(format.formatRawAttributeValue('1234.067890')).toBe('1234.067890')
  })

  it('does not show malformed raw attribute values as numeric data or manufacture zeros', async () => {
    const { instance } = await loadMember({ parry: '   ', reduce_parry: false, breaking_armor: '-1', reduce_breaking_armor: Number.NaN })
    expect(instance.data.member.attributes.slice(6).map((item: any) => item.value)).toEqual(['—', '—', '—', '—'])
    const valid = await loadMember({ parry: ' 0 ', reduce_parry: '1,234.50', breaking_armor: '0.0001' })
    expect(valid.instance.data.member.attributes.slice(6).map((item: any) => item.value)).toEqual(['0', '1,234.50', '0.0001', '—'])
  })

  it('opens the matching explanation from each of the four new attribute cards only', async () => {
    const { instance, modalCalls } = await loadMember({
      parry: '10',
      reduce_parry: '20',
      breaking_armor: '30',
      reduce_breaking_armor: '40',
    })
    const descriptions = [
      ['parry', '格挡', '高于对方抗格挡时，有概率触发格挡，按比例无视对方最终增伤。'],
      ['reduce_parry', '抗格挡', '用于与对方格挡比较，影响对方格挡效果的触发。'],
      ['breaking_armor', '破甲', '高于对方抗破甲时，有概率触发破甲，按比例无视对方最终减伤。'],
      ['reduce_breaking_armor', '抗破甲', '用于与对方破甲比较，影响对方破甲效果的触发。'],
    ]

    instance.showAttributeDescription({ currentTarget: { dataset: { key: 'damage_buff' } } })
    expect(modalCalls).toHaveLength(0)
    for (const [key, title, content] of descriptions) {
      instance.showAttributeDescription({ currentTarget: { dataset: { key } } })
      expect(modalCalls.at(-1)).toMatchObject({ title, showCancel: false })
      expect(modalCalls.at(-1)?.content).toContain(content)
      expect(modalCalls.at(-1)?.content).toContain(instance.data.member.attributes.find((item: any) => item.key === key).value)
    }
    expect(modalCalls).toHaveLength(4)
  })

  it('renders ten compact three-column cards with stacked values and no inline explanation clutter', () => {
    expect(pageView).toContain('<view class="detail-section__title">属性</view>')
    expect(pageView).not.toContain('六维属性')
    expect(pageView).toMatch(/wx:for="\{\{member\.attributes\}\}"\s+wx:key="key"/)
    expect(pageView).toContain('bindtap="showAttributeDescription"')
    expect(pageView).toContain('data-key="{{item.key}}"')
    expect(pageView).toContain('<text>{{item.label}}</text><strong>{{item.value}}</strong>')
    expect(pageView.match(/wx:for="\{\{member\.attributes\}\}"/g)).toHaveLength(1)
    expect(pageStyles).toMatch(/\.member-attribute-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/)
    expect(pageStyles).toMatch(/\.member-attribute-grid\s*\{[^}]*gap:\s*12rpx/)
    expect(pageStyles).toMatch(/\.member-attribute\s*\{[^}]*flex-direction:\s*column/)
    expect(pageStyles).toMatch(/\.member-attribute\s*\{[^}]*padding:\s*16rpx\s+18rpx/)
    expect(pageStyles).toMatch(/\.member-attribute\s*\{[^}]*min-width:\s*0/)
    expect(pageStyles).toMatch(/\.member-attribute strong\s*\{[^}]*color:\s*var\(--fg\)[^}]*font-size:\s*27rpx[^}]*font-weight:\s*400/)
    expect(pageStyles).toMatch(/\.member-attribute strong\s*\{[^}]*min-width:\s*0[^}]*white-space:\s*normal[^}]*overflow-wrap:\s*anywhere[^}]*word-break:\s*break-all[^}]*text-align:\s*left/)
    expect(pageStyles).not.toContain('text-overflow: ellipsis')
    expect(pageStyles).toMatch(/\.member-attribute text\s*\{[^}]*color:\s*var\(--fg-secondary\)[^}]*font-size:\s*22rpx/)
    expect(pageView).not.toContain('高于对方抗格挡时')
    expect(pageView).not.toContain('用于与对方格挡比较')
    expect(pageView).not.toContain('高于对方抗破甲时')
    expect(pageView).not.toContain('用于与对方破甲比较')
    expect(pageView).toContain('theme-{{theme}}')
  })
})

function mountDialog(target: Record<string, any>, get: (...args: any[]) => Promise<unknown>) {
  const controller = { exports: {} }
  const service: Record<string, unknown> = {
    api: { get, newVisit: () => 'new-visit-123456789' },
    auth: { ensureLogin: async () => {} },
    format,
    extraAttributes: extras.exports,
  }
  vm.runInNewContext(pageSource, {
    module: controller, wx: {},
    require: (name: string) => service[name.split('/').pop()!] || {},
  })
  let component: any
  vm.runInNewContext(fs.readFileSync(new URL('./components/member-dialog/index.js', import.meta.url), 'utf8'), {
    require: () => controller.exports, Component: (value: any) => { component = value },
  })
  const events: string[] = []
  const instance: any = {
    ...component.methods, data: { ...component.data }, properties: { target },
    triggerEvent: (event: string) => events.push(event),
    setData(patch: Record<string, unknown>, callback?: () => void) {
      Object.assign(this.data, patch)
      callback?.()
    },
  }
  component.lifetimes.attached.call(instance)
  return { instance, events, detach: () => component.lifetimes.detached.call(instance) }
}

describe('member dialog lifecycle', () => {
  const route = { regionId: 407, unionId: 'union-1', memberId: 'member-1' }
  const member = { id: route.memberId, extra_attributes: { attack: '9007199254740993123456789', crit_damage_buff: '22' } }
  const tap = (dataset: Record<string, string>) => ({ currentTarget: { dataset } })

  it('reuses a guild visit and row; local switches preserve the exact integer and do not issue another request', async () => {
    const requests: any[] = []
    const visit = 'existing-visit-12345678'
    const { instance, events } = mountDialog({ ...route, member, visit }, async (...args) => {
      requests.push(args)
      return { rows: [] }
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(requests).toEqual([['/api/mini/data/cross/407/union-1/member/member-1/history?days=30', { visit }]])
    const attr = instance.data.member.attributeSections[1].groups[0].attributes[0]
    expect(attr.compactValue).toBe(format.formatPower(member.extra_attributes.attack))
    expect(instance.data.member.attributeSections[1].groups[0].attributes[1]).toMatchObject({ value: '2.2%' })
    expect(instance.data.member.attributeSections[1].groups[0].attributes[1].compactValue).toBeUndefined()
    instance.toggleAttributeValue(tap({ key: 'attack' }))
    expect(instance.data.expandedAttribute).toBe('attack')
    expect(attr.value).toBe(member.extra_attributes.attack)
    instance.toggleAttributeValue(tap({ key: 'attack' }))
    expect(instance.data.expandedAttribute).toBe('')
    instance.switchHistoryMode(tap({ mode: 'bonus' }))
    expect(instance.data.historyMode).toBe('bonus')
    instance.switchHistoryMode(tap({ mode: 'power' }))
    expect(instance.data.historyMode).toBe('power')
    expect(requests).toHaveLength(1)
    instance.close()
    expect(instance.data.visible).toBe(false)
    instance.afterClose()
    expect(events).toEqual(['close'])
  })

  it('checks access from search and rankings and uses a single new visit for the detail and history', async () => {
    for (const allowed of [true, false]) {
      const calls: any[] = []
      const { instance } = mountDialog(route, async (path, options) => {
        calls.push([path, options.visit])
        return { access: { pointsRead: allowed }, members: [member], rows: [] }
      })
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(instance.data.accessDenied).toBe(!allowed)
      expect(calls).toHaveLength(allowed ? 2 : 1)
      expect(calls[0][0]).toBe('/api/mini/data/cross/407/union/union-1')
      expect(calls.every(([, visit]) => visit === 'new-visit-123456789')).toBe(true)
      expect(instance.data.member?.id).toBe(allowed ? member.id : undefined)
    }
  })

  it('ignores out-of-order responses and those received after the dialog detaches', async () => {
    const finish: Array<(result: unknown) => void> = []
    const { instance, detach } = mountDialog({ ...route, member }, () => new Promise(resolve => finish.push(resolve)))
    const next = instance.loadHistory(7)
    const result = (power: string) => ({ rows: [{ recorded_at: '2026-12-01', power, role_level: 1 }] })
    finish[1](result('7'))
    await next
    finish[0](result('30'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(instance.data.historyDays).toBe(7)
    expect(instance.data.history[0].power).toBe('7')
    const last = instance.loadHistory(90)
    detach()
    finish[2](result('90'))
    await last
    expect(instance.data.history[0].power).toBe('7')
  })
})
