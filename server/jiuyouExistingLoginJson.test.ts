import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { buildJiuyouExistingJsonPoolOptions } from './jiuyouExistingLoginJson.ts'

const tempPrefix = 'xddq-jiuyou-existing-json-'

function loginArtifact(
  playerId: number | string = 901001001,
  overrides: Record<string, unknown> = {},
  artifactOverrides: Record<string, unknown> = {},
) {
  return {
    serverId: 901001,
    ...artifactOverrides,
    results: [
      {
        parsed: {
          ret: 0,
          playerId,
          token: 'fixture-login-token-not-real',
          wsAddress: 'wss://fixture.invalid/login-not-real',
          ...overrides,
        },
      },
    ],
  }
}

function runtime(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    regionId: 901,
    crossServerName: '运行态跨服甲',
    loginMaterialPath: 'login_materials/account.json',
    ...overrides,
  }
}

async function withFixture(run: (fixture: { directory: string; secretsRoot: string; loginRoot: string }) => Promise<void>) {
  const directory = await mkdtemp(path.join(os.tmpdir(), tempPrefix))
  const secretsRoot = path.join(directory, 'runtime', 'secrets')
  const loginRoot = path.join(secretsRoot, 'login_materials')
  await mkdir(loginRoot, { recursive: true })
  try {
    await run({ directory, secretsRoot, loginRoot })
  } finally {
    await removeFixture(directory)
  }
}

async function removeFixture(directory: string) {
  const resolved = path.resolve(directory)
  if (!resolved.startsWith(`${path.resolve(os.tmpdir())}${path.sep}`)
    || !path.basename(resolved).startsWith(tempPrefix)) {
    throw new Error('refusing to remove fixture directory outside its verified temporary prefix')
  }
  await rm(resolved, { recursive: true, force: true })
}

async function writeArtifact(filePath: string, value: unknown) {
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, JSON.stringify(value), 'utf8')
}

it('builds a secret-free runtime-only list and does not gate on tokenStatus or server range', async () => {
  await withFixture(async ({ secretsRoot, loginRoot }) => {
    const file = path.join(loginRoot, 'account.json')
    await writeFile(file, `\uFEFF${JSON.stringify(loginArtifact())}`, 'utf8')

    const rows = await buildJiuyouExistingJsonPoolOptions([
      runtime('runtime-ready', {
        tokenStatus: 'error',
        serverRange: undefined,
        regionId: undefined,
        loginMaterialPath: file,
      }),
      runtime('runtime-no-json', { loginMaterialPath: undefined, tokenStatus: 'valid' }),
      { ...runtime('runtime-expired'), tokenStatus: 'expired' },
    ], [], secretsRoot)

    expect(rows.map(({ accountId, ready, status }) => ({ accountId, ready, status }))).toEqual([
      { accountId: 'runtime-expired', ready: true, status: 'ready' },
      { accountId: 'runtime-no-json', ready: false, status: 'missing_login_material' },
      { accountId: 'runtime-ready', ready: true, status: 'ready' },
    ])
    const serialized = JSON.stringify(rows)
    expect(serialized).not.toContain(file)
    expect(serialized).not.toContain('fixture-login-token-not-real')
    expect(serialized).not.toContain('fixture.invalid')
    expect(serialized).not.toContain('loginMaterialPath')
    expect(rows.find((row) => row.accountId === 'runtime-ready')).toMatchObject({
      accountId: 'runtime-ready',
      crossServerName: '运行态跨服甲',
      maskedAccount: '',
      label: '运行态跨服甲',
      regionId: null,
    })
  })
})

it('resolves relative pointers only inside secrets/login_materials and rejects symlink escapes', async () => {
  await withFixture(async ({ directory, secretsRoot, loginRoot }) => {
    await writeArtifact(path.join(loginRoot, 'relative.json'), loginArtifact())
    const valid = await buildJiuyouExistingJsonPoolOptions([
      runtime('relative', { loginMaterialPath: 'login_materials/relative.json' }),
    ], [], secretsRoot)
    expect(valid[0]).toMatchObject({ ready: true, status: 'ready' })

    const outside = path.join(directory, 'outside.json')
    await writeArtifact(outside, loginArtifact())
    const escapedLexically = await buildJiuyouExistingJsonPoolOptions([
      runtime('traversal', { loginMaterialPath: path.relative(secretsRoot, outside) }),
      runtime('wrong-extension', { loginMaterialPath: 'login_materials/account.secrets' }),
    ], [], secretsRoot)
    expect(escapedLexically.map((row) => row.status)).toEqual([
      'login_material_outside_root',
      'invalid_login_material',
    ])

    const outsideDirectoryLink = path.join(loginRoot, 'external-dir')
    try {
      await symlink(directory, outsideDirectoryLink, 'junction')
    } catch {
      // Windows without Developer Mode may deny fixture symlink creation.
      return
    }
    const escapedBySymlink = await buildJiuyouExistingJsonPoolOptions([
      runtime('symlink-escape', { loginMaterialPath: path.join(outsideDirectoryLink, path.basename(outside)) }),
    ], [], secretsRoot)
    expect(escapedBySymlink[0]).toMatchObject({ ready: false, status: 'login_material_outside_root' })
  })
})

