/** Decode UTF-8 first, then fall back to Windows spreadsheet GBK/ANSI CSV. */
export function decodeLocalCsvBuffer(buffer: Uint8Array): string {
  const bytes = Uint8Array.from(buffer)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
  } catch {
    return new TextDecoder('gb18030').decode(bytes).replace(/^\uFEFF/, '')
  }
}
