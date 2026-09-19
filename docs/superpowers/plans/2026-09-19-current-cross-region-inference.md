# Current Cross-Region Inference Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (- [ ]) syntax for tracking.

**Goal:** Infer the current 1/4/8/16/32-server merge layout from current guild-member server IDs, persist only upward evidence, and project adjacent legacy regions as one current cross-region without rewriting historical source IDs.

**Architecture:** Add a pure inference module that validates per-guild evidence, caps tiers at 32, propagates minimum tiers toward older servers, and folds legacy regions into CurrentRegionDefinition objects. Add a small SQLite/state adapter and integrate the resulting source-to-current catalog at the server projection boundary; persistence, history, guild detail, tags, and collection continue using the original region_id.

**Tech Stack:** TypeScript 6, Node.js 22 node:sqlite, Vitest 4, React 19, Vite 8, JSON runtime state.

**Spec:** docs/superpowers/specs/2026-09-19-current-cross-region-inference-design.md

## Global Constraints

- The only merge tiers are 1, 4, 8, 16, and 32; 32 is the hard maximum.
- Inference may raise a tier but may never lower persisted evidence.
- Evidence is calculated per guild; different guilds may not combine member-server sets.
- A current region may contain multiple source region_id values, but SQLite rows and collection artifacts keep their original source ID.
- Public guild links, membership checks, manual ratings, tags, and history queries must use sourceRegionId + unionId.
- runtime/data, runtime/outputs, runtime/secrets, login JSON, tokens, passwords, and private keys must never be committed.
- Existing 64-server export aggregation is not a merge tier and must never create a 64合区 current-region label.

---

## File Structure

- server/regionMergeInference.ts: pure validation, tier inference, backward propagation, adjacent-region folding, and source/current indexes.
- server/regionMergeInference.test.ts: exhaustive pure behavior tests using synthetic source regions and member rows.
- server/regionMergeCatalog.ts: read-only SQLite evidence query plus versioned JSON state load/atomic save.
- server/regionMergeCatalog.test.ts: temporary SQLite/state-file tests, including missing/corrupt inputs.
- src/localData/types.ts: shared MergeTier, CurrentRegionDefinition, and catalog diagnostics types.
- src/localData/ownedCrossRegions.ts: aggregate source snapshots into current cards while retaining each guild's source ID.
- src/localData/ownedCrossRegions.test.ts: merge, deduplication, tag, and stable-link data tests.
- src/pages/CrossServersPage.tsx: construct guild links from alliance.sourceRegionId instead of the current card anchor ID.
- src/localData/exportScope.ts: resolve current exports to all source IDs in the current card; preserve larger report-only aggregation scopes.
- src/localData/exportScope.test.ts: current-card and 64-report regression tests.
- server/regionMergeProjection.ts: pure helpers for registration, display-name, source-ID, and filtering projections.
- server/regionMergeProjection.test.ts: registration/search/ranking projection tests.
- server/application.ts: keep source loaders separate from current catalog loaders and wire current projections into API routes.
- src/localData/normalizers.ts: aggregate administrator coverage by current region.
- src/localData/normalizers.test.ts: account/snapshot coverage across multiple source IDs.

---

### Task 1: Pure merge inference and shared types

**Files:**
- Modify: src/localData/types.ts
- Create: server/regionMergeInference.ts
- Create: server/regionMergeInference.test.ts

**Interfaces:**
- Consumes: source RegionRow[], current-member rows, and the previous persisted minimum state.
- Produces:

~~~~ts
export type MergeTier = 1 | 4 | 8 | 16 | 32

export interface CurrentRegionDefinition {
  id: number
  sourceRegionIds: number[]
  name: string
  displayName: string
  sortOrder: number
  bid: number | null
  eid: number | null
  minSid: number | null
  maxSid: number | null
  size: MergeTier
  bandLabel: '不合区' | '4合区' | '8合区' | '16合区' | '32合区'
}

export interface RegionMemberEvidenceRow {
  regionId: number
  unionId: string
  serverId: number
  lastSeenAt: string
}

