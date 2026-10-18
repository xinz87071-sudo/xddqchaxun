import { deflateRawSync } from 'node:zlib'
import type { GuildOverviewCell, GuildOverviewSnapshot, GuildOverviewTable } from './guildOverview.ts'
import type { OverviewRecordSummary } from '../shared/guildOverviewRecords.ts'

const XML_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PACKAGE_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const MAX_TABLES = 32
const MAX_COLUMNS = 80
const MAX_ROWS_PER_TABLE = 2_000
const MAX_TOTAL_ROWS = 10_000
const MAX_CELL_CHARS = 8_192
const MAX_UNCOMPRESSED_BYTES = 16 * 1024 * 1024
const MAX_UINT32 = 0xffff_ffff

const ACTIVITY_NAMES = {
  wanmeng: '万盟争锋',
  weiyang: '未央仙境',
} as const

export class GuildOverviewExportError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'GuildOverviewExportError'
    this.status = status
    this.code = code
  }
}

function exportUnavailable(): GuildOverviewExportError {
  return new GuildOverviewExportError(503, 'overview_export_unavailable', '妖盟概览导出暂不可用')
}

function tableNotFound(): GuildOverviewExportError {
  return new GuildOverviewExportError(404, 'overview_table_not_found', '未找到指定的妖盟概览表格')
}

function xmlText(value: string): string {
  let safe = ''
  for (const character of value) {
    const code = character.codePointAt(0)!
    if (code === 0x9 || code === 0xa || code === 0xd
      || (code >= 0x20 && code <= 0xd7ff)
      || (code >= 0xe000 && code <= 0xfffd)
      || (code >= 0x10000 && code <= 0x10ffff)) {
      safe += character
    }
  }
  return safe
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function xmlAttribute(value: string): string {
  return xmlText(value).replace(/\r/g, '&#13;').replace(/\n/g, '&#10;').replace(/\t/g, '&#9;')
}

function points(value: string): string[] {
  return Array.from(value)
}

function truncatePoints(value: string, limit: number): string {
  return points(value).slice(0, limit).join('')
}

function cleanSheetName(value: string): string {
  let cleaned = ''
  for (const character of value) {
    const code = character.codePointAt(0)!
    cleaned += code < 0x20 || code === 0x7f || '\\/?*:[]'.includes(character) ? '-' : character
  }
  cleaned = cleaned.replace(/^'+|'+$/g, '').trim()
  return truncatePoints(cleaned || '数据', 31) || '数据'
}

function uniqueSheetName(value: string, used: Set<string>): string {
  const base = cleanSheetName(value)
  let result = base
  let suffixNumber = 2
  while (used.has(result.toLowerCase())) {
    const suffix = ` (${suffixNumber})`
    result = `${truncatePoints(base, 31 - points(suffix).length)}${suffix}`
    suffixNumber += 1
  }
  used.add(result.toLowerCase())
  return result
}

function sanitizeFilenamePart(value: string, fallback: string): string {
  let cleaned = ''
  for (const character of value) {
    const code = character.codePointAt(0)!
    cleaned += code < 0x20 || code === 0x7f || '<>:"/\\|?*'.includes(character) ? '-' : character
  }
  cleaned = cleaned.replace(/[. ]+$/g, '').trim()
  return truncatePoints(cleaned || fallback, 48) || fallback
}

function makeFilename(snapshot: GuildOverviewSnapshot, guildName: string, table?: GuildOverviewTable, record?: OverviewRecordSummary): string {
  const activityName = ACTIVITY_NAMES[snapshot.activity]
  const pieces = [
    sanitizeFilenamePart(guildName, '妖盟'),
    sanitizeFilenamePart(activityName, '活动'),
  ]
  if (record) {
    if (record.seasonName) pieces.push(sanitizeFilenamePart(record.seasonName, '赛季'))
    pieces.push(sanitizeFilenamePart(record.label, '期次'))
    if (record.startDate && record.endDate) pieces.push(`${record.startDate}_${record.endDate}`)
  }
  if (table) pieces.push(sanitizeFilenamePart(table.title, '表格'))
  pieces.push(sanitizeFilenamePart(snapshot.queriedAt, '查询时间'))
  return `${pieces.join('-')}.xlsx`
}

function columnName(index: number): string {
  let value = index
  let result = ''
  while (value > 0) {
    value -= 1
    result = String.fromCharCode(65 + (value % 26)) + result
    value = Math.floor(value / 26)
  }
  return result
}

function isSafeExcelNumber(value: number): boolean {
  if (!Number.isFinite(value)) return false
  if (Number.isInteger(value)) return Number.isSafeInteger(value) && Math.abs(value) < 1_000_000_000_000_000
  const mantissa = value.toString().split(/[eE]/, 1)[0].replace(/[-.]/g, '').replace(/^0+/, '')
  return mantissa.length <= 15
}

function inlineStringCell(reference: string, value: string, style?: number): string {
  const safe = xmlText(value)
  const preserve = /^\s|\s$|[\r\n\t]/.test(safe) ? ' xml:space="preserve"' : ''
  return `<c r="${reference}" t="inlineStr"${style ? ` s="${style}"` : ''}><is><t${preserve}>${safe}</t></is></c>`
}

function cellXml(reference: string, value: GuildOverviewCell, style?: number): string {
  if (value === null) return `<c r="${reference}"${style ? ` s="${style}"` : ''}/>`
  if (typeof value === 'string') return inlineStringCell(reference, value, style)
  if (isSafeExcelNumber(value)) return `<c r="${reference}"${style ? ` s="${style}"` : ''}><v>${String(value)}</v></c>`
  return inlineStringCell(reference, String(value), style)
}

interface ExportSheet {
  name: string
  columns: string[]
  rows: GuildOverviewCell[][]
  widths?: number[]
  wrapData?: boolean
}

function measureColumnWidth(columns: string[], rows: GuildOverviewCell[][], index: number): number {
  const values: Array<string | number | null> = [columns[index], ...rows.map((row) => row[index])]
  let width = 10
  for (const value of values) {
    if (value === null || value === undefined) continue
    const text = String(value)
    let displayWidth = 0
    for (const character of text) displayWidth += character.codePointAt(0)! > 0xff ? 2 : 1
    width = Math.max(width, displayWidth + 2)
  }
  return Math.min(48, width)
}

function displayWidth(value: string): number {
  let width = 0
  for (const character of value) width += character.codePointAt(0)! > 0xff ? 2 : 1
  return width
}

function estimateWrappedHeight(value: GuildOverviewCell, columnWidth: number): number {
  if (value === null) return 18
  const lines = String(value).split(/\r\n|\r|\n/)
  const lineCapacity = Math.max(1, columnWidth - 2)
  const wrappedLines = lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(displayWidth(line) / lineCapacity)), 0)
  return Math.min(409, Math.max(18, wrappedLines * 18))
}

