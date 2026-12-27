// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdminManualRatingBlockLauncher } from './AdminManualRatingBlockLauncher'
import type {
  ManualRatingBlockBatch,
  ManualRatingBlockBatchBlock,
  ManualRatingBlocksResponse,
} from '../localData/types'

const client = vi.hoisted(() => ({
  blocks: vi.fn(),
  startBatch: vi.fn(),
  batch: vi.fn(),
}))
vi.mock('../localData/client', () => ({
  fetchManualRatingBlocks: client.blocks,
  startManualRatingBlockBatch: client.startBatch,
  fetchManualRatingBlockBatch: client.batch,
}))

function run(block: number, overrides: Partial<ManualRatingBlockBatchBlock> = {}): ManualRatingBlockBatchBlock {
  return {
    block,
    rankStart: (block - 1) * 2048 + 1,
    rankEnd: block * 2048,
    serverStart: 310001,
    serverEnd: 312048,
    minSid: 1,
    maxSid: 103,
    targetUnionCount: 2,
    targetMountainCount: 2,
    accountId: `account-${block}`,
    accountLabel: `区块${block}账号`,
    jobId: `job-${block}`,
    status: 'completed',
    message: null,
    startedAt: '2026-12-27T10:00:00Z',
    finishedAt: '2026-12-27T10:01:00Z',
    phase: 'summarizing',
    targetUnionCompleted: 2,
    targetUnionSuccess: 2,
    attemptTotal: 2,
    attemptCompleted: 2,
    requestSentCount: 2,
    successWithoutRateCount: 0,
    serverRejectedCount: 0,
    suspectedRateLimitCount: 0,
    loginUnavailableCount: 0,
    persistedMemberRatingCount: 20,
    validMemberRatingCount: 20,
    stateUpdated: true,
    backfillCounts: null,
    ...overrides,
  }
}

function preview(): ManualRatingBlocksResponse {
  return {
    ok: true,
    schemaVersion: 1,
    blockCount: 4,
    totalServers: 8192,
    catalogMaxSid: 1064,
    concurrencyDefault: 2,
    concurrencyMax: 12,
    missingBlocks: [3],
    noTargetBlocks: [4],
    blocks: [
      { block: 1, rankStart: 1, rankEnd: 2048, serverStart: 310001, serverEnd: 312048, minSid: 1, maxSid: 103,
        targetUnionCount: 2, targetMountainCount: 2, candidateCount: 2,
        account: { id: 'account-1', label: '区块1账号', homeMountainSid: 1 } },
      { block: 2, rankStart: 2049, rankEnd: 4096, serverStart: 312049, serverEnd: 314096, minSid: 103, maxSid: 205,
        targetUnionCount: 3, targetMountainCount: 2, candidateCount: 1,
        account: { id: 'account-2', label: '区块2账号', homeMountainSid: 104 } },
      { block: 3, rankStart: 4097, rankEnd: 6144, serverStart: 314097, serverEnd: 3106144, minSid: 205, maxSid: 308,
        targetUnionCount: 1, targetMountainCount: 1, candidateCount: 0, account: null },
      { block: 4, rankStart: 6145, rankEnd: 8192, serverStart: 3106145, serverEnd: 3108192, minSid: 308, maxSid: 410,
        targetUnionCount: 0, targetMountainCount: 0, candidateCount: 0, account: null },
    ],
    latestBatch: null,
  }
}

function finishedBatch(): ManualRatingBlockBatch {
  return {
    schemaVersion: 1,
    batchId: 'batch-1',
    status: 'completed',
    concurrency: 2,
    createdAt: '2026-12-27T10:00:00Z',
    updatedAt: '2026-12-27T10:02:00Z',
    finishedAt: '2026-12-27T10:02:00Z',
    blockCount: 2,
    completedBlockCount: 2,
    failedBlockCount: 0,
    skippedBlockCount: 0,
    blocks: [run(1), run(2, { targetUnionCount: 3, targetUnionCompleted: 3, attemptTotal: 3, attemptCompleted: 3,
      requestSentCount: 3, persistedMemberRatingCount: 30, validMemberRatingCount: 30, accountId: 'account-2',
      accountLabel: '区块2账号', jobId: 'job-2' })],
  }
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.clearAllMocks()
})

async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

describe('AdminManualRatingBlockLauncher', () => {
  it('previews block accounts, preselects runnable blocks and refuses missing-account blocks implicitly', async () => {
    client.blocks.mockResolvedValue(preview())
    await act(async () => root.render(<AdminManualRatingBlockLauncher />))
    await flush()
    expect(host.textContent).toContain('评级区块启动器')
    expect(host.textContent).toContain('缺少有效登录账号')
    expect(host.textContent).toContain('区块3')
    expect(host.textContent).toContain('当前目录暂无妖盟目标的区块：区块4')
    const boxes = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    expect(boxes.map((box) => box.checked)).toEqual([true, true, false, false])
    expect(boxes.map((box) => box.disabled)).toEqual([false, false, true, true])
    expect(host.textContent).toContain('目标妖盟')
    const rows = [...host.querySelectorAll('tbody tr')]
    expect(rows[1]?.textContent).toContain('区块2账号')
    expect(rows[2]?.textContent).toContain('缺账号')
    expect(rows[3]?.textContent).toContain('无目标')
    // Selected target total is shown only for usable blocks; numeric target cells keep per-block counts.
    expect(rows.map((row) => row.querySelectorAll('td')[4]?.textContent)).toEqual(['2', '3', '1', '0'])
  })

  it('starts only the checked blocks with the chosen concurrency and displays batch results', async () => {
    client.blocks.mockResolvedValue(preview())
    client.startBatch.mockResolvedValue({
      ok: true, batchId: 'batch-1', status: 'running', concurrency: 3, blockCount: 1, blockNumbers: [1],
    })
    client.batch.mockResolvedValue(finishedBatch())
    await act(async () => root.render(<AdminManualRatingBlockLauncher />))
    await flush()
    const boxes = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')]
    await act(async () => { boxes[1]!.click() })
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="并发区块数"]')!
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
      setter?.call(select, '3')
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const button = [...host.querySelectorAll<HTMLButtonElement>('button')]
      .find((item) => item.textContent?.includes('启动所选区块采集'))!
    expect(button.disabled).toBe(false)
    await act(async () => { button.click() })
    await flush()
    expect(client.startBatch).toHaveBeenCalledWith({ blocks: [1], concurrency: 3 })
    expect(client.batch).toHaveBeenCalledWith('batch-1')
    expect(host.textContent).toContain('全部完成')
    expect(host.textContent).toContain('已结束区块2 / 2')
    expect(host.textContent).toContain('已入库成员评级50')
    expect(host.querySelectorAll('tbody tr')[0]?.textContent).toContain('完成')
    expect(host.querySelectorAll('tbody tr')[0]?.textContent).toContain('2 / 2')
  })

  it('shows an actionable error when starting a batch is rejected', async () => {
    client.blocks.mockResolvedValue(preview())
    client.startBatch.mockRejectedValue(new Error('以下区块缺少可用账号：区块3'))
    await act(async () => root.render(<AdminManualRatingBlockLauncher />))
    await flush()
    const button = [...host.querySelectorAll<HTMLButtonElement>('button')]
      .find((item) => item.textContent?.includes('启动所选区块采集'))!
    await act(async () => { button.click() })
    await flush()
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('区块3')
  })
})
