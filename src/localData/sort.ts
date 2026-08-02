function normalizedRegionId(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : Number.POSITIVE_INFINITY
}

function normalizedSortOrder(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : Number.POSITIVE_INFINITY
}

function normalizedServerRangeStart(value: unknown): number {
  const match = String(value ?? '').match(/(\d{6,})\s*[-–]/)
  return match ? Number(match[1]) : Number.POSITIVE_INFINITY
}

export function sortByCrossRegionId<T>(
  rows: readonly T[],
  getRegionId: (row: T) => unknown,
  getSortOrder?: (row: T) => unknown,
  getServerRange?: (row: T) => unknown,
): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const serverRangeDiff = normalizedServerRangeStart(getServerRange?.(a.row))
        - normalizedServerRangeStart(getServerRange?.(b.row))
      const orderDiff = normalizedSortOrder(getSortOrder?.(a.row))
        - normalizedSortOrder(getSortOrder?.(b.row))
      const regionDiff = normalizedRegionId(getRegionId(a.row)) - normalizedRegionId(getRegionId(b.row))
      return serverRangeDiff || orderDiff || regionDiff || a.index - b.index
    })
    .map((item) => item.row)
}
