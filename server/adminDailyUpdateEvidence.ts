import fs from 'node:fs/promises'
import path from 'node:path'
import type { AdminDailyUpdateEvidence } from './adminDailyUpdateStatus.ts'

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function textValue(value: unknown) {
  return value == null ? '' : String(value).trim()
}

function recordList(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> => recordValue(item) != null)
    : []
}

function artifactTimestamp(value: Record<string, unknown>) {
  return textValue(value.completedAt) || textValue(value.finishedAt) || textValue(value.createdAt)
}

function belongsToDay(value: Record<string, unknown>, day: string) {
  return artifactTimestamp(value).slice(0, 10) === day
}

async function readJson(pathname: string): Promise<Record<string, unknown> | null> {
  try {
    return recordValue(JSON.parse(await fs.readFile(pathname, 'utf8')))
  } catch {
    return null
  }
}

async function latestMemberSummary(outputRoot: string, day: string) {
  const root = path.join(outputRoot, 'full_member_pool')
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
  const summaries = await Promise.all(entries
    .filter((entry) => entry.isFile() && /^full_member_summary_(?:\d{8}_\d{6}|latest)\.json$/.test(entry.name))
    .map(async (entry) => ({
      name: entry.name,
      value: await readJson(path.join(root, entry.name)),
    })))
  return summaries
    .filter((entry): entry is { name: string; value: Record<string, unknown> } => entry.value != null && belongsToDay(entry.value, day))
    .sort((left, right) => artifactTimestamp(left.value).localeCompare(artifactTimestamp(right.value)) || left.name.localeCompare(right.name))
    .at(-1)?.value || null
}

async function latestJobMessage(outputRoot: string, type: string, day: string) {
  const root = path.join(outputRoot, 'collection_jobs')
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
  const jobs = await Promise.all(entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map(async (entry) => ({
      name: entry.name,
      value: await readJson(path.join(root, entry.name)),
    })))
  const current = jobs
    .filter((entry): entry is { name: string; value: Record<string, unknown> } => (
      entry.value != null
      && textValue(entry.value.type) === type
      && textValue(entry.value.status) !== 'success'
      && belongsToDay(entry.value, day)
    ))
    .sort((left, right) => artifactTimestamp(left.value).localeCompare(artifactTimestamp(right.value)) || left.name.localeCompare(right.name))
    .at(-1)?.value
  return current ? textValue(current.message) : ''
}

export async function loadAdminDailyUpdateEvidence(
  outputRoot: string,
  day: string,
): Promise<AdminDailyUpdateEvidence> {
  const unionArtifactPath = path.join(outputRoot, 'full_union_pool', 'full_union_data_latest.json')
  const [unionArtifact, memberSummary, allianceJobMessage, memberJobMessage] = await Promise.all([
    readJson(unionArtifactPath),
    latestMemberSummary(outputRoot, day),
    latestJobMessage(outputRoot, 'full-union-update', day),
    latestJobMessage(outputRoot, 'full-member-update', day),
  ])
  return {
    ...(unionArtifact && belongsToDay(unionArtifact, day)
      ? { allianceResults: recordList(unionArtifact.results) }
      : {}),
    ...(memberSummary ? { memberFailures: recordList(memberSummary.unionFailures) } : {}),
    ...(allianceJobMessage ? { allianceJobMessage } : {}),
    ...(memberJobMessage ? { memberJobMessage } : {}),
  }
}