export interface RegionMergeState {
  version: 1
  updatedAt: string
  regions: Record<string, {
    minimumSize: MergeTier
    unionId: string
    homeServerId: number
    observedServerCount: number
    observedAt: string
  }>
}

export interface RegionMergeDiagnostics {
  guildEvidenceAccepted: number
  guildsRejectedBySourceRange: number
  serverIdsRejectedByWidth: number
  remoteServerIdsExcluded: number
  directlyRaisedRegions: number
  propagatedRaisedRegions: number
  mergeBoundariesRejected: number
}

export interface CurrentRegionCatalog {
  regions: CurrentRegionDefinition[]
  currentBySourceId: Map<number, CurrentRegionDefinition>
  state: RegionMergeState
  diagnostics: RegionMergeDiagnostics
}

export function inferCurrentRegionCatalog(input: {
  sourceRegions: RegionRow[]
  members: RegionMemberEvidenceRow[]
  previousState: RegionMergeState
  observedAt: string
}): CurrentRegionCatalog & { nextState: RegionMergeState }
~~~~

- [ ] **Step 1: Write failing tests for entity ID parsing, evidence thresholds, and the 32-server window**

~~~~ts
it.each([
  [1, 1], [2, 4], [5, 8], [9, 16], [17, 32], [33, 32],
] as const)('maps %i observed servers to tier %i', (count, expected) => {
  const result = inferCurrentRegionCatalog(fixtureWithOneGuild(count))
  expect(result.nextState.regions['10']?.minimumSize ?? 1).toBe(expected)
})

it('does not mix six-digit and seven-digit member server IDs', () => {
  const result = inferCurrentRegionCatalog(fixtureWithMemberServers([
    310001, 310002, 310003, 310004, 310005,
    3100001, 3100002, 3100003, 3100004, 3100005,
  ]))
  expect(result.nextState.regions['10']?.minimumSize).toBe(8)
})

it('excludes remote values outside the best 32-server window containing the home server', () => {
  const result = inferCurrentRegionCatalog(fixtureWithMemberServers([
    ...range(310001, 310017), 399999,
  ]))
  expect(result.nextState.regions['10'].minimumSize).toBe(32)
  expect(result.diagnostics.remoteServerIdsExcluded).toBe(1)
})
~~~~

- [ ] **Step 2: Run the test and verify RED**

~~~~powershell
npm test -- --run server/regionMergeInference.test.ts
~~~~

Expected: FAIL because regionMergeInference.ts, MergeTier, and inferCurrentRegionCatalog do not exist.

- [ ] **Step 3: Add the minimal parser, tier mapping, per-guild grouping, and best-window implementation**

Implement these exact pure helpers before catalog folding:

~~~~ts
export function unionHomeServerId(unionId: string): number | null
export function mergeTierForObservedCount(count: number): MergeTier
export function bestServerWindowCount(homeServerId: number, serverIds: number[]): {
  count: number
  excluded: number
}
~~~~

bestServerWindowCount examines only windows [start, start + 31] with start <= homeServerId <= start + 31, deduplicates server IDs, and selects the maximum count. mergeTierForObservedCount returns only 1/4/8/16/32.

- [ ] **Step 4: Run the inference test and verify GREEN**

~~~~powershell
npm test -- --run server/regionMergeInference.test.ts
~~~~

Expected: threshold, width, and remote-window tests PASS.

- [ ] **Step 5: Write failing tests for source-range validation, per-guild isolation, persistence, and backward-only propagation**

~~~~ts
it('rejects a guild whose home server is outside a trustworthy source range', () => {
  const result = inferCurrentRegionCatalog(outOfRangeGuildFixture())
  expect(result.nextState.regions).toEqual({})
  expect(result.diagnostics.guildsRejectedBySourceRange).toBe(1)
})

it('does not combine two guilds to cross a threshold', () => {
  const result = inferCurrentRegionCatalog(twoGuildsWithFourDistinctServersEach())
  expect(result.nextState.regions['10'].minimumSize).toBe(4)
})

