import { describe, expect, it, vi } from 'vitest'
import { isValidElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { AdminJiuyouExistingJsonAccountToggle } from './AdminJiuyouPanel'
import type { JiuyouAccountOption } from '../localData/types'
import {
  parseJiuyouBatchConcurrency,
  parseJiuyouBatchIntervalSeconds,
  recentJiuyouAccountIdsFromOptions,
  requestJiuyouCatalogCapture,
  selectJiuyouAccountOptionPool,
  sortJiuyouAccountOptions,
} from './adminJiuyouAccountSelection'

function account(accountId: string, fields: Partial<JiuyouAccountOption> = {}): JiuyouAccountOption {
  return {
    accountId,
    label: accountId,
    crossServerName: accountId,
    regionId: null,
    minSid: null,
    serverStart: null,
    maskedAccount: '',
    ready: true,
    lastVerifiedAt: null,
    captureCount: 0,
    lastCaptureAt: null,
    ...fields,
  }
}

describe('admin Jiuyou account selection', () => {
  it('server-renders the single-account JSON-only option and forwards a click change', () => {
    const onChange = vi.fn()
    const control = AdminJiuyouExistingJsonAccountToggle({ checked: false, disabled: false, onChange })
    expect(renderToStaticMarkup(control)).toContain('只使用已有登录 JSON 的账号')
    expect(control.props.children).toBeDefined()
    const input = (control.props.children as ReactNode[])[0]
    expect(isValidElement<{ onChange?: (event: { currentTarget: { checked: boolean } }) => void }>(input)).toBe(true)
    if (isValidElement<{ onChange?: (event: { currentTarget: { checked: boolean } }) => void }>(input)) {
      input.props.onChange?.({ currentTarget: { checked: true } })
    }
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(true)
  })

  it('sorts positive mountain IDs numerically, then preserves seven-digit server starts and stable labels', () => {
    const sorted = sortJiuyouAccountOptions([
      account('sid-10', { minSid: 10 }),
      account('sid-2', { minSid: 2 }),
      account('sid-1', { minSid: 1 }),
      account('sid-missing-start-large', { minSid: null, serverStart: 2311185 }),
      account('sid-missing-start-small', { minSid: 0, serverStart: 91185 }),
      account('sid-missing-start-middle', { serverStart: 311185 }),
      account('fallback-z', { minSid: null }),
      account('fallback-a', { minSid: null }),
    ])

    expect(sorted.map((option) => option.accountId)).toEqual([
      'sid-1', 'sid-2', 'sid-10',
      'sid-missing-start-small', 'sid-missing-start-middle', 'sid-missing-start-large',
      'fallback-a', 'fallback-z',
    ])
  })

  it('uses serverStart before label when multiple accounts share the same minSid', () => {
    const sorted = sortJiuyouAccountOptions([
      account('same-sid-z', { minSid: 2, serverStart: 7111802, label: '甲' }),
      account('same-sid-a', { minSid: 2, serverStart: 7111801, label: 'Alpha' }),
      account('same-sid-unknown', { minSid: 2, serverStart: null, label: '丙' }),
      account('same-sid-tied-b', { minSid: 2, serverStart: 7111801, label: 'Beta' }),
    ])
    expect(sorted.map((option) => option.accountId)).toEqual([
      'same-sid-a', 'same-sid-tied-b', 'same-sid-z', 'same-sid-unknown',
    ])
  })

  it('keeps catalog and existing-JSON directories separate and suppresses unavailable options', () => {
    const catalog = [account('history-1'), account('history-2', { ready: false })]
    const json = [account('json-1'), account('json-unavailable', { ready: false })]

    expect(selectJiuyouAccountOptionPool(catalog, json, false).map((option) => option.accountId)).toEqual(['history-1'])
    expect(selectJiuyouAccountOptionPool(catalog, json, true).map((option) => option.accountId)).toEqual(['json-1'])
    expect(selectJiuyouAccountOptionPool(catalog, [], true)).toEqual([])
  })

  it('derives JSON-only recent 20 from that pool metadata but keeps display in mountain order', () => {
    const jsonOptions = Array.from({ length: 22 }, (_, index) => account(`json-${index + 1}`, {
      minSid: index + 1,
      captureCount: 1,
      lastCaptureAt: `2026-10-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`,
    }))
    jsonOptions.push(
      account('json-zero-count', { captureCount: 0, lastCaptureAt: '2026-10-31T00:00:00.000Z' }),
      account('json-invalid-date', { captureCount: 3, lastCaptureAt: 'not-a-date' }),
      account('json-unavailable', { ready: false, captureCount: 10, lastCaptureAt: '2026-10-30T00:00:00.000Z' }),
    )
    const recentIds = recentJiuyouAccountIdsFromOptions(jsonOptions)
    expect(recentIds).toHaveLength(20)
    expect(recentIds[0]).toBe('json-22')
    expect(recentIds.at(-1)).toBe('json-3')
    expect(recentIds).not.toContain('json-zero-count')
    expect(recentIds).not.toContain('json-invalid-date')
    expect(recentIds).not.toContain('json-unavailable')

    const recentSet = new Set(recentIds)
    const displayed = selectJiuyouAccountOptionPool([], jsonOptions, true)
      .filter((option) => recentSet.has(option.accountId))
    expect(displayed.map((option) => option.accountId)).toEqual(Array.from({ length: 20 }, (_, index) => `json-${index + 3}`))
  })

  it('routes JSON-only and regular catalog submissions to their distinct existing API functions', async () => {
    const startCatalog = vi.fn(async (input: { accountId: string }) => ({ endpoint: 'catalog', ...input }))
    const startExistingJson = vi.fn(async (accountId: string) => ({ endpoint: 'existing-json', accountId }))

    await expect(requestJiuyouCatalogCapture('catalog-001', false, { startCatalog, startExistingJson }))
      .resolves.toEqual({ endpoint: 'catalog', accountId: 'catalog-001' })
    await expect(requestJiuyouCatalogCapture('json-001', true, { startCatalog, startExistingJson }))
      .resolves.toEqual({ endpoint: 'existing-json', accountId: 'json-001' })

    expect(startCatalog).toHaveBeenCalledTimes(1)
    expect(startCatalog).toHaveBeenCalledWith({ accountId: 'catalog-001' })
    expect(startExistingJson).toHaveBeenCalledTimes(1)
    expect(startExistingJson).toHaveBeenCalledWith('json-001')
  })

  it('validates concurrency bounds and allows blank or decimal interval edits until submission', () => {
    expect(parseJiuyouBatchConcurrency('')).toBeNull()
    expect(parseJiuyouBatchConcurrency('1')).toBe(1)
    expect(parseJiuyouBatchConcurrency('16')).toBe(16)
    expect(parseJiuyouBatchConcurrency('1.5')).toBeNull()
    expect(parseJiuyouBatchConcurrency('17')).toBeNull()
    expect(parseJiuyouBatchIntervalSeconds('')).toBeNull()
    expect(parseJiuyouBatchIntervalSeconds('0')).toBe(0)
    expect(parseJiuyouBatchIntervalSeconds('0.125')).toBe(0.125)
    expect(parseJiuyouBatchIntervalSeconds('300')).toBe(300)
    expect(parseJiuyouBatchIntervalSeconds('-0.1')).toBeNull()
    expect(parseJiuyouBatchIntervalSeconds('300.1')).toBeNull()
  })
})