it('rejects a login_materials root redirected outside the configured secrets root', async () => {
  await withFixture(async ({ directory, secretsRoot, loginRoot }) => {
    const externalRoot = path.join(directory, 'external-login-materials')
    await mkdir(externalRoot, { recursive: true })
    await writeArtifact(path.join(externalRoot, 'account.json'), loginArtifact())
    await rm(loginRoot, { recursive: true, force: true })
    try {
      await symlink(externalRoot, loginRoot, 'junction')
    } catch {
      // Windows without symlink support cannot create this escape fixture.
      return
    }
    const rows = await buildJiuyouExistingJsonPoolOptions([
      runtime('root-symlink-escape', { loginMaterialPath: 'login_materials/account.json' }),
    ], [], secretsRoot)
    expect(rows[0]).toMatchObject({ ready: false, status: 'login_material_outside_root' })
  })
})

it.each([true, 1, -1, '1', 'TRUE', ' Yes '])('rejects createPlayer value %j like the Python login helper', async (createPlayer) => {
  await withFixture(async ({ secretsRoot, loginRoot }) => {
    const file = path.join(loginRoot, 'create-player.json')
    await writeArtifact(file, loginArtifact(901001001, { createPlayer }))
    const rows = await buildJiuyouExistingJsonPoolOptions([
      runtime('create-player', { loginMaterialPath: file }),
    ], [], secretsRoot)
    expect(rows[0]).toMatchObject({ ready: false, status: 'invalid_login_material' })
  })
})

it('returns safe statuses for missing, malformed, oversized, and structurally invalid files', async () => {
  await withFixture(async ({ secretsRoot, loginRoot }) => {
    const malformed = path.join(loginRoot, 'malformed.json')
    const oversized = path.join(loginRoot, 'oversized.json')
    const noCandidate = path.join(loginRoot, 'no-candidate.json')
    const booleanRet = path.join(loginRoot, 'boolean-ret.json')
    const createPlayer = path.join(loginRoot, 'create-player.json')
    const invalidFields = path.join(loginRoot, 'invalid-fields.json')
    await writeFile(malformed, '{not-json', 'utf8')
    await writeFile(oversized, Buffer.alloc(4 * 1024 * 1024 + 1, 0x20))
    await writeArtifact(noCandidate, { results: [{ parsed: { ret: 30, playerId: 901001001, token: 'token', wsAddress: 'wss://fixture.invalid' } }] })
    await writeArtifact(booleanRet, { results: [{ parsed: { ret: false, playerId: 901001001, token: 'token', wsAddress: 'wss://fixture.invalid' } }] })
    await writeArtifact(createPlayer, loginArtifact(901001001, { createPlayer: true }))
    await writeArtifact(invalidFields, loginArtifact(901001001, { token: { not: 'text' } }))

    const rows = await buildJiuyouExistingJsonPoolOptions([
      runtime('no-pointer', { loginMaterialPath: undefined }),
      runtime('missing-file', { loginMaterialPath: 'login_materials/not-found.json' }),
      runtime('malformed', { loginMaterialPath: malformed }),
      runtime('oversized', { loginMaterialPath: oversized }),
      runtime('no-candidate', { loginMaterialPath: noCandidate }),
      runtime('boolean-ret', { loginMaterialPath: booleanRet }),
      runtime('create-player', { loginMaterialPath: createPlayer }),
      runtime('invalid-fields', { loginMaterialPath: invalidFields }),
      runtime('not-file', { loginMaterialPath: loginRoot }),
    ], [], secretsRoot)

    expect(rows.map((row) => [row.accountId, row.status])).toEqual([
      ['boolean-ret', 'invalid_login_material'],
      ['create-player', 'invalid_login_material'],
      ['invalid-fields', 'invalid_login_material'],
      ['malformed', 'invalid_login_material'],
      ['missing-file', 'missing_login_material'],
      ['no-candidate', 'invalid_login_material'],
      ['no-pointer', 'missing_login_material'],
      ['not-file', 'login_material_outside_root'],
      ['oversized', 'invalid_login_material'],
    ])
  })
})