it('keeps a persisted 32 tier when current evidence falls to 9 servers', () => {
  const result = inferCurrentRegionCatalog(fixtureWithPreviousTier(32, 9))
  expect(result.nextState.regions['10'].minimumSize).toBe(32)
})

it('propagates a newer 32 tier only toward older sort orders', () => {
  const result = inferCurrentRegionCatalog(backwardPropagationFixture())
  expect(result.regions.map((row) => row.size)).toEqual([32, 32, 16])
})
~~~~

- [ ] **Step 6: Run and verify the new cases fail for the intended missing behavior**

~~~~powershell
npm test -- --run server/regionMergeInference.test.ts
~~~~

Expected: FAIL on source-range rejection, persisted maximum, propagation, or folding assertions—not on fixture syntax.

- [ ] **Step 7: Implement persisted maximums, backward propagation, and adjacent folding**

Production rules:

~~~~ts
const nextMinimum = maxTier(previousMinimum, directMinimum)
runningMinimum = maxTier(runningMinimum, sourceDeclaredTier, nextMinimum)
effectiveTier = capTier(runningMinimum) // never above 32
~~~~

Build each CurrentRegionDefinition by accumulating consecutive source spans until the first source's effective tier is reached. Use bid/eid continuity only when eid - bid + 1 agrees with the source span; otherwise use sort_order + size. On discontinuity or overshoot, emit a safe one-source definition and increment mergeBoundariesRejected.

- [ ] **Step 8: Add folding tests and verify all inference tests pass**

Cover exactly:

~~~~text
16 + 16 -> one 32 card
8 + 8 + 8 + 8 -> one 32 card
4 x 8 -> one 32 card
1 x 32 -> one 32 card
discontinuous trusted bounds -> no cross-boundary merge
anchor ID -> first source ID
currentBySourceId maps every member source to the same object
~~~~

Run:

~~~~powershell
npm test -- --run server/regionMergeInference.test.ts
~~~~

Expected: PASS.

- [ ] **Step 9: Commit the pure inference slice**

~~~~powershell
git add src/localData/types.ts server/regionMergeInference.ts server/regionMergeInference.test.ts
git commit -m "feat: infer current cross-region layout"
~~~~

---

### Task 2: SQLite evidence and upward-only atomic state

**Files:**
- Create: server/regionMergeCatalog.ts
- Create: server/regionMergeCatalog.test.ts

**Interfaces:**
- Consumes: inferCurrentRegionCatalog from Task 1, a history SQLite path, a state JSON path, and source regions.
- Produces:

~~~~ts
export function queryCurrentRegionMemberEvidence(dbPath: string): RegionMemberEvidenceRow[]
export function regionMemberEvidenceVersion(dbPath: string): string
export async function readRegionMergeState(file: string): Promise<RegionMergeState>
export async function saveRegionMergeStateAtomic(file: string, state: RegionMergeState): Promise<void>
export async function refreshCurrentRegionCatalog(input: {
  sourceRegions: RegionRow[]
  dbPath: string
  statePath: string
  observedAt: string
}): Promise<CurrentRegionCatalog>
~~~~

- [ ] **Step 1: Write a failing temporary-SQLite test**

Create member_union_status with current, departed, mixed-width, and wrong-region rows. Assert the query returns only:

~~~~sql
select region_id, union_id, server_id, last_seen_at
from member_union_status
where departed_at is null
  and server_id is not null
~~~~

The returned rows contain no player ID or player name.

- [ ] **Step 2: Run and verify RED**

~~~~powershell
npm test -- --run server/regionMergeCatalog.test.ts
~~~~

Expected: FAIL because queryCurrentRegionMemberEvidence is missing.

- [ ] **Step 3: Implement the read-only SQLite adapter**

Use new DatabaseSync(dbPath, { readOnly: true }), verify the table through sqlite_master, prepare the exact projection above, close the database in finally, and return [] when the database or table does not exist. regionMemberEvidenceVersion includes both the database file and -wal size/mtime.

