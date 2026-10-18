import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import type { GuildOverviewSnapshot } from './guildOverview.ts'
import { buildGuildOverviewExport } from './guildOverviewExport.ts'

const PYTHON_READONLY_CHECK = String.raw`
import io, json, sys, zipfile, xml.etree.ElementTree as ET
from openpyxl import load_workbook
sys.stdout.reconfigure(encoding='utf-8')

data = sys.stdin.buffer.read()
with zipfile.ZipFile(io.BytesIO(data)) as archive:
    assert archive.testzip() is None
    assert '[Content_Types].xml' in archive.namelist()
    assert 'xl/workbook.xml' in archive.namelist()
    sheet_xmls = [archive.read(name) for name in archive.namelist() if name.startswith('xl/worksheets/sheet')]
book = load_workbook(io.BytesIO(data), read_only=True, data_only=False)
result = {'sheets': []}
ns = {'x': 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
for index, sheet in enumerate(book.worksheets, 1):
    root = ET.fromstring(sheet_xmls[index - 1])
    pane = root.find('.//x:pane', ns)
    auto_filter = root.find('x:autoFilter', ns)
    result['sheets'].append({
        'name': sheet.title,
        'rows': [
            [{'value': cell.value, 'type': cell.data_type} for cell in row]
            for row in sheet.iter_rows()
        ],
        'freeze': pane.attrib.get('topLeftCell') if pane is not None else None,
        'filter': auto_filter.attrib.get('ref') if auto_filter is not None else None,
    })
print(json.dumps(result, ensure_ascii=False))
`

