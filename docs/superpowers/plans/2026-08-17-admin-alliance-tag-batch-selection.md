# Admin Alliance Tag Batch Selection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add mountain-range filtering, checkbox multi-selection, full filtered-result selection, and atomic batch set/clear operations to the administrator alliance-tag panel.

**Architecture:** Extract the existing cross-server mountain range control into a reusable controlled component and keep selection rules in a pure frontend state module. Add a pure server-side alliance-tag filter/selection module, then resolve targets in `application.ts` and commit all tag changes through one `SiteAuthService` transaction. The list remains capped at 400 rendered rows, while `all-filtered` requests let the server operate on the complete matching catalog without sending every ID through the browser.

**Tech Stack:** React 19, TypeScript 6, Vite 8, Vitest 4, Node 22 `node:sqlite`, existing application HTTP router and site-auth service.

---

## File Structure

- Create `src/components/MountainRangeFilter.tsx`: controlled shared slider/number range UI.
- Create `src/components/MountainRangeFilter.test.tsx`: source/behavior contract for the shared control.
- Modify `src/pages/CrossServersPage.tsx`: consume the shared range control while retaining URL/localStorage ownership.
- Create `src/components/adminAllianceTagSelection.ts`: pure selection state and request-selector helpers.
- Create `src/components/adminAllianceTagSelection.test.ts`: explicit and all-filtered selection tests.
- Create `server/allianceTagAdmin.ts`: pure catalog filtering, mountain projection, target resolution, and batch-request validation.
- Create `server/allianceTagAdmin.test.ts`: keyword/range/filter-snapshot tests.
- Modify `server/siteAuth.ts`: atomic batch tag set/clear methods.
- Modify `server/siteAuth.test.ts`: authorization, idempotency, clear, and rollback tests.
- Modify `server/application.ts`: expanded GET and new batch route with summary audit.
- Modify `src/api/types.ts`: mountain metadata, selection union, and batch response types.
- Modify `src/api/endpoints.ts`: expanded query parameters and batch mutation client.
- Modify `src/components/AdminAllianceTagPanel.tsx`: filters, checkboxes, selection toolbar, editor, confirmation, and status handling.
- Create `src/components/AdminAllianceTagPanel.test.tsx`: UI source contract and pure integration assertions.
- Modify `src/index.css`: batch toolbar, checkbox rows, editor summary, range reuse, and mobile layout.
- Modify `docs/PROJECT_HANDOFF.md`: document administrator batch-tag behavior and server-side full-result semantics.

## Task 1: Shared Mountain Range Control

**Files:**
- Create: `src/components/MountainRangeFilter.tsx`
- Create: `src/components/MountainRangeFilter.test.tsx`
- Modify: `src/pages/CrossServersPage.tsx`

- [ ] **Step 1: Write the failing shared-control test**

Create a test that reads/render-checks the new component contract and verifies the cross-server page imports it:

```tsx
expect(source).toContain('type="range"')
expect(source).toContain('aria-label="起始山头"')
expect(source).toContain('aria-label="结束山头"')
expect(source).toContain('onReset')
expect(crossServerSource).toContain("import { MountainRangeFilter }")
```

- [ ] **Step 2: Run the test and verify RED**

Run:

```powershell
npm test -- --run src/components/MountainRangeFilter.test.tsx
```

Expected: FAIL because `MountainRangeFilter.tsx` does not exist.

- [ ] **Step 3: Implement the controlled component**

Use this public contract:

```tsx
export interface MountainRangeValue {
  minSid: number
  maxSid: number
}

export interface MountainRangeCatalog extends MountainRangeValue {
  names: string[]
}

export function MountainRangeFilter(props: {
  catalog: MountainRangeCatalog
  value: MountainRangeValue
  onChange: (value: MountainRangeValue) => void
  onReset: () => void
  disabled?: boolean
})
```

Move clamping, slider fill percentages, range inputs, mountain labels, and the `全部` command out of `CrossServersPage`. Keep `mountainLabel()` in the shared module and keep URL/localStorage state in the page.

- [ ] **Step 4: Run shared and cross-server tests**

Run:

