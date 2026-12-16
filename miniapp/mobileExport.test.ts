import fs from 'node:fs'
import vm from 'node:vm'
import { expect, it, vi } from 'vitest'

function load(wx = {}, download = vi.fn()) {
  const module = { exports: {} as any }
  vm.runInNewContext(fs.readFileSync(new URL('./services/mobileExport.js', import.meta.url), 'utf8'), {
    module, wx, require: () => ({ download }),
  })
  return module.exports
}

it('encodes Chinese CSV, quotes/newlines, and untrusted spreadsheet formulas', () => {
  const { encodeCsv } = load()
  expect(encodeCsv([['名称', '甲,"乙"\n丙', '  =1+1', -2, null]])).toBe(
    '\ufeff"名称","甲,""乙""\n丙","\'  =1+1","-2",""\r\n',
  )
})

it('downloads only approved export scopes and forwards the XLSX with its name', async () => {
  const download = vi.fn().mockResolvedValue('/tmp/workbook')
  const shareFileMessage = vi.fn(({ success }) => success())
  const { shareGuildMembers, guildExportOptions } = load({ shareFileMessage }, download)
  expect(guildExportOptions({ canExportMembers: false, exportOptions: [{ scope: 'self' }] })).toEqual([])
  const options = guildExportOptions({ canExportMembers: true, exportOptions: [{ scope: 'self', label: '本盟' }, { scope: 'unknown' }] })
  expect(options).toEqual([{ scope: 'self', label: '本盟' }])
  await expect(shareGuildMembers(12, '34', 'next', options, '测试')).rejects.toThrow()
  expect(download).not.toHaveBeenCalled()
  await shareGuildMembers(12, '34', 'self', options, '测试')
  expect(download).toHaveBeenCalledWith('/api/mini/data/cross/12/union/34/export?scope=self')
  expect(shareFileMessage).toHaveBeenCalledWith(expect.objectContaining({ filePath: '/tmp/workbook', fileName: '测试-本盟.xlsx' }))
})

it('offers clipboard fallback on CSV share failure, but not on cancel', async () => {
  const showModal = vi.fn(({ success }) => success({ confirm: true }))
  const setClipboardData = vi.fn(({ success }) => success())
  const shareFileMessage = vi.fn(({ fail }) => fail({ errMsg: 'shareFileMessage:fail unsupported' }))
  const writeFile = vi.fn(({ success }) => success())
  const { shareCsv } = load({ env: { USER_DATA_PATH: '/user' }, getFileSystemManager: () => ({ writeFile }),
    showModal, setClipboardData, shareFileMessage })
  await shareCsv('对比.csv', [['属性','甲'], ['增伤','100%']])
  expect(setClipboardData).toHaveBeenCalledWith(expect.objectContaining({ data: '属性\t甲\n增伤\t100%' }))
  shareFileMessage.mockImplementation(({ fail }) => fail({ errMsg: 'shareFileMessage:fail cancel' }))
  await expect(shareCsv('对比.csv', [['属性']])).rejects.toMatchObject({ errMsg: expect.stringContaining('cancel') })
  expect(showModal).toHaveBeenCalledTimes(1)
})

it('exports the native canvas as PNG and previews it if sharing fails', async () => {
  const ctx = { fillRect: vi.fn(), fillText: vi.fn() }
  const canvas = { getContext: () => ctx }
  const canvasToTempFilePath = vi.fn(({ success }) => success({ tempFilePath: '/tmp/result.png' }))
  const previewImage = vi.fn(({ success }) => success())
  const { shareComparisonImage } = load({ canvasToTempFilePath, previewImage,
    showShareImageMenu: ({ fail }: any) => fail({ errMsg: 'showShareImageMenu:fail unsupported' }),
    createSelectorQuery: () => ({
      select: (selector: string) => {
        expect(selector).toBe('#comparison-export-canvas')
        return { fields: (_opts: unknown, callback: (result: unknown) => void) => callback({ node: canvas }) }
      },
      exec() {},
    }) })
  await shareComparisonImage('对比', ['属性', '甲'], [['增伤', '100%']])
  expect(canvasToTempFilePath).toHaveBeenCalledWith(expect.objectContaining({ canvas, fileType: 'png' }))
  expect(ctx.fillText).toHaveBeenCalledWith('100%', expect.any(Number), expect.any(Number), expect.any(Number))
  expect(previewImage).toHaveBeenCalledWith(expect.objectContaining({ urls: ['/tmp/result.png'] }))
})

it('opens an XLSX through the document viewer when file sharing fails', async () => {
  const download = vi.fn().mockResolvedValue('/tmp/download')
  const copyFile = vi.fn(({ success }) => success())
  const openDocument = vi.fn(({ success }) => success())
  const { shareGuildMembers } = load({ env: { USER_DATA_PATH: '/user' }, getFileSystemManager: () => ({ copyFile }),
    shareFileMessage: ({ fail }: any) => fail({ errMsg: 'shareFileMessage:fail unsupported' }), openDocument }, download)
  await shareGuildMembers(1, '123', 'self', [{ scope: 'self', label: '本盟' }], '测试')
  expect(copyFile).toHaveBeenCalledWith(expect.objectContaining({ srcPath: '/tmp/download', destPath: expect.stringMatching(/\.xlsx$/) }))
  expect(openDocument).toHaveBeenCalledWith(expect.objectContaining({ filePath: expect.stringMatching(/\.xlsx$/), fileType: 'xlsx', showMenu: true }))
})
