import { createHash } from 'node:crypto'
import { readdir, stat } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'

const SAFE_ERROR_MESSAGE = 'Unable to compute admin query version'
const MAX_FILES = 100
const MAX_JSON_DIRECTORIES = 10

export interface AdminQueryVersionInput {
  dbPath: string
  files?: readonly string[]
  jsonDirectories?: readonly string[]
  context?: readonly string[]
}

type FileMetadata = {
  path: string
  state: 'missing' | 'present'
  size?: string
  mtimeNs?: string
  ino?: string
}

function compareStrings(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0
}

function normalizedPaths(paths: readonly string[]) {
  return [...new Set(paths.map((item) => resolve(item)))].sort(compareStrings)
}

function isMissingError(error: unknown) {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')
}

async function fileMetadata(filePath: string, emptyIsMissing = false): Promise<FileMetadata> {
  try {
    const info = await stat(filePath, { bigint: true })
    if (emptyIsMissing && info.size === 0n) return { path: filePath, state: 'missing' }
    return {
      path: filePath,
      state: 'present',
      size: info.size.toString(),
      mtimeNs: info.mtimeNs.toString(),
      ino: info.ino.toString(),
    }
  } catch (error) {
    if (isMissingError(error)) return { path: filePath, state: 'missing' }
    throw new Error(SAFE_ERROR_MESSAGE)
  }
}

async function jsonDirectoryMetadata(directoryPath: string) {
  try {
    const entries = await readdir(directoryPath, { withFileTypes: true })
    const names = entries
      .filter((entry) => entry.isFile() && extname(entry.name).toLowerCase() === '.json')
      .map((entry) => entry.name)
      .sort(compareStrings)
    const files = await Promise.all(names.map((name) => fileMetadata(join(directoryPath, name))))
    return { path: directoryPath, files }
  } catch (error) {
    if (isMissingError(error)) return { path: directoryPath, files: [] as FileMetadata[] }
    throw new Error(SAFE_ERROR_MESSAGE)
  }
}

function validateInput(input: AdminQueryVersionInput) {
  if (!input || typeof input.dbPath !== 'string' || !input.dbPath.trim()) {
    throw new Error(SAFE_ERROR_MESSAGE)
  }
  const files = input.files ?? []
  const jsonDirectories = input.jsonDirectories ?? []
  const context = input.context ?? []
  if (files.length > MAX_FILES || jsonDirectories.length > MAX_JSON_DIRECTORIES) {
    throw new Error(SAFE_ERROR_MESSAGE)
  }
  if ([...files, ...jsonDirectories].some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error(SAFE_ERROR_MESSAGE)
  }
  if (context.some((item) => typeof item !== 'string')) {
    throw new Error(SAFE_ERROR_MESSAGE)
  }
  return { files, jsonDirectories, context }
}

/**
 * Creates an in-memory cache key from database/file metadata and caller context.
 * It never reads file contents, follows no database query, and persists nothing.
 */
export async function readAdminQueryVersion(input: AdminQueryVersionInput): Promise<string> {
  try {
    const { files, jsonDirectories, context } = validateInput(input)
    const dbPath = resolve(input.dbPath)
    const filePaths = normalizedPaths(files)
    const directoryPaths = normalizedPaths(jsonDirectories)
    const keyMaterial = {
      version: 1,
      database: await fileMetadata(dbPath),
      wal: await fileMetadata(`${dbPath}-wal`, true),
      files: await Promise.all(filePaths.map((filePath) => fileMetadata(filePath))),
      jsonDirectories: await Promise.all(directoryPaths.map(jsonDirectoryMetadata)),
      context: [...context],
    }
    return createHash('sha256').update(JSON.stringify(keyMaterial)).digest('hex')
  } catch {
    throw new Error(SAFE_ERROR_MESSAGE)
  }
}
