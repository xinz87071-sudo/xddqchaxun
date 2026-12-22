import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  AdminJiuyouCaptureJobSummary,
  AdminJiuyouAllBlocksProgress,
  AdminJiuyouAllGroupCaptureControl,
  AdminJiuyouAllGroupCaptureSummary,
} from './AdminJiuyouPanel'
import type { JiuyouAccountOption, JiuyouCaptureJob } from '../localData/types'

function findButton(node: ReactNode, label: string): ReactElement<{ disabled?: boolean; onClick?: () => void }> | null {
  if (Array.isArray(node)) {
    for (const item of node) {
      const match = findButton(item, label)
      if (match) return match
    }
    return null
  }
  if (!isValidElement<{ children?: ReactNode; disabled?: boolean; onClick?: () => void }>(node)) return null
  if (node.type === 'button') {
    const content = typeof node.props.children === 'string'
      ? node.props.children
      : Array.isArray(node.props.children)
        ? node.props.children.filter((item): item is string => typeof item === 'string').join('')
        : ''
    if (content.includes(label)) return node as ReactElement<{ disabled?: boolean; onClick?: () => void }>
  }
  return findButton(node.props.children, label)
}

function findCheckbox(node: ReactNode): ReactElement<{
  checked?: boolean
  disabled?: boolean
  onChange?: (event: { currentTarget: { checked: boolean } }) => void
}> | null {
  if (Array.isArray(node)) {
    for (const item of node) {
      const match = findCheckbox(item)
      if (match) return match
    }
    return null
  }
  if (!isValidElement<{ children?: ReactNode; checked?: boolean; disabled?: boolean; onChange?: (event: { currentTarget: { checked: boolean } }) => void; type?: string }>(node)) return null
  if (node.type === 'input' && node.props.type === 'checkbox') {
    return node as ReactElement<{ checked?: boolean; disabled?: boolean; onChange?: (event: { currentTarget: { checked: boolean } }) => void }>
  }
  return findCheckbox(node.props.children)
}

function findInput(node: ReactNode, label: string): ReactElement<{
  value?: string
  onChange?: (event: { currentTarget: { value: string } }) => void
}> | null {
  if (Array.isArray(node)) {
    for (const item of node) {
      const match = findInput(item, label)
      if (match) return match
    }
    return null
  }
  if (!isValidElement<{ children?: ReactNode; 'aria-label'?: string; onChange?: (event: { currentTarget: { value: string } }) => void; type?: string; value?: string }>(node)) return null
  if (node.type === 'input' && node.props['aria-label'] === label) return node as ReactElement<{ value?: string; onChange?: (event: { currentTarget: { value: string } }) => void }>
  return findInput(node.props.children, label)
}

const accountOptions: JiuyouAccountOption[] = [
  { accountId: 'pool-1', label: '跨服甲', crossServerName: '跨服甲', regionId: 1, maskedAccount: 'a***', ready: true, lastVerifiedAt: null, captureCount: 0, lastCaptureAt: null },
  { accountId: 'pool-2', label: '跨服乙', crossServerName: '跨服乙', regionId: 2, maskedAccount: 'b***', ready: false, lastVerifiedAt: null, captureCount: 0, lastCaptureAt: null },
  { accountId: 'pool-3', label: '跨服丙', crossServerName: '跨服丙', regionId: 3, maskedAccount: 'c***', ready: true, lastVerifiedAt: null, captureCount: 0, lastCaptureAt: null },
]

