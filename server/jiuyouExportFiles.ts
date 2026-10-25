import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const NAME = new RegExp(`^问鼎台-九幽分组-(\\d{4}-(?:0[1-9]|1[0-2]))-第([1-4])周-第([1-9]\\d?)战区(?:上半区|下半区|决赛)-${UUID}\\.json$`, 'i')

export function safeJiuyouExportRelativePath(value: unknown): string | null {
  if (typeof value !== 'string' || value.includes('\\')) return null
  const segments = value.split('/')
  if (segments.length !== 3) return null
  const match = segments[2].match(NAME)
  return match && segments[0] === match[1] && segments[1] === `week${match[2]}` ? value : null
}

export async function readJiuyouExportFile(root: string, jobId: string, job: Record<string, unknown>, maxBytes = 64 * 1024 * 1024) {
  if (!new RegExp(`^${UUID}$`, 'i').test(jobId)) throw new Error('采集任务编号无效')
  const relative = safeJiuyouExportRelativePath(job.exportRelativePath)
  if (job.exportRelativePath != null && !relative) throw new Error('采集包归档路径无效')
  const stored = typeof job.storedExportFileName === 'string' && NAME.test(job.storedExportFileName) ? job.storedExportFileName : null
  const candidates = relative ? [relative] : [...(stored ? [stored] : []), `${jobId}.json`]
  const resolvedRoot = await realpath(root)
  for (const candidate of candidates) {
    try {
      const resolved = await realpath(path.join(root, candidate))
      const within = path.relative(resolvedRoot, resolved)
      if (within.startsWith('..') || path.isAbsolute(within)) throw new Error('采集包路径超出归档目录')
      const info = await stat(resolved)
      if (!info.isFile() || info.size > maxBytes) throw new Error('本地采集包过大或不可读取')
      return await readFile(resolved)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
  throw new Error('本机采集包文件不存在')
}