- [ ] **Step 4: Write failing state tests**

~~~~ts
it('returns an empty version-1 state when the file is missing', async () => {
  expect(await readRegionMergeState(missing)).toEqual({ version: 1, updatedAt: '', regions: {} })
})

it('preserves a larger persisted minimum when refreshing with weaker evidence', async () => {
  await saveRegionMergeStateAtomic(statePath, stateWithTier(32))
  const catalog = await refreshCurrentRegionCatalog({ sourceRegions, dbPath, statePath, observedAt })
  expect(catalog.currentBySourceId.get(10)?.size).toBe(32)
})
~~~~

- [ ] **Step 5: Implement schema validation and atomic save**

Write statePath + process ID + random UUID + .tmp, then rename it over the destination. Serialize only version, updatedAt, region evidence summary, and diagnostics-safe numbers. A corrupt or unknown-version file is ignored without modifying it; refresh proceeds from an empty state.

- [ ] **Step 6: Run catalog tests and Task 1 regressions**

~~~~powershell
npm test -- --run server/regionMergeCatalog.test.ts server/regionMergeInference.test.ts
~~~~

Expected: PASS with no credential-bearing fixtures.

- [ ] **Step 7: Commit the persistence slice**

~~~~powershell
git add server/regionMergeCatalog.ts server/regionMergeCatalog.test.ts
git commit -m "feat: persist cross-region merge evidence"
~~~~

---

### Task 3: Aggregate source snapshots into one current card

**Files:**
- Modify: src/localData/ownedCrossRegions.ts
- Modify: src/localData/ownedCrossRegions.test.ts
- Modify: src/pages/CrossServersPage.tsx

**Interfaces:**
- Consumes: CurrentRegionDefinition[] and raw OwnedCrossRegionOutput[] keyed by source region ID.
- Produces: OwnedCrossRegion with sourceRegionIds, and every OwnedCrossAlliance with sourceRegionId.

- [ ] **Step 1: Write failing aggregation and deduplication tests**

~~~~ts
it('combines two source snapshots into one current card', () => {
  const rows = buildOwnedCrossRegions([currentRegion([976, 977])], [
    output(976, guild('A', '3113281001', '2026-09-18T00:00:00Z')),
    output(977, guild('B', '3113297001', '2026-09-18T01:00:00Z')),
  ])
  expect(rows).toMatchObject([{
    id: 976,
    sourceRegionIds: [976, 977],
    alliances: [
      { unionId: '3113281001', sourceRegionId: 976 },
      { unionId: '3113297001', sourceRegionId: 977 },
    ],
  }])
})

it('deduplicates a guild by newest queried_at and keeps its winning source ID', () => {
  const rows = buildOwnedCrossRegions([currentRegion([976, 977])], duplicateGuildOutputs())
  expect(rows[0].alliances).toHaveLength(1)
  expect(rows[0].alliances[0].sourceRegionId).toBe(977)
})
~~~~

- [ ] **Step 2: Run and verify RED**

~~~~powershell
npm test -- --run src/localData/ownedCrossRegions.test.ts
~~~~

Expected: FAIL because current definitions and sourceRegionId are unsupported.

- [ ] **Step 3: Implement current-card aggregation**

Index raw outputs by source ID, flatten outputs for each current region, set sourceRegionId before deduplication, keep the newest queried_at, recompute ranks by total power, and choose the newest output.createdAt for collectedAt. Preserve current label, mountain range, size, and bandLabel from CurrentRegionDefinition.

- [ ] **Step 4: Make alliance tags source-aware**

Change lookup to:

~~~~ts
tags.get(alliance.sourceRegionId + ':' + alliance.unionId)
~~~~

Add a test where a guild from source 977 appears on anchor card 976 and receives tag key 977:<unionId>.

- [ ] **Step 5: Change the web guild link to the source ID**

~~~~tsx
to={'/guild/cross/' + alliance.sourceRegionId + '/' + encodeURIComponent(alliance.unionId)}
~~~~