function worksheetXml(sheet: ExportSheet): string {
  const columnCount = sheet.columns.length
  const lastColumn = columnName(columnCount)
  const lastRow = Math.max(1, sheet.rows.length + 1)
  const dimension = columnCount ? `A1:${lastColumn}${lastRow}` : 'A1'
  const cols = columnCount
    ? `<cols>${sheet.columns.map((_, index) => {
      const width = sheet.widths?.[index] ?? measureColumnWidth(sheet.columns, sheet.rows, index)
      return `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"/>`
    }).join('')}</cols>`
    : ''

  let sheetData = ''
  if (columnCount) {
    const header = sheet.columns.map((value, index) => inlineStringCell(`${columnName(index + 1)}1`, value, 1)).join('')
    sheetData = `<row r="1" ht="22" customHeight="1">${header}</row>`
    for (let rowIndex = 0; rowIndex < sheet.rows.length; rowIndex += 1) {
      const rowNumber = rowIndex + 2
      const row = sheet.rows[rowIndex]
      const cells = row.map((value, columnIndex) => cellXml(
        `${columnName(columnIndex + 1)}${rowNumber}`,
        value,
        sheet.wrapData && columnIndex === 1 ? 2 : undefined,
      )).join('')
      if (sheet.wrapData) {
        const rowHeight = estimateWrappedHeight(row[1] ?? null, sheet.widths?.[1] ?? 72)
        sheetData += `<row r="${rowNumber}" ht="${rowHeight}" customHeight="1">${cells}</row>`
      } else {
        sheetData += `<row r="${rowNumber}">${cells}</row>`
      }
    }
  }
  const autoFilter = columnCount ? `<autoFilter ref="A1:${lastColumn}${lastRow}"/>` : ''

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${XML_NS}"><dimension ref="${dimension}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="18"/>${cols}<sheetData>${sheetData}</sheetData>${autoFilter}<pageMargins left="0.25" right="0.25" top="0.5" bottom="0.5" header="0.2" footer="0.2"/></worksheet>`
}

function stylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="${XML_NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF167C72"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>`
}

function workbookXml(sheets: ExportSheet[]): string {
  const sheetEntries = sheets.map((sheet, index) => `<sheet name="${xmlAttribute(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${XML_NS}" xmlns:r="${REL_NS}"><bookViews><workbookView activeTab="0"/></bookViews><sheets>${sheetEntries}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`
}

function workbookRelationshipsXml(sheetCount: number): string {
  const worksheets = Array.from({ length: sheetCount }, (_, index) => `<Relationship Id="rId${index + 1}" Type="${REL_NS}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join('')
  const stylesId = `rId${sheetCount + 1}`
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${PACKAGE_REL_NS}">${worksheets}<Relationship Id="${stylesId}" Type="${REL_NS}/styles" Target="styles.xml"/></Relationships>`
}