```powershell
npm test -- --run src/components/MountainRangeFilter.test.tsx src/pages/CrossServersPage.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit the shared component**

```powershell
git add src/components/MountainRangeFilter.tsx src/components/MountainRangeFilter.test.tsx src/pages/CrossServersPage.tsx
git commit -m "refactor: share mountain range filter"
```

## Task 2: Pure Batch Selection Model

**Files:**
- Create: `src/components/adminAllianceTagSelection.ts`
- Create: `src/components/adminAllianceTagSelection.test.ts`

- [ ] **Step 1: Write failing selection tests**

Cover explicit selection, all-filtered selection, exclusion/restoration, counts, row state, clear, and request conversion:

```ts
const filter = { query: '无极', minSid: 100, maxSid: 200 }
const all = selectAllFiltered(filter, 600)
expect(selectionCount(all)).toBe(600)
const excluded = toggleAllianceSelection(all, '408:3111907704')
expect(selectionCount(excluded)).toBe(599)
expect(isAllianceSelected(excluded, '408:3111907704')).toBe(false)
expect(toBatchSelection(excluded)).toEqual({
  mode: 'all-filtered',
  filter,
  expectedTotal: 600,
  excludedKeys: [{ regionId: 408, unionId: '3111907704' }],
})
```

- [ ] **Step 2: Run the selection test and verify RED**

```powershell
npm test -- --run src/components/adminAllianceTagSelection.test.ts
```

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement the selection union and helpers**

Use these exact state variants:

```ts
export interface AppliedAllianceTagFilter {
  query: string
  minSid: number
  maxSid: number
}

export type AllianceTagSelectionState =
  | { mode: 'explicit'; keys: ReadonlySet<string> }
  | {
      mode: 'all-filtered'
      filter: AppliedAllianceTagFilter
      matchedTotal: number
      excludedKeys: ReadonlySet<string>
    }
```

Export `allianceKey`, `parseAllianceKey`, `emptyAllianceTagSelection`, `toggleAllianceSelection`, `selectAllFiltered`, `clearAllianceSelection`, `selectionCount`, `isAllianceSelected`, and `toBatchSelection`. Reject malformed keys in `parseAllianceKey` rather than emitting invalid request entries.

- [ ] **Step 4: Run the selection tests and verify GREEN**

```powershell
npm test -- --run src/components/adminAllianceTagSelection.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit the selection model**

```powershell
git add src/components/adminAllianceTagSelection.ts src/components/adminAllianceTagSelection.test.ts
git commit -m "feat: model batch alliance selection"
```

## Task 3: Server Filtering and Atomic Batch Mutation

**Files:**
- Create: `server/allianceTagAdmin.ts`
- Create: `server/allianceTagAdmin.test.ts`
- Modify: `server/siteAuth.ts`
- Modify: `server/siteAuth.test.ts`
- Modify: `server/application.ts`

- [ ] **Step 1: Write failing pure filter tests**

Create fixtures containing two cross-server ranges and more than one alliance. Verify inclusive overlap, keyword matches, excluded-key removal, duplicate removal, and expected-total conflicts:

```ts
const catalogRows = projectAllianceTagRows(rows, regions)
expect(filterAllianceTagRows(catalogRows, {
  query: '无极', minSid: 130, maxSid: 140,
}).map((row) => row.unionId)).toEqual(['3111907704'])

expect(() => resolveAllianceTagBatchTargets(catalogRows, {
  mode: 'all-filtered',
  filter: { query: '', minSid: 1, maxSid: 1019 },
  expectedTotal: 99,
  excludedKeys: [],
})).toThrowError(/selection_changed/)
```

- [ ] **Step 2: Run the pure server test and verify RED**

```powershell
npm test -- --run server/allianceTagAdmin.test.ts
```

Expected: FAIL because the module does not exist.

- [ ] **Step 3: Implement shared server filter and request validation**

Export:

```ts
export function projectAllianceTagRows(
  alliances: RegistrationAllianceLike[],
  regions: RegionRow[],
): AllianceTagAdminCatalogRow[]

export function filterAllianceTagRows(
  rows: AllianceTagAdminCatalogRow[],
  filter: { query: string; minSid: number; maxSid: number },
): AllianceTagAdminCatalogRow[]

export function resolveAllianceTagBatchTargets(
  rows: AllianceTagAdminCatalogRow[],
  selection: unknown,
): AllianceTagAdminCatalogRow[]
```