Add a small exported helper or component test proving a guild from source 977 never links to /guild/cross/976 merely because its card anchor is 976.

- [ ] **Step 6: Run focused tests**

~~~~powershell
npm test -- --run src/localData/ownedCrossRegions.test.ts src/pages/crossServersViewModel.test.ts
~~~~

Expected: PASS.

- [ ] **Step 7: Commit current-card projection**

~~~~powershell
git add src/localData/ownedCrossRegions.ts src/localData/ownedCrossRegions.test.ts src/pages/CrossServersPage.tsx src/pages/crossServersViewModel.test.ts
git commit -m "feat: merge legacy regions in cross cards"
~~~~

---

### Task 4: Project registration, search, and ranking names through the current catalog

**Files:**
- Create: server/regionMergeProjection.ts
- Create: server/regionMergeProjection.test.ts
- Modify: server/application.ts

**Interfaces:**
- Consumes: CurrentRegionCatalog and rows that retain raw regionId.
- Produces:

~~~~ts
export interface RegistrationProjectionRow {
  regionId: number
  unionId: string
  allianceName: string
}

export interface CurrentRegistrationRegion {
  id: number
  name: string
  allianceCount: number
  sortOrder: number
}

export function currentRegionForSource(catalog: CurrentRegionCatalog, sourceRegionId: number): CurrentRegionDefinition | null
export function currentRegionNameBySource(catalog: CurrentRegionCatalog): Map<number, string>
export function sourceIdsForCurrent(catalog: CurrentRegionCatalog, currentRegionId: number): number[]
export function buildCurrentRegistrationRegions(catalog: CurrentRegionCatalog, alliances: RegistrationProjectionRow[]): CurrentRegistrationRegion[]
export function registrationAlliancesForCurrent(catalog: CurrentRegionCatalog, currentRegionId: number, alliances: RegistrationProjectionRow[]): RegistrationProjectionRow[]
~~~~

- [ ] **Step 1: Write failing projection tests**

~~~~ts
it('shows one registration option and retains source IDs on guild rows', () => {
  const alliances = [
    alliance(976, 'A'), alliance(977, 'B'),
  ]
  const options = buildCurrentRegistrationRegions(catalog976977, alliances)
  expect(options).toEqual([{ id: 976, name: '归虚山1-云裔山12', allianceCount: 2, sortOrder: 427 }])
  expect(registrationAlliancesForCurrent(catalog976977, 976, alliances).map(row => row.regionId))
    .toEqual([976, 977])
})

it('maps raw ranking region IDs to the same current display name', () => {
  expect(currentRegionNameBySource(catalog976977)).toEqual(new Map([
    [976, '归虚山1-云裔山12'], [977, '归虚山1-云裔山12'],
  ]))
})
~~~~

- [ ] **Step 2: Run and verify RED**

~~~~powershell
npm test -- --run server/regionMergeProjection.test.ts
~~~~

Expected: FAIL because projection helpers do not exist.

- [ ] **Step 3: Implement pure projection helpers and verify GREEN**

~~~~powershell
npm test -- --run server/regionMergeProjection.test.ts
~~~~

Expected: PASS.

- [ ] **Step 4: Split server loaders explicitly**

In application.ts, replace the ambiguous loader with:

~~~~ts
async function loadSourceRegions(): Promise<RegionRow[]>
async function loadCurrentRegionCatalog(): Promise<CurrentRegionCatalog>
~~~~

loadSourceRegions retains mergeFullUnionRegions(reference, stored). loadCurrentRegionCatalog calls refreshCurrentRegionCatalog using LOCAL_HISTORY_DB, runtime/data/region_merge_inference.json, and await loadSourceRegions(). Wrap it in the existing TtlCache using source JSON versions, SQLite/WAL version, and state-file version. Concurrent callers share one pending load.

- [ ] **Step 5: Keep raw-ID consumers on loadSourceRegions**

Keep these source-based:

~~~~text
loadCrossSnapshots
loadOwnedCrossGuild
loadHistoryUnionMembers
player-server catalog
collection job/account configuration
manual rating
membership and tag storage
Jiuyou source lookup
~~~~

Do not mass-replace every loadRegions call. Rename each call site deliberately.

- [ ] **Step 6: Wire current projections into user-facing paths**

Use current catalog for cross cards, registration region options, registration alliances lookup by anchor ID, search display names, ranking display names, and mountain-range display. Registration submits the guild's original regionId.

- [ ] **Step 7: Run focused regressions**

~~~~powershell
npm test -- --run server/regionMergeProjection.test.ts server/registrationDiscovery.test.ts server/localRankings.test.ts src/localData/ownedCrossRegions.test.ts src/localData/playerServers.test.ts
~~~~

Expected: PASS.

- [ ] **Step 8: Commit server projection integration**

~~~~powershell
git add server/regionMergeProjection.ts server/regionMergeProjection.test.ts server/application.ts
git commit -m "feat: project current regions across server APIs"
~~~~

---

### Task 5: Make exports source-aware without creating a 64 merge tier

**Files:**
- Modify: src/localData/exportScope.ts
- Modify: src/localData/exportScope.test.ts
- Modify: server/application.ts

**Interfaces:**
- Consumes: a guild's raw source region ID plus CurrentRegionDefinition[].
- Produces: raw source region IDs to load and export.

- [ ] **Step 1: Write failing export tests**

~~~~ts
it('exports every source region in the current merged card', () => {
  expect(resolveExportRegionIds('current', 977, [current([976, 977], 32)]))
    .toEqual([976, 977])
})

it('labels current as 32 and keeps 64 only as report aggregation', () => {
  expect(exportScopeLabel('current', 977, currentCatalog)).toBe('32 合区')
  expect(resolveExportRegionIds('region64', 977, twoAdjacentCurrent32Cards))
    .toEqual([976, 977, 978, 979])
  expect(twoAdjacentCurrent32Cards.every(row => row.size <= 32)).toBe(true)
})
~~~~

- [ ] **Step 2: Run and verify RED**

~~~~powershell
npm test -- --run src/localData/exportScope.test.ts
~~~~

Expected: FAIL because current definitions and source-list expansion are unsupported.

- [ ] **Step 3: Implement source-aware scopes**

Find the current region by id or sourceRegionIds.includes(requestedId). self returns only the guild's actual source ID. current returns all sourceRegionIds. next/region64 may combine adjacent current cards for export only; card labels and size remain 32.

- [ ] **Step 4: Update the application export loader**

Load every returned source ID through loadOwnedCrossOutput(sourceId). Keep currentGuild tied to the request route's raw regionId + unionId. Deduplicate exported guilds by unionId, preferring the newest record.

- [ ] **Step 5: Run export tests**

~~~~powershell
npm test -- --run src/localData/exportScope.test.ts src/localData/exportManifest.test.ts
~~~~

Expected: PASS.

- [ ] **Step 6: Commit export integration**

~~~~powershell
git add src/localData/exportScope.ts src/localData/exportScope.test.ts server/application.ts
git commit -m "fix: export merged current region sources"
~~~~

---

### Task 6: Aggregate administrator coverage and expose safe diagnostics

**Files:**
- Modify: src/localData/normalizers.ts
- Modify: src/localData/normalizers.test.ts
- Modify: server/application.ts

**Interfaces:**
- Consumes: current definitions, source snapshots, source-account assignments, and merge diagnostics.
- Produces: current-region coverage rows and an admin-only diagnostics response without member or credential data.

- [ ] **Step 1: Write failing coverage tests**

~~~~ts
it('marks a current card covered when either source has an account and aggregates snapshots', () => {
  const coverage = buildCrossCoverage([current([976, 977])], [
    snapshot(976, 1), snapshot(977, 2),
  ], [account(977)])
  expect(coverage.rows[0]).toMatchObject({
    id: 976,
    status: 'covered',
    accountCount: 1,
    topUnionCount: 3,
  })
})
~~~~