function contentTypesXml(sheetCount: number): string {
  const sheets = Array.from({ length: sheetCount }, (_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets}</Types>`
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let value = n
    for (let bit = 0; bit < 8; bit += 1) value = (value & 1) ? (0xedb8_8320 ^ (value >>> 1)) : (value >>> 1)
    table[n] = value >>> 0
  }
  return table
})()

function crc32(data: Buffer): number {
  let crc = 0xffff_ffff
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffff_ffff) >>> 0
}

interface ZipEntry {
  name: string
  data: Buffer
}

function writeZip(entries: ZipEntry[]): Buffer {
  if (entries.length > 0xffff) throw exportUnavailable()
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let localOffset = 0

  for (const entry of entries) {
    const fileName = Buffer.from(entry.name, 'utf8')
    const compressed = deflateRawSync(entry.data, { level: 6 })
    const crc = crc32(entry.data)
    if (entry.data.length > MAX_UINT32 || compressed.length > MAX_UINT32 || fileName.length > 0xffff || localOffset > MAX_UINT32) {
      throw exportUnavailable()
    }

    const local = Buffer.alloc(30 + fileName.length)
    local.writeUInt32LE(0x0403_4b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0x0021, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(fileName.length, 26)
    local.writeUInt16LE(0, 28)
    fileName.copy(local, 30)
    locals.push(local, compressed)

    const central = Buffer.alloc(46 + fileName.length)
    central.writeUInt32LE(0x0201_4b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0x0021, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(entry.data.length, 24)
    central.writeUInt16LE(fileName.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(localOffset, 42)
    fileName.copy(central, 46)
    centrals.push(central)
    localOffset += local.length + compressed.length
  }

  const centralDirectory = Buffer.concat(centrals)
  if (localOffset > MAX_UINT32 || centralDirectory.length > MAX_UINT32) throw exportUnavailable()
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x0605_4b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralDirectory.length, 12)
  end.writeUInt32LE(localOffset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...locals, centralDirectory, end])
}

function validateSnapshot(snapshot: GuildOverviewSnapshot, guildName: string): void {
  if (!snapshot || typeof snapshot !== 'object'
    || (snapshot.activity !== 'wanmeng' && snapshot.activity !== 'weiyang')
    || !Number.isSafeInteger(snapshot.regionId) || snapshot.regionId <= 0
    || typeof snapshot.unionId !== 'string' || !snapshot.unionId.trim() || snapshot.unionId.length > 128
    || typeof snapshot.queriedAt !== 'string' || snapshot.queriedAt.length > 64 || !Number.isFinite(Date.parse(snapshot.queriedAt))
    || (snapshot.roundId !== null && (typeof snapshot.roundId !== 'string' || snapshot.roundId.length > 160))
    || typeof snapshot.roundLabel !== 'string' || snapshot.roundLabel.length > 300
    || !Array.isArray(snapshot.warnings) || snapshot.warnings.length > 64
    || !Array.isArray(snapshot.tables) || snapshot.tables.length > MAX_TABLES
    || typeof guildName !== 'string' || !guildName.trim() || guildName.length > 160) {
    throw exportUnavailable()
  }

  const tableIds = new Set<string>()
  let totalRows = 0
  for (const warning of snapshot.warnings) {
    if (typeof warning !== 'string' || warning.length > 2_000) throw exportUnavailable()
  }
  for (const table of snapshot.tables) {
    if (!table || typeof table !== 'object'
      || typeof table.id !== 'string' || !table.id || table.id.length > 160 || tableIds.has(table.id)
      || typeof table.title !== 'string' || table.title.length > 300
      || !Array.isArray(table.columns) || table.columns.length > MAX_COLUMNS
      || !Array.isArray(table.rows) || table.rows.length > MAX_ROWS_PER_TABLE) {
      throw exportUnavailable()
    }
    tableIds.add(table.id)
    for (const column of table.columns) {
      if (typeof column !== 'string' || column.length > 300) throw exportUnavailable()
    }
    if (table.columns.length === 0 && table.rows.length > 0) throw exportUnavailable()
    totalRows += table.rows.length
    if (totalRows > MAX_TOTAL_ROWS) throw exportUnavailable()
    for (const row of table.rows) {
      if (!Array.isArray(row) || row.length !== table.columns.length) throw exportUnavailable()
      for (const cell of row) {
        if (cell !== null && typeof cell !== 'string' && typeof cell !== 'number') throw exportUnavailable()
        if (typeof cell === 'string' && cell.length > MAX_CELL_CHARS) throw exportUnavailable()
        if (typeof cell === 'number' && !Number.isFinite(cell)) throw exportUnavailable()
      }
    }
  }

  try {
    if (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > 2 * 1024 * 1024) throw exportUnavailable()
  } catch (error) {
    if (error instanceof GuildOverviewExportError) throw error
    throw exportUnavailable()
  }
}

function tableSheet(table: GuildOverviewTable, usedNames: Set<string>): ExportSheet {
  return {
    name: uniqueSheetName(table.title, usedNames),
    columns: table.columns,
    rows: table.rows,
  }
}

function informationSheet(snapshot: GuildOverviewSnapshot, guildName: string, record?: OverviewRecordSummary): ExportSheet {
  const rows: GuildOverviewCell[][] = record ? [
    ['妖盟', guildName],
    ['活动', ACTIVITY_NAMES[snapshot.activity]],
    ['最后成功查询时间', snapshot.queriedAt],
  ] : [
    ['妖盟', guildName],
    ['活动', ACTIVITY_NAMES[snapshot.activity]],
    ['目标 Region', snapshot.regionId],
    ['目标 Union', snapshot.unionId],
    ['queriedAt', snapshot.queriedAt],
    ['roundId', snapshot.roundId],
    ['roundLabel', snapshot.roundLabel],
  ]
  if (record) {
    rows.push(
      ['期次／轮次', record.label],
      ['活动开始日期（北京时间）', record.startDate ?? '待设置'],
      ['活动结束日期（北京时间，含当天）', record.endDate ?? '待设置'],
      ['日期来源', record.legacy ? '旧快照，待手动设置' : '手动设置'],
    )
    if (record.seasonName) rows.push(['赛季', record.seasonName],
      ['赛季开始日期', record.seasonStartDate], ['赛季结束日期', record.seasonEndDate])
  }
  if (snapshot.warnings.length) {
    for (const warning of snapshot.warnings) rows.push([record ? '注意事项' : 'warnings', warning])
  } else {
    rows.push([record ? '注意事项' : 'warnings', '无'])
  }
  rows.push(['说明', record
    ? '所选活动档案的最后成功采集数据，不代表最终结算；日期由用户手动设置，导出不发起游戏请求'
    : '最近成功快照，不代表实时；导出全表不受页面搜索影响'])
  return {
    name: '导出说明',
    columns: ['项目', '内容'],
    rows,
    widths: [18, 72],
    wrapData: true,
  }
}

function buildWorkbook(sheets: ExportSheet[]): Buffer {
  const entries: ZipEntry[] = [
    { name: '[Content_Types].xml', data: Buffer.from(contentTypesXml(sheets.length), 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${PACKAGE_REL_NS}"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml(sheets), 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRelationshipsXml(sheets.length), 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(stylesXml(), 'utf8') },
  ]
  for (let index = 0; index < sheets.length; index += 1) {
    entries.push({ name: `xl/worksheets/sheet${index + 1}.xml`, data: Buffer.from(worksheetXml(sheets[index]), 'utf8') })
  }
  const uncompressedBytes = entries.reduce((sum, entry) => sum + entry.data.length, 0)
  if (uncompressedBytes > MAX_UNCOMPRESSED_BYTES) throw exportUnavailable()
  return writeZip(entries)
}

/** Build an OOXML XLSX entirely in memory from a previously projected successful snapshot. */
export function buildGuildOverviewExport(
  snapshot: GuildOverviewSnapshot,
  guildName: string,
  tableId?: string,
  record?: OverviewRecordSummary,
): { body: Buffer; filename: string } {
  validateSnapshot(snapshot, guildName)
  if (record && (record.activity !== snapshot.activity || typeof record.label !== 'string' || !record.label.trim()
    || record.label.length > 80 || typeof record.legacy !== 'boolean'
    || (record.startDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(record.startDate))
    || (record.endDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(record.endDate))
    || (record.startDate && record.endDate && record.startDate > record.endDate))) throw exportUnavailable()

  const selectedTable = tableId === undefined ? undefined : snapshot.tables.find((table) => table.id === tableId)
  if (tableId !== undefined && !selectedTable) throw tableNotFound()

  // Reserve the final metadata tab name so a source table cannot take its name.
  const usedNames = new Set<string>(['导出说明'])
  const sheets: ExportSheet[] = tableId === undefined
    ? snapshot.tables.map((table) => tableSheet(table, usedNames))
    : [tableSheet(selectedTable!, usedNames)]
  sheets.push(informationSheet(snapshot, guildName, record))

  return {
    body: buildWorkbook(sheets),
    filename: makeFilename(snapshot, guildName, selectedTable, record),
  }
}
