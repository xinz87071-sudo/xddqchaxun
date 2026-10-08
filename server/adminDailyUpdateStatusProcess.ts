import { existsSync } from 'node:fs'
import { queryAdminDailyUpdateStatus } from './adminDailyUpdateStatus.ts'
import type {
  AdminAllianceTarget,
  AdminDailyUpdateEvidence,
} from './adminDailyUpdateStatus.ts'

const MAX_STDIN_BYTES = 4 * 1024 * 1024
const MAX_TARGETS = 20_000

interface ProcessRequest {
  dbPath: string
  targets: AdminAllianceTarget[]
  today?: string
  evidence?: AdminDailyUpdateEvidence
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function validDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
}

function validateRequest(value: unknown): ProcessRequest | null {
  if (!isRecord(value)) return null
  if (typeof value.dbPath !== 'string' || !value.dbPath.trim() || value.dbPath.length > 32_768) return null
  if (!Array.isArray(value.targets) || value.targets.length > MAX_TARGETS) return null
  if (value.today !== undefined && !validDate(value.today)) return null
  if (value.evidence !== undefined && !isRecord(value.evidence)) return null

  for (const target of value.targets) {
    if (!isRecord(target)) return null
    if (!Number.isInteger(target.regionId) || Number(target.regionId) <= 0) return null
    if (typeof target.unionId !== 'string' || !target.unionId.trim() || target.unionId.length > 4_096) return null
    if (target.regionName !== undefined && (typeof target.regionName !== 'string' || target.regionName.length > 4_096)) return null
    if (target.allianceName !== undefined && (typeof target.allianceName !== 'string' || target.allianceName.length > 4_096)) return null
  }

  return value as unknown as ProcessRequest
}

function readBoundedStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let byteLength = 0
    let exceeded = false

    process.stdin.on('data', (chunk: Buffer | string) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      byteLength += buffer.byteLength
      if (byteLength > MAX_STDIN_BYTES) {
        exceeded = true
        chunks.length = 0
      } else if (!exceeded) {
        chunks.push(buffer)
      }
    })
    process.stdin.once('error', () => reject(new Error('stdin')))
    process.stdin.once('end', () => {
      if (exceeded) {
        reject(new Error('input-limit'))
        return
      }
      resolve(Buffer.concat(chunks, byteLength).toString('utf8'))
    })
  })
}

async function main() {
  try {
    const raw = await readBoundedStdin()
    const request = validateRequest(JSON.parse(raw) as unknown)
    if (!request) throw new Error('invalid-request')
    if (request.targets.length && !existsSync(request.dbPath)) throw new Error('database-missing')

    const result = queryAdminDailyUpdateStatus(
      request.dbPath,
      request.targets,
      request.today,
      request.evidence,
    )
    process.stdout.write(JSON.stringify(result))
  } catch {
    // Keep the child protocol machine-readable without echoing paths, SQL, or errors.
    process.stdout.write('{"error":"request-failed"}')
    process.exitCode = 1
  }
}

void main()