describe('Admin Jiuyou all-account batch behavior', () => {
  it('shows per-account progress and downloads only an archived successful package', () => {
    const markup = renderToStaticMarkup(<AdminJiuyouAllGroupCaptureSummary job={{
      id: 'batch-fixture', type: 'jiuyou-all-group-capture', status: 'running', createdAt: '', finishedAt: null,
      message: '正在采集', progress: 40, accounts: [
        { index: 1, label: '账号甲', status: 'running', progress: 45 },
        { index: 2, label: '账号乙', status: 'success', progress: 100, exportRelativePath: '2026-10/week4/fixture.json' },
        { index: 3, label: '账号丙', status: 'failed', progress: 30, exportRelativePath: '2026-10/week4/failed.json' },
      ],
    }} />)
    expect(markup).toContain('账号甲采集进度')
    expect(markup).toContain('value="45"')
    expect(markup).toContain('/local-admin/jiuyou/jobs/batch-fixture/exports/2')
    expect(markup).not.toContain('/exports/3')
  })
  it('shows ordinary partial power coverage and duplicate group counts without claiming new data was saved', () => {
    const partialSuccess = renderToStaticMarkup(<AdminJiuyouCaptureJobSummary job={{
      id: 'ordinary-partial', type: 'jiuyou-group-capture', status: 'success',
      createdAt: '2026-10-09T00:00:00Z', finishedAt: '2026-10-09T00:01:00Z',
      message: '分组采集完成', progress: 100, partial: true,
      powerCollectedCount: 8, powerMissingCount: 2, warningCount: 1, groupCount: 12, addedGroupCount: 12,
      capturedScopes: [{ zone: 3, half: 'final' }],
    }} />)
    expect(partialSuccess).toContain('已读取妖盟战力 8 项')
    expect(partialSuccess).toContain('部分数据未获取')
    expect(partialSuccess).toContain('妖盟战力缺失 2 项')
    expect(partialSuccess).toContain('需核验 1 项')
    expect(partialSuccess).toContain('实际采集范围：第3战区·九幽决赛')

    const duplicate = renderToStaticMarkup(<AdminJiuyouCaptureJobSummary job={{
      id: 'ordinary-duplicate', type: 'jiuyou-group-capture', status: 'duplicate',
      createdAt: '2026-10-09T00:00:00Z', finishedAt: '2026-10-09T00:01:00Z',
      message: '普通九幽分组采集重复：原记录未改动', progress: 100,
      groupCount: 12, addedGroupCount: 0,
    }} />)
    expect(duplicate).toContain('普通九幽分组采集重复：原记录未改动')
    expect(duplicate).toContain('获取分组 12')
    expect(duplicate).toContain('新增入库 0')
    expect(duplicate).not.toContain('已保存 12')
    expect(duplicate).not.toContain('全部成功')
  })

  it('keeps an older ordinary job message when new coverage fields are absent', () => {
    const oldJob = renderToStaticMarkup(<AdminJiuyouCaptureJobSummary job={{
      id: 'ordinary-old-job', type: 'jiuyou-group-capture', status: 'success',
      createdAt: '2026-10-09T00:00:00Z', finishedAt: '2026-10-09T00:01:00Z',
      message: '旧版本任务完成', progress: 100,
    }} />)
    expect(oldJob).toContain('旧版本任务完成')
    expect(oldJob).not.toContain('部分数据未获取')
  })

  it('distinguishes a short-group warning from an account failure', () => {
    const markup = renderToStaticMarkup(<AdminJiuyouAllGroupCaptureSummary job={{
      id: 'batch-warning', type: 'jiuyou-all-group-capture', status: 'success',
      createdAt: '2026-10-09T00:00:00Z', finishedAt: '2026-10-09T00:01:00Z',
      message: '有分组响应需核验', progress: 100, partial: true,
      accountTotal: 1, accountCompleted: 1, accountSuccess: 1, accountFailed: 0, accountSkipped: 0,
      accounts: [{ index: 1, label: '测试跨服', status: 'success', message: '1 个分组响应未满 12 个妖盟' }],
    }} />)
    expect(markup).toContain('需核验的分组响应')
    expect(markup).not.toContain('请展开核对失败或跳过项')
    expect(markup).toContain('失败 0')
  })

  it('uses only the dedicated cross-server pool rows and disables while busy', async () => {
    const rows = Array.from({ length: 673 }, (_, index) => ({
      ...accountOptions[0],
      accountId: `history-${index + 1}`,
      label: `历史目录账号 ${index + 1}`,
    }))
    const batchRows = Array.from({ length: 75 }, (_, index) => ({
      ...accountOptions[index % accountOptions.length],
      accountId: `pool-${index + 1}`,
      label: `跨服池账号 ${index + 1}`,
    }))
    const response = { rows, batchRows }
    const onStart = vi.fn()
    const confirmStart = vi.fn((_message: string) => true)
    const control = AdminJiuyouAllGroupCaptureControl({
      accountOptions: response.batchRows,
      existingJsonAccountOptions: [],
      accountsLoading: false,
      busy: false,
      existingLoginJsonOnly: false,
      concurrencyValue: '16',
      intervalSecondsValue: '0',
      onExistingLoginJsonOnlyChange: vi.fn(),
      onConcurrencyChange: vi.fn(),
      onIntervalSecondsChange: vi.fn(),
      onStart,
      confirmStart,
    })
    const markup = renderToStaticMarkup(control)
    expect(response.rows).toHaveLength(673)
    expect(response.batchRows).toHaveLength(75)
    expect(markup).toContain('跨服账号池 75 个 · 可用 50 个')
    expect(markup).not.toContain('673')
    expect(markup).toContain('并发数')
    expect(markup).toContain('max="16"')
    expect(markup).toContain('只使用已有登录 JSON 的账号')
    expect(findCheckbox(control)?.props.checked).toBe(false)
    const button = findButton(control.props.children, '全部账号获取分组')
    expect(button?.props.disabled).toBe(false)
    await button?.props.onClick?.()
    expect(onStart).toHaveBeenCalledWith({ existingLoginJsonOnly: false, concurrency: 16, intervalSeconds: 0 })
    expect(confirmStart).toHaveBeenCalledTimes(1)
    expect(confirmStart).toHaveBeenCalledWith(expect.stringContaining('跨服采集账号池采集九幽分组'))
    expect(confirmStart).toHaveBeenCalledWith(expect.stringContaining('并发 16，账号启动间隔 0 秒'))
    expect(confirmStart).toHaveBeenCalledWith(expect.stringContaining('积分排名与妖盟战力'))
    expect(confirmStart).toHaveBeenCalledWith(expect.stringContaining('不自动发布'))
    expect(onStart).toHaveBeenCalledTimes(1)

    const busyControl = AdminJiuyouAllGroupCaptureControl({
      accountOptions,
      existingJsonAccountOptions: [],
      accountsLoading: false,
      busy: true,
      existingLoginJsonOnly: false,
      concurrencyValue: '16',
      intervalSecondsValue: '0',
      onExistingLoginJsonOnlyChange: vi.fn(),
      onConcurrencyChange: vi.fn(),
      onIntervalSecondsChange: vi.fn(),
      onStart,
    })
    const busyButton = findButton(busyControl.props.children, '全部账号获取分组')
    expect(busyButton?.props.disabled).toBe(true)
    expect(findCheckbox(busyControl)?.props.disabled).toBe(true)
    await busyButton?.props.onClick?.()
    expect(confirmStart).toHaveBeenCalledTimes(1)
    expect(onStart).toHaveBeenCalledTimes(1)

    // Older servers may omit batchRows. The UI must receive an empty batch
    // list rather than reusing the historical single-account rows.
    const oldResponse: { rows: typeof rows; batchRows?: typeof batchRows; existingJsonBatchRows?: typeof batchRows } = { rows, batchRows }
    const oldServerOptions = oldResponse.existingJsonBatchRows || []
    const oldServerControl = AdminJiuyouAllGroupCaptureControl({
      accountOptions: oldResponse.batchRows || [],
      existingJsonAccountOptions: oldServerOptions,
      accountsLoading: false,
      busy: false,
      existingLoginJsonOnly: true,
      concurrencyValue: '16',
      intervalSecondsValue: '0',
      onExistingLoginJsonOnlyChange: vi.fn(),
      onConcurrencyChange: vi.fn(),
      onIntervalSecondsChange: vi.fn(),
      onStart,
    })
    const oldServerMarkup = renderToStaticMarkup(oldServerControl)
    expect(oldServerOptions).toHaveLength(0)
    expect(oldServerMarkup).toContain('已有登录 JSON 0 个 · 可用 0 个')
    expect(findButton(oldServerControl.props.children, '全部账号获取分组')?.props.disabled).toBe(true)
    expect(oldServerMarkup).not.toContain('历史目录账号')
    expect(oldServerMarkup).not.toContain('跨服账号池 75 个')

    const noReadyControl = AdminJiuyouAllGroupCaptureControl({
      accountOptions: accountOptions.map((account) => ({ ...account, ready: false })),
      existingJsonAccountOptions: [],
      accountsLoading: false,
      busy: false,
      existingLoginJsonOnly: false,
      concurrencyValue: '16',
      intervalSecondsValue: '0',
      onExistingLoginJsonOnlyChange: vi.fn(),
      onConcurrencyChange: vi.fn(),
      onIntervalSecondsChange: vi.fn(),
      onStart,
      confirmStart: vi.fn(() => false),
    })
    expect(findButton(noReadyControl.props.children, '全部账号获取分组')?.props.disabled).toBe(true)
    expect(renderToStaticMarkup(noReadyControl)).toContain('跨服采集账号池暂无可用账号')
  })

  it('uses only existing-login-JSON options when selected and passes the exact mode to start', async () => {
    const existingJsonAccountOptions = [
      { ...accountOptions[0], accountId: 'json-1', ready: true },
      { ...accountOptions[1], accountId: 'json-2', ready: false },
      { ...accountOptions[2], accountId: 'json-3', ready: true },
    ]
    const onStart = vi.fn()
    const onExistingLoginJsonOnlyChange = vi.fn()
    const confirmStart = vi.fn((_message: string) => true)
    const control = AdminJiuyouAllGroupCaptureControl({
      accountOptions,
      existingJsonAccountOptions,
      accountsLoading: false,
      busy: false,
      existingLoginJsonOnly: true,
      concurrencyValue: '16',
      intervalSecondsValue: '0',
      onExistingLoginJsonOnlyChange,
      onConcurrencyChange: vi.fn(),
      onIntervalSecondsChange: vi.fn(),
      onStart,
      confirmStart,
    })
    const checkbox = findCheckbox(control)
    expect(checkbox?.props.checked).toBe(true)
    checkbox?.props.onChange?.({ currentTarget: { checked: false } })
    expect(onExistingLoginJsonOnlyChange).toHaveBeenCalledWith(false)

    const markup = renderToStaticMarkup(control)
    expect(markup).toContain('已有登录 JSON 3 个 · 可用 2 个')
    const button = findButton(control.props.children, '全部账号获取分组')
    expect(button?.props.disabled).toBe(false)
    await button?.props.onClick?.()
    expect(confirmStart).toHaveBeenCalledWith(expect.stringContaining('只使用已有登录 JSON 账号'))
    expect(confirmStart).toHaveBeenCalledWith(expect.stringContaining('会话失效时仅重新登录一次'))
    expect(confirmStart).toHaveBeenCalledWith(expect.stringContaining('渠道要求验证码时自动处理；验证码处理失败、超时或取消即停止'))
    expect(confirmStart.mock.calls[0]?.[0]).not.toContain('页面人工完成')
    expect(confirmStart.mock.calls[0]?.[0]).not.toContain('不刷新登录、不回退密码')
    expect(confirmStart).toHaveBeenCalledWith(expect.stringContaining('自动去重并补齐已有分组'))
    expect(onStart).toHaveBeenCalledWith({ existingLoginJsonOnly: true, concurrency: 16, intervalSeconds: 0 })

    const loadingControl = AdminJiuyouAllGroupCaptureControl({
      accountOptions,
      existingJsonAccountOptions,
      accountsLoading: true,
      busy: false,
      existingLoginJsonOnly: true,
      concurrencyValue: '16',
      intervalSecondsValue: '0',
      onExistingLoginJsonOnlyChange,
      onConcurrencyChange: vi.fn(),
      onIntervalSecondsChange: vi.fn(),
      onStart,
    })
    expect(findCheckbox(loadingControl)?.props.disabled).toBe(true)
  })

  it('shows truthful partial batch totals and collapsed public account labels without credentials', () => {
    const job: JiuyouCaptureJob = {
      id: 'batch-1',
      type: 'jiuyou-all-group-capture',
      status: 'failed',
      createdAt: '2026-10-09T00:00:00Z',
      finishedAt: '2026-10-09T00:05:00Z',
      message: '部分账号失败',
      progress: 100,
      partial: true,
      accountTotal: 3,
      accountCompleted: 3,
      accountSuccess: 1,
      accountFailed: 1,
      accountSkipped: 1,
      groupCount: 42,
      capturedScopes: [{ zone: 2, half: 'lower' }, { zone: 1, half: 'upper' }],
      addedGroupCount: 30,
      duplicateGroupCount: 12,
      accounts: [
        { index: 1, label: '昆仑跨服', status: 'success', groupCount: 30, capturedScopes: [{ zone: 2, half: 'lower' }], sessionRefreshAttempted: true, sessionRefreshRecovered: true, originalWSFailureReason: 'login_no_response' },
        { index: 2, label: '瑶池跨服', status: 'failed', message: '登录失败', sessionRefreshAttempted: true, sessionRefreshRecovered: false, originalWSFailureReason: 'session_expired' },
        { index: 3, label: '昆仑跨服', status: 'skipped' },
      ],
    }
    const markup = renderToStaticMarkup(<AdminJiuyouAllGroupCaptureSummary job={job} />)
    expect(markup).toContain('批次部分完成：成功 1，失败 1，跳过 1。')
    expect(markup).toContain('账号进度 3/3')
    expect(markup).toContain('并发中 0/16')
    expect(markup).toContain('唯一分组 42')
    expect(markup).toContain('新增入库 30')
    expect(markup).toContain('跨账号重复 12')
    expect(markup).toContain('实际采集范围：第1战区·上半区、第2战区·下半区')
    expect(markup).toContain('本批次未全部成功')
    expect(markup).toContain('昆仑跨服（1）')
    expect(markup).toContain('实际采集范围：第2战区·下半区')
    expect(markup).toContain('昆仑跨服（3）')
    expect(markup).toContain('已有会话无响应')
    expect(markup).toContain('已有会话已失效')
    expect(markup).toContain('已尝试重新登录')
    expect(markup).toContain('重新登录后已恢复')
    expect(markup).toContain('登录失败')
    expect(markup).toContain('<details class="jiuyou-all-group-capture-status__details">')
    expect(markup).not.toContain(' open')
  })

  it('keeps old job payloads compatible and does not render recovery indicators when fields are absent', () => {
    const markup = renderToStaticMarkup(<AdminJiuyouAllGroupCaptureSummary job={{
      id: 'old-batch', type: 'jiuyou-all-group-capture', status: 'success',
      createdAt: '2026-10-09T00:00:00Z', finishedAt: '2026-10-09T00:01:00Z',
      message: '完成', progress: 100,
      accounts: [{ index: 1, label: '旧服务账号', status: 'success' }],
    }} />)
    expect(markup).toContain('旧服务账号（1）')
    expect(markup).not.toContain('重新登录')
    expect(markup).not.toContain('已有会话')
    expect(markup).not.toContain('实际采集范围')
  })

  it('validates blank settings only on submit and sends configured concurrency and launch spacing', async () => {
    const onStart = vi.fn()
    const confirmStart = vi.fn((_message: string) => true)
    const onSettingsError = vi.fn()
    const invalid = AdminJiuyouAllGroupCaptureControl({
      accountOptions: [accountOptions[0]],
      existingJsonAccountOptions: [],
      accountsLoading: false,
      busy: false,
      existingLoginJsonOnly: false,
      concurrencyValue: '',
      intervalSecondsValue: '',
      onExistingLoginJsonOnlyChange: vi.fn(),
      onConcurrencyChange: vi.fn(),
      onIntervalSecondsChange: vi.fn(),
      onSettingsError,
      onStart,
      confirmStart,
    })
    expect(findInput(invalid, '并发数')?.props.value).toBe('')
    expect(findInput(invalid, '账号启动间隔（秒）')?.props.value).toBe('')
    await findButton(invalid, '全部账号获取分组')?.props.onClick?.()
    expect(onSettingsError).toHaveBeenCalledWith('并发数须为 1–16 的整数')
    expect(confirmStart).not.toHaveBeenCalled()
    expect(onStart).not.toHaveBeenCalled()

    const valid = AdminJiuyouAllGroupCaptureControl({
      accountOptions: [accountOptions[0]],
      existingJsonAccountOptions: [],
      accountsLoading: false,
      busy: false,
      existingLoginJsonOnly: false,
      concurrencyValue: '3',
      intervalSecondsValue: '1.25',
      onExistingLoginJsonOnlyChange: vi.fn(),
      onConcurrencyChange: vi.fn(),
      onIntervalSecondsChange: vi.fn(),
      onSettingsError,
      onStart,
      confirmStart,
    })
    await findButton(valid, '全部账号获取分组')?.props.onClick?.()
    expect(confirmStart).toHaveBeenCalledWith(expect.stringContaining('并发 3，账号启动间隔 1.25 秒'))
    expect(onStart).toHaveBeenCalledWith({ existingLoginJsonOnly: false, concurrency: 3, intervalSeconds: 1.25 })
  })

  it('does not call a completed batch with zero successes partially completed', () => {
    const markup = renderToStaticMarkup(<AdminJiuyouAllGroupCaptureSummary job={{
      id: 'failed-empty-batch',
      type: 'jiuyou-all-group-capture',
      status: 'failed',
      createdAt: '2026-10-09T00:00:00Z',
      finishedAt: '2026-10-09T00:00:10Z',
      message: '启动失败',
      progress: 100,
      accountTotal: 0,
      accountCompleted: 0,
      accountSuccess: 0,
      accountFailed: 0,
      accountSkipped: 0,
      partial: true,
    }} />)
    expect(markup).toContain('批次未完成：成功 0，失败 0，跳过 0。')
    expect(markup).not.toContain('批次部分完成')
  })

  it('shows the running concurrency count and defaults it to zero when absent', () => {
    const running = renderToStaticMarkup(<AdminJiuyouAllGroupCaptureSummary job={{
      id: 'running-batch',
      type: 'jiuyou-all-group-capture',
      status: 'running',
      createdAt: '2026-10-09T00:00:00Z',
      finishedAt: null,
      message: '并发采集中',
      progress: 45,
      accountTotal: 32,
      accountCompleted: 12,
      accountSuccess: 12,
      accountFailed: 0,
      accountSkipped: 0,
      concurrency: 16,
      activeAccountCount: 7,
    }} />)
    expect(running).toContain('并发中 7/16')
    expect(running).toContain('正在并发采集')
  })
})

describe('Admin Jiuyou all-blocks progress', () => {
  it('shows an overall bar and one independent bar per block', () => {
    const markup = renderToStaticMarkup(<AdminJiuyouAllBlocksProgress job={{
      id: 'blocks-job', type: 'jiuyou-all-group-capture', blockMode: true, status: 'running',
      createdAt: '', finishedAt: null, message: '正在并发采集', progress: 40,
      accountTotal: 2, accountCompleted: 0, accountSuccess: 0, accountFailed: 0,
      accounts: [
        { index: 1, label: '区块一账号', status: 'running', progress: 60 },
        { index: 2, label: '区块二账号', status: 'success', progress: 100 },
      ],
    }} />)
    expect(markup).toContain('总进度 80%')
    expect(markup).toContain('区块 1 · 区块一账号')
    expect(markup).toContain('区块 2 · 区块二账号')
    expect(markup).toContain('aria-label="16战区采集总进度"')
    expect(markup).toContain('aria-label="区块1采集进度"')
    expect(markup).toContain('aria-label="区块2采集进度"')
    expect(markup.match(/<progress/g)).toHaveLength(3)
  })
})