Use the same inclusive overlap predicate as `filterOwnedCrossRegions`: `row.maxSid >= minSid && row.minSid <= maxSid`. Explicit mode accepts at most 400 unique keys. All-filtered mode compares the recomputed count with `expectedTotal`, validates every exclusion belongs to the match, then removes exclusions. Return `SiteAuthError`-compatible error codes: `invalid_selection`, `selection_changed`, `empty_selection`, and `alliance_not_found`.

- [ ] **Step 4: Write failing `SiteAuthService` batch tests**

Add tests that prove:

```ts
expect(service.setAllianceTagsBatch(admin, [alliance, secondAlliance], {
  tagName: '九霄联盟', tagColor: '#49A985',
})).toMatchObject({ matched: 2, changed: 2, unchanged: 0 })

expect(service.setAllianceTagsBatch(admin, [alliance, secondAlliance], {
  tagName: '九霄联盟', tagColor: '#49a985',
})).toMatchObject({ matched: 2, changed: 0, unchanged: 2 })

expect(service.clearAllianceTagsBatch(admin, [alliance, secondAlliance]))
  .toMatchObject({ matched: 2, changed: 2, unchanged: 0 })
```

Also inject a failing statement/constraint fixture and assert neither target remains changed after rollback.

- [ ] **Step 5: Implement atomic set/clear methods**

Refactor tag validation into one private helper and add:

```ts
setAllianceTagsBatch(
  admin: SiteUser,
  alliances: SiteAllianceIdentity[],
  input: { tagName: unknown; tagColor: unknown },
): { matched: number; changed: number; unchanged: number; tagName: string; tagColor: string }

clearAllianceTagsBatch(
  admin: SiteUser,
  alliances: SiteAllianceIdentity[],
): { matched: number; changed: number; unchanged: number }
```

Validate all inputs before `BEGIN IMMEDIATE`, use one timestamp for the batch, compare existing values to count unchanged rows, execute one prepared upsert/delete statement in a try/commit/catch/rollback block, and keep current single-row methods as wrappers over the batch methods.

- [ ] **Step 6: Add GET range filtering and POST batch route**

In `application.ts`, load registration alliances, regions, and mountain catalog together. GET parses `q`, `sid_min`, and `sid_max`, projects rows through `server/allianceTagAdmin.ts`, returns the first 400 rows plus full `total`, `tags`, and `mountains`.

Add `POST /api/admin/alliance-tags/batch` before the existing single-row POST route:

```ts
const targets = resolveAllianceTagBatchTargets(catalogRows, input.selection)
const result = input.operation === 'clear'
  ? siteAuth.clearAllianceTagsBatch(localUser, targets)
  : siteAuth.setAllianceTagsBatch(localUser, targets, {
      tagName: input.tagName,
      tagColor: input.tagColor,
    })
auditRequest(req, 'admin_alliance_tags_batch_changed', true, {
  operation: input.operation,
  selectionMode,
  matched: result.matched,
  changed: result.changed,
  unchanged: result.unchanged,
  tagName: input.operation === 'set' ? cleanText(input.tagName) : undefined,
  tagColor: input.operation === 'set' ? cleanText(input.tagColor).toLowerCase() : undefined,
}, localUser)
```

Never audit the complete ID list. Convert `selection_changed` to HTTP 409 and preserve existing admin 403 behavior.

- [ ] **Step 7: Run backend tests**

```powershell
npm test -- --run server/allianceTagAdmin.test.ts server/siteAuth.test.ts
```

Expected: PASS.

- [ ] **Step 8: Commit backend implementation**

```powershell
git add server/allianceTagAdmin.ts server/allianceTagAdmin.test.ts server/siteAuth.ts server/siteAuth.test.ts server/application.ts
git commit -m "feat: add atomic alliance tag batches"
```

## Task 4: API Client and Administrator Panel Integration

**Files:**
- Modify: `src/api/types.ts`
- Modify: `src/api/endpoints.ts`
- Modify: `src/components/AdminAllianceTagPanel.tsx`
- Create: `src/components/AdminAllianceTagPanel.test.tsx`
- Modify: `src/index.css`

- [ ] **Step 1: Write the failing panel contract test**

Assert the panel uses the shared range control and pure selection model, renders native checkboxes, full-filter commands, counts, batch save/clear commands, and selection-conflict copy:

```ts
expect(source).toContain('MountainRangeFilter')
expect(source).toContain('type="checkbox"')
expect(source).toContain('全选筛选结果')
expect(source).toContain('取消选择')
expect(source).toContain('已选择')
expect(source).toContain('batchAllianceTags')
expect(source).toContain('筛选结果已变化，请重新选择')
```

