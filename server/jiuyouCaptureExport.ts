import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { importJiuyouLocalPackage, type JiuyouCapture } from './jiuyou.ts'
import { safeJiuyouExportRelativePath } from './jiuyouExportFiles.ts'

const LEGACY_FILE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/i
const MAX_ORIGINAL_BYTES = 4 * 1024 * 1024

function withinRoot(root: string, file: string) {
  const relative = path.relative(root, file)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

function groupIdentities(capture: JiuyouCapture) {
  return capture.groups.map(group => `${group.gameType}:${group.groupId}`).sort()
}

function comparableCaptureData(capture: JiuyouCapture) {
  return JSON.stringify({
    createdAt: new Date(capture.createdAt).getTime(),
    primaryGameType: capture.primaryGameType,
    primaryGroupId: capture.primaryGroupId,
    resultWeekIndex: capture.resultWeekIndex,
    hasSettledScores: capture.hasSettledScores,
    groups: [...capture.groups]
      .sort((left, right) => left.gameType - right.gameType || left.groupId - right.groupId)
      .map(group => ({
        gameType: group.gameType,
        groupId: group.groupId,
        tier: group.tier,
        alliances: [...group.alliances]
          .sort((left, right) => left.seedRank - right.seedRank || left.unionId.localeCompare(right.unionId))
          .map(alliance => ({
            seedRank: alliance.seedRank,
            unionId: alliance.unionId,
            name: alliance.name,
            leaderName: alliance.leaderName,
            power: alliance.power,
            score: alliance.score,
            overallRank: alliance.overallRank,
            groupRank: alliance.groupRank,
            cityScore: alliance.cityScore,
            finalRank: alliance.finalRank,
            weeklyPoints: alliance.weeklyPoints,
          })),
      })),
  })
}

/** Look only in the legacy root and this record's month/week archive. */
async function findOriginal(capture: JiuyouCapture, exportsRoot: string): Promise<Buffer | null> {
  if (!/^\d{4}-(?:0[1-9]|1[0-2])$/.test(capture.eventMonth)
    || !Number.isInteger(capture.weekIndex) || capture.weekIndex < 1 || capture.weekIndex > 4
    || !capture.groups.length) return null
  const root = await realpath(exportsRoot).catch(() => null)
  if (!root) return null
  const weekDirectory = `${capture.eventMonth}/week${capture.weekIndex}`
  const candidates: Array<{ file: string; modified: number }> = []
  for (const relativeDirectory of ['', weekDirectory]) {
    const directory = await realpath(path.join(root, relativeDirectory)).catch(() => null)
    if (!directory || !withinRoot(root, directory)) continue
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.isFile()) continue
      const namedPackage = safeJiuyouExportRelativePath(`${weekDirectory}/${entry.name}`) !== null
      if (!namedPackage && (relativeDirectory !== '' || !LEGACY_FILE.test(entry.name))) continue
      const file = await realpath(path.join(directory, entry.name)).catch(() => null)
      if (!file || !withinRoot(root, file)) continue
      const info = await stat(file).catch(() => null)
      if (info?.isFile() && info.size > 0 && info.size <= MAX_ORIGINAL_BYTES) {
        candidates.push({ file, modified: info.mtimeMs })
      }
    }
  }
  // Newer complete captures win; paths break timestamp ties deterministically.
  candidates.sort((a, b) => b.modified - a.modified || a.file.localeCompare(b.file))
  const expectedGroups = groupIdentities(capture)
  for (const candidate of candidates) {
    try {
      const body = await readFile(candidate.file)
      if (body.length > MAX_ORIGINAL_BYTES) continue
      const payload: unknown = JSON.parse(body.toString('utf8').replace(/^\uFEFF/, ''))
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)
        || (payload as Record<string, unknown>).format !== 'wendingtai-jiuyou-import'
        || (payload as Record<string, unknown>).version !== 1) continue
      // The strict importer rejects all credential/session fields, including nested extras.
      const original = importJiuyouLocalPackage({ version: 1, captures: [] }, payload, { id: capture.id }).capture
      if (original.eventMonth !== capture.eventMonth || original.weekIndex !== capture.weekIndex) continue
      const keys = groupIdentities(original)
      if (keys.length !== expectedGroups.length || keys.some((key, index) => key !== expectedGroups[index])) continue
      if (comparableCaptureData(original) !== comparableCaptureData(capture)) continue
      return body
    } catch {
      // Corrupt, unsafe and unrelated archives must never be passed through as originals.
    }
  }
  return null
}

function storedBusinessCapture(capture: JiuyouCapture) {
  return {
    id: capture.id, eventMonth: capture.eventMonth, weekIndex: capture.weekIndex,
    resultWeekIndex: capture.resultWeekIndex, createdAt: capture.createdAt,
    reviewedAt: capture.reviewedAt, publishedAt: capture.publishedAt ?? null,
    status: capture.status, zone: capture.zone, half: capture.half,
    detectedZone: capture.detectedZone, detectedHalf: capture.detectedHalf,
    primaryGameType: capture.primaryGameType, primaryGroupId: capture.primaryGroupId,
    hasSettledScores: capture.hasSettledScores,
    ...(capture.finalSettlementVerifiedAt ? { finalSettlementVerifiedAt: capture.finalSettlementVerifiedAt } : {}),
    groups: capture.groups.map(group => ({
      gameType: group.gameType, groupId: group.groupId, groupLabel: group.groupLabel, tier: group.tier,
      alliances: group.alliances.map(alliance => ({
        seedRank: alliance.seedRank, unionId: alliance.unionId, name: alliance.name,
        leaderName: alliance.leaderName, power: alliance.power, score: alliance.score,
        overallRank: alliance.overallRank,
        ...(alliance.groupRank != null ? { groupRank: alliance.groupRank } : {}),
        ...(alliance.cityScore != null ? { cityScore: alliance.cityScore } : {}),
        ...(alliance.finalRank !== undefined ? { finalRank: alliance.finalRank } : {}),
        ...(alliance.weeklyPoints !== undefined ? { weeklyPoints: alliance.weeklyPoints } : {}),
      })),
      ...(group.factions ? { factions: group.factions.map(faction => ({
        label: faction.label, unionIds: [...faction.unionIds], neutral: faction.neutral,
      })) } : {}),
    })),
  }
}

export async function buildJiuyouCaptureJsonExport(
  capture: JiuyouCapture,
  { exportsRoot, now = new Date().toISOString() }: { exportsRoot: string; now?: string },
): Promise<{ body: Buffer; filename: string; source: 'original' | 'stored' }> {
  const original = await findOriginal(capture, exportsRoot)
  const source = original ? 'original' : 'stored'
  const half = capture.half === 'upper' ? '上半区' : capture.half === 'lower' ? '下半区' : '决赛'
  const filename = `问鼎台-九幽分组-${capture.eventMonth}-第${capture.weekIndex}周-第${capture.zone}战区${half}-${original ? '原始采集' : '入库数据'}.json`
    .replace(/[\\/]/g, '_').replaceAll('\r', '_').replaceAll('\n', '_').replaceAll('\0', '_')
  const body = original ?? Buffer.from(JSON.stringify({
    format: 'wendingtai-jiuyou-capture-export', version: 1, exportedAt: now,
    source, originalAvailable: false,
    notice: '原始采集文件未保留或不可用，以下为当前入库数据，不是原文件。可通过九幽管理的“导入 JSON”回导。',
    capture: storedBusinessCapture(capture),
  }, null, 2))
  return { body, filename, source }
}