it('selects the first base-loader candidate before account binding and never skips a mismatched identity', async () => {
  await withFixture(async ({ secretsRoot, loginRoot }) => {
    const file = path.join(loginRoot, 'ordered-results.json')
    await writeArtifact(file, {
      serverId: 901001,
      results: [
        { parsed: { ret: 30, playerId: 901001001, token: 'old', wsAddress: 'wss://fixture.invalid/old' } },
        { parsed: { ret: 0, playerId: 901002001, token: 'first-candidate', wsAddress: 'wss://fixture.invalid/first' } },
        { parsed: { ret: 0, playerId: 901001001, token: 'later-matching', wsAddress: 'wss://fixture.invalid/later' } },
      ],
    })

    const rows = await buildJiuyouExistingJsonPoolOptions([
      runtime('ordered', { loginMaterialPath: file, playerId: 901001001 }),
    ], [], secretsRoot)
    expect(rows[0]).toMatchObject({ ready: false, status: 'login_material_account_mismatch' })
    expect(JSON.stringify(rows)).not.toMatch(/first-candidate|later-matching|fixture\.invalid/)
  })
})

it('enforces player and server bindings, while accepting matching prefixes in configured ranges', async () => {
  await withFixture(async ({ secretsRoot, loginRoot }) => {
    const file = path.join(loginRoot, 'bound.json')
    await writeArtifact(file, loginArtifact(901001001))

    const rows = await buildJiuyouExistingJsonPoolOptions([
      runtime('player-mismatch', { loginMaterialPath: file, playerId: 901001002 }),
      runtime('artifact-server-mismatch', {
        loginMaterialPath: file,
        playerId: undefined,
      }),
      runtime('range-match', {
        loginMaterialPath: file,
        serverRange: '901001-901099',
      }),
      runtime('range-mismatch', {
        loginMaterialPath: file,
        serverRange: '902001-902099',
      }),
    ], [], secretsRoot)
    const byId = new Map(rows.map((row) => [row.accountId, row]))
    expect(byId.get('player-mismatch')).toMatchObject({ ready: false, status: 'login_material_account_mismatch' })
    expect(byId.get('artifact-server-mismatch')).toMatchObject({ ready: true, status: 'ready' })
    expect(byId.get('range-match')).toMatchObject({ ready: true, status: 'ready' })
    expect(byId.get('range-mismatch')).toMatchObject({ ready: false, status: 'login_material_account_mismatch' })

    await writeArtifact(file, loginArtifact(901001001, {}, { serverId: 901002 }))
    const artifactMismatch = await buildJiuyouExistingJsonPoolOptions([
      runtime('artifact-server-prefix-mismatch', { loginMaterialPath: file }),
    ], [], secretsRoot)
    expect(artifactMismatch[0]).toMatchObject({ ready: false, status: 'login_material_account_mismatch' })

    await writeArtifact(file, loginArtifact(901001001, {}, { serverId: 'bad-server' }))
    const invalidServerId = await buildJiuyouExistingJsonPoolOptions([
      runtime('invalid-artifact-server-id', { loginMaterialPath: file }),
    ], [], secretsRoot)
    expect(invalidServerId[0]).toMatchObject({ ready: false, status: 'login_material_account_mismatch' })
  })
})

it('keeps one not-ready row for duplicate runtime IDs and hard-skips disabled accounts', async () => {
  await withFixture(async ({ secretsRoot, loginRoot }) => {
    const file = path.join(loginRoot, 'account.json')
    await writeArtifact(file, loginArtifact())
    const rows = await buildJiuyouExistingJsonPoolOptions([
      runtime('duplicate', { loginMaterialPath: file }),
      runtime('duplicate', { loginMaterialPath: file, tokenStatus: 'valid' }),
      runtime('disabled', { loginMaterialPath: file, tokenStatus: 'disabled' }),
      runtime('expired', { loginMaterialPath: file, tokenStatus: 'expired' }),
      runtime('pending', { loginMaterialPath: file, tokenStatus: 'pending' }),
    ], [], secretsRoot)

    expect(rows.map(({ accountId, ready, status }) => ({ accountId, ready, status }))).toEqual([
      { accountId: 'disabled', ready: false, status: 'disabled' },
      { accountId: 'duplicate', ready: false, status: 'duplicate_config' },
      { accountId: 'expired', ready: true, status: 'ready' },
      { accountId: 'pending', ready: true, status: 'ready' },
    ])
  })
})

it('preserves only completed Jiuyou capture usage without exposing capture metadata', async () => {
  await withFixture(async ({ secretsRoot, loginRoot }) => {
    const file = path.join(loginRoot, 'account.json')
    await writeArtifact(file, loginArtifact())
    const rows = await buildJiuyouExistingJsonPoolOptions([
      runtime('usage', { loginMaterialPath: file }),
    ], [], secretsRoot, [
      { accountId: 'usage', type: 'jiuyou-group-capture', status: 'success', finishedAt: '2026-10-08T12:00:00Z' },
      { accountId: 'usage', type: 'jiuyou-group-capture', status: 'failed', finishedAt: '2026-10-09T12:00:00Z' },
    ])

    expect(rows[0]).toMatchObject({ captureCount: 1, lastCaptureAt: '2026-10-08T12:00:00Z' })
  })
})