- [ ] **Step 2: Run and verify RED**

~~~~powershell
npm test -- --run src/localData/normalizers.test.ts
~~~~

Expected: FAIL because coverage assumes one snapshot/account ID per displayed row.

- [ ] **Step 3: Implement current coverage aggregation**

Aggregate snapshot counts and accounts across sourceRegionIds; retain the current anchor ID in public rows. Never rewrite account storage to the anchor ID.

- [ ] **Step 4: Add an admin-only diagnostics endpoint**

Add GET /local-admin/cross/region-merge-status. Return only source/current counts, tier counts, accepted/rejected aggregate counts, direct/propagated raise counts, merge-boundary rejections, and updatedAt. Do not return union IDs, member IDs, names, account labels, paths, or tokens.

- [ ] **Step 5: Update local status to count current cards**

crossTop.crossServerCount and coverage summary describe current cards. Raw-admin /local-data/cross/top retains source snapshot semantics.

- [ ] **Step 6: Run focused regressions**

~~~~powershell
npm test -- --run src/localData/normalizers.test.ts server/ratingAccountPool.test.ts
~~~~

Expected: PASS, including the guarantee that browsing never writes account storage.

- [ ] **Step 7: Commit coverage and diagnostics**

~~~~powershell
git add src/localData/normalizers.ts src/localData/normalizers.test.ts server/application.ts
git commit -m "feat: report current cross-region coverage"
~~~~

---

### Task 7: Full verification and controlled local dry run

**Files:**
- Modify only if verification reveals a test-proven defect in files from Tasks 1–6.
- Do not modify D:/桌面/问鼎台5199/runtime/data, runtime/outputs, or runtime/secrets during source verification.

**Interfaces:**
- Consumes: completed implementation.
- Produces: reproducible test/build evidence and a read-only report against the local replica's existing SQLite/catalog data.

- [ ] **Step 1: Run the targeted suite**

~~~~powershell
npm test -- --run server/regionMergeInference.test.ts server/regionMergeCatalog.test.ts server/regionMergeProjection.test.ts server/registrationDiscovery.test.ts server/localRankings.test.ts src/localData/fullUnionPool.test.ts src/localData/ownedCrossRegions.test.ts src/localData/exportScope.test.ts src/localData/normalizers.test.ts src/localData/playerServers.test.ts
~~~~

Expected: all tests PASS.

- [ ] **Step 2: Run full quality gates**

~~~~powershell
npm test -- --run
npm run lint
npm run build
git diff --check
~~~~

Expected: zero failures; build emits the client and bundled Node server.

- [ ] **Step 3: Run a read-only dry run against 5199 inputs**

Start the source server with environment variables pointing to the 5199 regions JSON, outputs directory, and history SQLite, but redirect region_merge_inference.json to a new temporary directory. Request the admin diagnostics route and record source/current counts, tier distribution, direct and propagated raises, dirty-evidence rejections, and boundary rejections.

Expected: no source input is modified and no tier exceeds 32.

- [ ] **Step 4: Validate four real redacted promotion classes**

Verify at least one available example for each of 16 -> 32, 8 -> 16, 4 -> 8, and 1 -> 4. Report only region ID/name, old tier, observed distinct count, and new tier.

- [ ] **Step 5: Review the diff for source/current ID safety**

Confirm display grouping uses the anchor ID; guild links, SQLite, history, tags, access, and current-guild lookup use sourceRegionId; current exports expand to sourceRegionIds; and no history UPDATE migrates region_id.

- [ ] **Step 6: Commit any final test-proven integration fix**

~~~~powershell
git add server src
git commit -m "test: verify current cross-region integration"
~~~~

Skip this commit if no files changed.

- [ ] **Step 7: Stop before sync or deployment**

Report implementation/test status separately from D:/桌面/问鼎台5199 synchronization, Git push, and production deployment. Those release actions require explicit execution and verification after local dry-run review.
