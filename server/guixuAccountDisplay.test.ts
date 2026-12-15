import { describe, expect, it } from 'vitest'
import { createGuixuAccountRegionResolver } from './guixuAccountDisplay.ts'

const regions = [
  { id: 406, sourceRegionIds: [53], bid: 311121, eid: 311152, displayName: '旧名称', minSid: 2, maxSid: 3 },
  { id: 407, sourceRegionIds: [53], bid: 311153, eid: 311184, displayName: '番条山13-东始山-金星山4', minSid: 58, maxSid: 60 },
]
const card = { id: 406, label: '帝都山1-番条山12', minSid: 57, maxSid: 58 }

describe('归墟账号跨服展示', () => {
  it('按真实所在服区分同一历史来源，使用当前跨服卡片而不透传妖盟明细', () => {
    const cards = [{ ...card, alliances: [{ name: '不展示的妖盟' }] }]
    const resolve = createGuixuAccountRegionResolver(regions, cards)
    expect(resolve(53, 311152)).toEqual(card)
    expect(resolve(53, 311153)).toEqual({ id: 407, label: regions[1].displayName, minSid: 58, maxSid: 60 })
    expect(resolve(53, 311185)).toBeNull()
  })

  it('重叠范围不能唯一确定时不使用来源 ID 猜测山头', () => {
    const resolve = createGuixuAccountRegionResolver([regions[0], { ...regions[0], id: 500 }], [card])
    expect(resolve(53, 311130)).toBeNull()
  })
})
