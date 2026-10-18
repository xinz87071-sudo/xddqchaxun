#!/usr/bin/env node
import { copyFile, mkdir, readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const COPY_DIRECTORIES = ['server', 'src', 'shared', 'public', 'deploy', 'runtime/scripts', 'samples']
const COPY_FILES = [
  'package.json',
  'package-lock.json',
  'index.html',
  'requirements.txt',
  'tsconfig.json',
  'tsconfig.app.json',
  'tsconfig.node.json',
  'vite.config.ts',
  '.oxlintrc.json',
  '.eslintignore',
]
const EXCLUDED_DIRECTORIES = [
  '.git', 'node_modules', 'dist', 'dist-server', '.local-code-backups',
  'runtime/data', 'runtime/outputs', 'runtime/secrets', 'runtime/backups',
  'runtime/logs', 'runtime/cache', 'runtime/config',
]

function normalizeRelative(value) {
  return value.split(path.sep).join('/')
}

function isExcluded(relativePath) {
  const normalized = normalizeRelative(relativePath)
  if (normalized.split('/').includes('__pycache__') || /\.py[co]$/i.test(normalized)) return true
  return EXCLUDED_DIRECTORIES.some((excluded) => normalized === excluded || normalized.startsWith(`${excluded}/`))
}

async function listFiles(root, relativeDirectory) {
  const directory = path.join(root, relativeDirectory)
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const files = []
  for (const entry of entries) {
    const relativePath = path.join(relativeDirectory, entry.name)
    if (isExcluded(relativePath)) continue
    if (entry.isDirectory()) files.push(...await listFiles(root, relativePath))
    else if (entry.isFile()) files.push(relativePath)
  }
  return files
}

async function fileContentsEqual(left, right) {
  try {
    const [leftStat, rightStat] = await Promise.all([stat(left), stat(right)])
    if (leftStat.size !== rightStat.size) return false
    const [leftBytes, rightBytes] = await Promise.all([readFile(left), readFile(right)])
    return leftBytes.equals(rightBytes)
  } catch {
    return false
  }
}

export async function buildLocalReplicaSyncPlan(source, target) {
  const sourceRoot = path.resolve(source)
  const targetRoot = path.resolve(target)
  if (sourceRoot === targetRoot) throw new Error('代码源和本地运行副本不能是同一目录')

  const files = new Set()
  for (const directory of COPY_DIRECTORIES) {
    for (const file of await listFiles(sourceRoot, directory)) files.add(normalizeRelative(file))
  }
  for (const file of COPY_FILES) {
    if (await stat(path.join(sourceRoot, file)).then((item) => item.isFile()).catch(() => false)) files.add(file)
  }

  const plannedFiles = []
  for (const relativePath of [...files].sort()) {
    const sourcePath = path.join(sourceRoot, relativePath)
    const targetPath = path.join(targetRoot, relativePath)
    const targetExists = await stat(targetPath).then((item) => item.isFile()).catch(() => false)
    plannedFiles.push({
      relativePath,
      sourcePath,
      targetPath,
      targetExists,
      changed: !(targetExists && await fileContentsEqual(sourcePath, targetPath)),
    })
  }
  return {
    source: sourceRoot,
    target: targetRoot,
    files: plannedFiles,
    excludedDirectories: [...EXCLUDED_DIRECTORIES],
  }
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').replace('Z', 'Z')
}

export async function syncLocalReplica({ source = process.cwd(), target = 'D:/桌面/问鼎台5199', dryRun = false } = {}) {
  const plan = await buildLocalReplicaSyncPlan(source, target)
  const changed = plan.files.filter((file) => file.changed)
  const backupDirectory = path.join(plan.target, '.local-code-backups', stamp())
  if (dryRun) {
    return {
      ...plan,
      dryRun: true,
      copied: 0,
      backedUp: 0,
      unchanged: plan.files.length - changed.length,
      plannedCopies: changed.length,
      backupDirectory,
    }
  }

  let backedUp = 0
  for (const file of changed.filter((item) => item.targetExists)) {
    const backupPath = path.join(backupDirectory, file.relativePath)
    await mkdir(path.dirname(backupPath), { recursive: true })
    await copyFile(file.targetPath, backupPath)
    backedUp += 1
  }
  for (const file of changed) {
    await mkdir(path.dirname(file.targetPath), { recursive: true })
    await copyFile(file.sourcePath, file.targetPath)
  }
  return {
    ...plan,
    dryRun: false,
    copied: changed.length,
    backedUp,
    unchanged: plan.files.length - changed.length,
    plannedCopies: changed.length,
    backupDirectory,
  }
}

function parseArgs(argv) {
  const options = { source: process.cwd(), target: 'D:/桌面/问鼎台5199', dryRun: false }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--dry-run') {
      options.dryRun = true
      continue
    }
    if (argument === '--source' || argument === '--target') {
      const value = argv[index + 1]
      if (!value) throw new Error(`${argument} requires a path`)
      options[argument.slice(2)] = value
      index += 1
      continue
    }
    throw new Error(`Unknown option: ${argument}`)
  }
  return options
}

async function main() {
  const result = await syncLocalReplica(parseArgs(process.argv.slice(2)))
  process.stdout.write(`${JSON.stringify({
    source: result.source,
    target: result.target,
    dryRun: result.dryRun ?? false,
    copied: result.copied,
    plannedCopies: result.plannedCopies,
    unchanged: result.unchanged,
    backedUp: result.backedUp,
    backupDirectory: result.backupDirectory,
    excludedDirectories: result.excludedDirectories,
  }, null, 2)}\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`Local replica sync failed: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
