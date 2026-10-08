import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { describe, expect, it, vi } from 'vitest'
import { SiteAuthService } from './siteAuth.ts'
import { parseMiniReviewCodeArguments, reviewGuildFromRankings, runMiniReviewCode } from './miniReviewCode.ts'

const paths = ['--auth-db', '/fixture/auth.sqlite3', '--history-db', '/fixture/history.sqlite3']
describe('host-only review code utility', () => {
  it('creates, inspects and revokes a code against an explicit existing fixture database', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wendingtai-review-cli-'))
    const authDbPath = path.join(directory, 'auth.sqlite3')
    const historyDbPath = path.join(directory, 'history.sqlite3')
    const seedPath = path.join(directory, 'fixture-admin.json')
    fs.writeFileSync(seedPath, JSON.stringify({ username: 'cli_fixture_admin', password: 'FixtureAdmin12345' }))
    new DatabaseSync(historyDbPath).close()
    const fixture = new SiteAuthService({ authDbPath, historyDbPath, adminSeedPath: seedPath })
    fixture.close()
    const first = { board: 'alliance_power', regionId: 408, unionId: '3111907704', allianceName: 'fixture榜首', regionName: 'fixture跨服' }
    const request = vi.fn(async () => new Response(JSON.stringify({ board: 'alliance_power', rows: [first] })))
    vi.stubGlobal('fetch', request)
    try {
      const options = { command: 'create' as const, authDbPath, historyDbPath, baseUrl: 'https://example.test' }
      const created = await runMiniReviewCode(options) as { id: number; code: string; guild: { allianceName: string } }
      expect(created.code).toMatch(/^[A-Z2-9]{8}$/)
      expect(created.guild.allianceName).toBe(first.allianceName)
      expect(request).toHaveBeenCalledTimes(1)
      const status = await runMiniReviewCode({ ...options, command: 'status', id: created.id })
      expect(status).toMatchObject({ id: created.id, revokedAt: null, identityCount: 0 })
      expect(JSON.stringify(status)).not.toContain(created.code)
      const revoked = await runMiniReviewCode({ ...options, command: 'revoke', id: created.id })
      expect(revoked).toMatchObject({ revokedAt: expect.any(String) })
      expect(request).toHaveBeenCalledTimes(1)
      // Match production's atomic current -> release layout, not just a direct
      // file launch. argv[1] and import.meta.url resolve differently here.
      const candidate = path.join(directory, 'release')
      fs.mkdirSync(candidate)
      const entry = fileURLToPath(new URL('./miniReviewCode.ts', import.meta.url))
      await build({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', target: 'node22', outfile: path.join(candidate, 'miniReviewCode.mjs'), logLevel: 'silent' })
      const current = path.join(directory, 'current')
      fs.symlinkSync(candidate, current, process.platform === 'win32' ? 'junction' : 'dir')
      const output = execFileSync(process.execPath, [path.join(current, 'miniReviewCode.mjs'), 'status', '--id', String(created.id), '--auth-db', authDbPath, '--history-db', historyDbPath], { encoding: 'utf8', windowsHide: true })
      expect(JSON.parse(output)).toMatchObject({ id: created.id, revokedAt: expect.any(String) })
      const missing = path.join(directory, 'not-created.sqlite3')
      await expect(runMiniReviewCode({ ...options, authDbPath: missing })).rejects.toThrow()
      expect(fs.existsSync(missing)).toBe(false)
    } finally {
      vi.unstubAllGlobals()
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })

  it('requires explicit database paths and rejects malformed operator options', () => {
    expect(parseMiniReviewCodeArguments(['create', ...paths])).toMatchObject({ command: 'create', baseUrl: 'https://xddqhub.xyz' })
    expect(parseMiniReviewCodeArguments(['revoke', ...paths, '--id', '2'])).toMatchObject({ command: 'revoke', id: 2 })
    for (const args of [[], ['create'], ['status', ...paths], ['create', ...paths, '--id', '1'], ['revoke', ...paths, '--id', '-1'], ['create', ...paths, '--unknown', '1'], ['create', ...paths, '--auth-db', 'again']]) {
      expect(() => parseMiniReviewCodeArguments(args)).toThrow()
    }
    for (const origin of ['http://example.test', 'https://user:password@example.test', 'https://example.test/path', 'https://example.test/?a=1']) {
      expect(() => parseMiniReviewCodeArguments(['create', ...paths, '--base-url', origin])).toThrow()
    }
  })

  it('pins the API first row without guessing names or reordering the result', () => {
    const first = { board: 'alliance_power', regionId: 408, unionId: '3111907704', allianceName: '审核展示甲盟', regionName: '当前跨服范围' }
    expect(reviewGuildFromRankings({ board: 'alliance_power', rows: [first, { ...first, allianceName: '乙盟', totalPower: '99999' }] }))
      .toEqual({ regionId: 408, unionId: '3111907704', allianceName: '审核展示甲盟', regionName: '当前跨服范围' })
    for (const payload of [null, {}, { board: 'member_power', rows: [first] }, { board: 'alliance_power', rows: [] }, { board: 'alliance_power', rows: [{ ...first, regionId: -1 }] }, { board: 'alliance_power', rows: [{ ...first, unionId: '../bad' }] }]) {
      expect(() => reviewGuildFromRankings(payload)).toThrow()
    }
  })
})
