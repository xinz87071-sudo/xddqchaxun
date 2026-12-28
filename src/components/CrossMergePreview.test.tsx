// @vitest-environment jsdom
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { OwnedCrossRegion } from '../localData/ownedCrossRegions'
import { BrowserRouter } from '../router'
import { CrossMergePreview } from './CrossMergePreview'
import { mergePreviews } from './mergeSimulationModel'
import { CrossRegionCard } from './CrossRegionCard'

function side(id: number, nextRegionId: number, name: string, totalPower: string): OwnedCrossRegion {
  return { id, nextRegionId, label: name + '山', size:32, sourceRegionIds:[id+100], bandLabel:'32合区',
    minSid:32*id-31, maxSid:32*id, collectedAt:null, alliances:[{
      id:String(id), name, unionId:String(id), sourceRegionId:id+100, totalPower, rank:1, memberCount:50, allianceTag:null,
    }] }
}
const left = side(1,2,'东','9007199254740992')
const right = side(2,1,'西','9007199254740993')

it('requires two mutually confirmed same-tier sides, independently of displayed order', () => {
  expect(mergePreviews([left]).size).toBe(0)
  expect(mergePreviews([left,{...right,nextRegionId:3}]).size).toBe(0)
  expect(mergePreviews([left,{...right,size:16}]).size).toBe(0)
  const pairs = mergePreviews([left,side(7,8,'南','3'),right,side(8,7,'北','8')])
  expect(pairs.get(1)).toBe(pairs.get(2))
  expect(pairs.get(1)?.label).toBe('64合预览 · 01')
  expect(pairs.get(7)?.label).toBe('64合预览 · 02')
})

it('opens both sides from a single filtered card, sorts exactly, deduplicates and retains the detail source', async () => {
  const pairs = mergePreviews([left,{...right,alliances:[...right.alliances,{...left.alliances[0],totalPower:'20'}]}])
  function Filtered() {
    const [id, show] = useState<number>()
    return <BrowserRouter>
      <CrossRegionCard region={left} pair={pairs.get(1)} onPreview={show} />
      {id && <CrossMergePreview pair={pairs.get(id)!} close={()=>show(undefined)} />}
    </BrowserRouter>
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<Filtered />))
    await act(async () => host.querySelector<HTMLButtonElement>('.distribution-pair button')!.click())
    expect(host.querySelector('dialog[open]')?.textContent).not.toMatch(/按两个位面当前战力合榜|共 2 个妖盟|仅为预测/)
    expect(host.querySelectorAll('dialog[open] li')).toHaveLength(2)
    expect([...host.querySelectorAll('dialog li strong')].map(el=>el.textContent)).toEqual(['西','东'])
    expect([...host.querySelectorAll('dialog li a')].map(el=>el.getAttribute('href'))).toEqual(['/guild/cross/102/2','/guild/cross/101/1'])
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="关闭合区预览"]')!.click())
    expect(host.querySelector('dialog')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
