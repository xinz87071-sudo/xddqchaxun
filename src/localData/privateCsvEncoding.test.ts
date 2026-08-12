import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { decodeLocalCsvBuffer } from '../../server/csvEncoding.ts'

describe('private csv encoding', () => {
  it('decodes GBK/ANSI csv exported by spreadsheet apps', () => {
    const gbkName = Buffer.from([
      0xbd, 0xf0, 0xd0, 0xc7, 0x35, 0x2d, 0xcc, 0xa9, 0xcd, 0xfe, 0x31, 0x36,
    ])
    const buffer = Buffer.concat([
      Buffer.from('account_id,region_id,cross_server_name\ncross-408,408,'),
      gbkName,
      Buffer.from('\n'),
    ])

    expect(decodeLocalCsvBuffer(buffer)).toContain('金星5-泰威16')
  })
})