function inspectWithPython(body: Buffer) {
  const result = spawnSync(process.env.PYTHON ?? 'python', ['-c', PYTHON_READONLY_CHECK], {
    input: body,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Python XLSX validation failed: ${result.stderr}`)
  return JSON.parse(result.stdout) as {
    sheets: Array<{
      name: string
      rows: Array<Array<{ value: string | number | null; type: string }>>
      freeze: string | null
      filter: string | null
    }>
  }
}

function makeSnapshot(overrides: Partial<GuildOverviewSnapshot> = {}): GuildOverviewSnapshot {
  return {
    activity: 'wanmeng',
    regionId: 411,
    unionId: 'union-00411',
    queriedAt: '2026-10-16T01:02:03.000Z',
    roundId: '20261016',
    roundLabel: '第 10 期',
    tables: [
      {
        id: 'rank-a',
        title: '排名/总榜:*',
        columns: ['名次', '玩家ID', '数值', '文本'],
        rows: [
          [1, '0000123456789', 987654321, '=1+1'],
          [2, '900719925474099312345', -42, '+cmd|x'],
          [3, 'player-03', null, '@SUM(A1:A2)'],
        ],
      },
      {
        id: 'rank-b',
        title: '排名/总榜:*',
        columns: ['类别', '顺序'],
        rows: [['仙', 1], ['玄', 2], ['尘', 3]],
      },
    ],
    warnings: ['样例警告 & <safe>'],
    ...overrides,
  }
}

describe('guild overview XLSX export', () => {
  it('exports the selected manual dates, season and round without inventing recurrence', () => {
    const snapshot = makeSnapshot()
    const result = buildGuildOverviewExport(snapshot, '测试妖盟', undefined, {
      id: '00000000-0000-4000-8000-000000000001', activity: 'wanmeng', label: '第九轮',
      startDate: '2026-10-15', endDate: '2026-10-17', seasonName: '秋季赛',
      seasonStartDate: '2026-10-01', seasonEndDate: '2026-11-15',
      createdAt: snapshot.queriedAt, updatedAt: snapshot.queriedAt, queriedAt: snapshot.queriedAt, legacy: false,
    })
    const info = inspectWithPython(result.body).sheets.at(-1)!.rows.map(row => row.map(cell => cell.value))
    expect(info).toContainEqual(['期次／轮次', '第九轮'])
    expect(info).toContainEqual(['活动开始日期（北京时间）', '2026-10-15'])
    expect(info).toContainEqual(['活动结束日期（北京时间，含当天）', '2026-10-17'])
    expect(info).toContainEqual(['赛季', '秋季赛'])
    expect(info).toContainEqual(['赛季开始日期', '2026-10-01'])
    expect(info).toContainEqual(['赛季结束日期', '2026-11-15'])
    expect(info).toContainEqual(['日期来源', '手动设置'])
    expect(result.filename).toContain('秋季赛-第九轮-2026-10-15_2026-10-17')
  })
  it('builds a valid multi-sheet workbook with exact row order, safe string types, metadata, and sanitized sheet names', () => {
    const result = buildGuildOverviewExport(makeSnapshot(), '测试妖盟')
    const workbook = inspectWithPython(result.body)

    expect(workbook.sheets.map((sheet) => sheet.name)).toEqual(['排名-总榜--', '排名-总榜-- (2)', '导出说明'])
    expect(workbook.sheets.at(-1)?.rows.map((row) => row.map((cell) => cell.value))).toContainEqual(['roundLabel', '第 10 期'])
    expect(workbook.sheets.at(-1)?.rows.map((row) => row.map((cell) => cell.value))).toContainEqual(['warnings', '样例警告 & <safe>'])
    expect(workbook.sheets.at(-1)?.rows.map((row) => row.map((cell) => cell.value))).toContainEqual([
      '说明', '最近成功快照，不代表实时；导出全表不受页面搜索影响',
    ])

    const dataSheet = workbook.sheets[0]
    expect(dataSheet.freeze).toBe('A2')
    expect(dataSheet.filter).toBe('A1:D4')
    expect(dataSheet.rows[1].map((cell) => cell.value)).toEqual([1, '0000123456789', 987654321, '=1+1'])
    expect(dataSheet.rows[1].map((cell) => cell.type)).toEqual(['n', 's', 'n', 's'])
    expect(dataSheet.rows[2][1]).toEqual({ value: '900719925474099312345', type: 's' })
    expect(dataSheet.rows[2][3]).toEqual({ value: '+cmd|x', type: 's' })
    expect(dataSheet.rows[3][2]).toEqual({ value: null, type: 'n' })
    expect(dataSheet.rows[3][3]).toEqual({ value: '@SUM(A1:A2)', type: 's' })
    expect(workbook.sheets[1].rows.slice(1).map((row) => row[0].value)).toEqual(['仙', '玄', '尘'])
    expect(result.filename).toMatch(/\.xlsx$/)
    expect(result.filename).not.toMatch(/[<>:"/\\|?*\r\n]/)
  })

  it('exports one selected table plus the final information sheet and keeps file names path/CRLF safe', () => {
    const result = buildGuildOverviewExport(makeSnapshot(), '../妖盟\r\nInjected', 'rank-b')
    const workbook = inspectWithPython(result.body)

    expect(workbook.sheets.map((sheet) => sheet.name)).toEqual(['排名-总榜--', '导出说明'])
    expect(workbook.sheets[0].rows.slice(1).map((row) => row[0].value)).toEqual(['仙', '玄', '尘'])
    expect(result.filename).not.toMatch(/[<>:"/\\|?*\r\n]/)
    expect(result.filename).toMatch(/\.xlsx$/)
  })

  it('reports an unknown table with the fixed safe 404 error', () => {
    expect(() => buildGuildOverviewExport(makeSnapshot(), '测试妖盟', 'missing')).toThrowError(
      expect.objectContaining({
        name: 'GuildOverviewExportError',
        status: 404,
        code: 'overview_table_not_found',
        message: '未找到指定的妖盟概览表格',
      }),
    )
  })

  it('writes a legal header-only sheet for a table with zero data rows', () => {
    const snapshot = makeSnapshot({
      tables: [{ id: 'empty', title: '空表', columns: ['名次', '玩家ID'], rows: [] }],
      warnings: [],
    })
    const workbook = inspectWithPython(buildGuildOverviewExport(snapshot, '测试妖盟').body)

    expect(workbook.sheets).toHaveLength(2)
    expect(workbook.sheets[0].rows).toEqual([[{ value: '名次', type: 's' }, { value: '玩家ID', type: 's' }]])
    expect(workbook.sheets[0].filter).toBe('A1:B1')
    expect(workbook.sheets[0].freeze).toBe('A2')
    expect(workbook.sheets[1].rows.map((row) => row.map((cell) => cell.value))).toContainEqual(['warnings', '无'])
  })

  it('removes XML-forbidden controls from text and still stores formula-looking values as strings', () => {
    const snapshot = makeSnapshot({
      tables: [{ id: 'injection', title: "'Bad[Title]'", columns: ['文本'], rows: [['=1\u0001+1']] }],
    })
    const workbook = inspectWithPython(buildGuildOverviewExport(snapshot, '测试妖盟').body)

    expect(workbook.sheets[0].name).toBe('Bad-Title-')
    expect(workbook.sheets[0].rows[1][0]).toEqual({ value: '=1+1', type: 's' })
  })
})