- [ ] **Step 2: Run the panel test and verify RED**

```powershell
npm test -- --run src/components/AdminAllianceTagPanel.test.tsx
```

Expected: FAIL because the panel still has single-select behavior.

- [ ] **Step 3: Extend API types and endpoint functions**

Add `minSid/maxSid` to rows, `mountains` to the response, the discriminated `AllianceTagBatchSelection`, request, and response types from the design. Change the clients to:

```ts
fetchAllianceTags({ query, minSid, maxSid })
batchAllianceTags({ operation, selection, tagName, tagColor })
```

The batch client posts only the discriminated selector and tag fields; it must not expand all-filtered mode into thousands of keys.

- [ ] **Step 4: Integrate filtering and selection into the panel**

Maintain draft inputs and an applied filter. `load()` uses the applied filter; submitting search or changing the range clears selection before applying the next filter. Replace the listbox buttons with non-nested checkbox rows. Use `aria-checked`, an indeterminate select-all checkbox ref, `aria-busy`, and stable `${regionId}:${unionId}` keys.

For editor behavior:

- one explicit selected visible row: show its identity and prefill its tag;
- multiple/all-filtered selection: show count, leave mixed tag name blank unless the administrator selects/enters one;
- save and clear: confirm the operation and count, call the batch endpoint, refresh, then clear selection;
- `selection_changed`: clear selection, reload, and show the required conflict message;
- other failures: preserve selection and inputs for retry.

- [ ] **Step 5: Add restrained responsive styles**

Add classes for `.admin-alliance-batch-toolbar`, `.admin-alliance-check-row`, `.admin-alliance-selection-count`, and `.admin-tag-editor-summary`. Reuse `.distribution-range` styles without nesting a card inside the editor. At the existing mobile breakpoint, stack selection commands and keep checkbox rows as a stable two-column layout so labels and power/tag metadata do not overlap.

- [ ] **Step 6: Run frontend tests**

```powershell
npm test -- --run src/components/AdminAllianceTagPanel.test.tsx src/components/adminAllianceTagSelection.test.ts src/components/MountainRangeFilter.test.tsx src/pages/CrossServersPage.test.ts
```

Expected: PASS.

- [ ] **Step 7: Commit frontend integration**

```powershell
git add src/api/types.ts src/api/endpoints.ts src/components/AdminAllianceTagPanel.tsx src/components/AdminAllianceTagPanel.test.tsx src/index.css
git commit -m "feat: batch edit alliance tags"
```

## Task 5: Documentation and End-to-End Verification

**Files:**
- Modify: `docs/PROJECT_HANDOFF.md`

- [ ] **Step 1: Update the handoff**

Document that alliance-tag administration supports keyword and mountain-range filtering, explicit multi-select, server-side full-filter selection beyond the 400-row display cap, atomic batch set/clear, and 409 refresh on catalog drift.

- [ ] **Step 2: Run all automated verification**

```powershell
npm test -- --run
npm run lint
npm run build
git diff --check
```

Expected: all tests pass, lint has no new errors, build exits 0, and diff check exits 0.

- [ ] **Step 3: Start the local development server**

```powershell
npm run dev -- --host 127.0.0.1 --port 5199
```

If 5199 is occupied, use the next available port and record it.

- [ ] **Step 4: Browser-verify administrator workflows**

With an administrator session and non-production local data, verify at `1440x1100` and `390x844`:

- search and mountain range combine correctly;
- explicit check/uncheck and all-filtered selection show the right count;
- an all-filtered selection larger than 400 is not truncated;
- visible exclusions reduce the count;
- set/clear confirmations state the exact target count;
- success clears selection and refreshes tag pills;
- selection conflict refreshes without writing;
- loading, empty, error, and mobile layouts do not overlap.

Do not use production runtime or credentials for browser acceptance.

- [ ] **Step 5: Commit documentation and final fixes**

```powershell
git add docs/PROJECT_HANDOFF.md
git commit -m "docs: hand off batch alliance tags"
```

- [ ] **Step 6: Final branch review**

Review all commits since `673bc0e`, confirm no `runtime/data`, `runtime/outputs`, `runtime/secrets`, credentials, generated `dist`, or local screenshots are tracked, and report that deployment was not performed unless the user separately requests it.
