# Member Attribute And Guild History Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Persist real daily damage attributes, display their member history, and compare two guilds in the power history chart.

**Architecture:** Extend the existing SQLite daily-history contract and query output, then consume the nullable fields in a dedicated drawer chart. Reuse the current guild comparison dialog and state while adding comparison history to the existing power chart.

**Tech Stack:** Python 3 SQLite, React 19, TypeScript 6, Recharts 3, Vitest 4, Vite 8.

---

### Task 1: Persist Daily Member Attributes

**Files:**
- Modify: `runtime/scripts/history_db.py`
- Test: `runtime/scripts/history_db_daily_test.py`
- Test: existing focused `runtime/scripts/*history_db*test*.py` files when their fixtures match the import/query path

- [ ] Add failing tests that open both a fresh database and a legacy schema, import successful attribute rows, re-import missing attribute rows for the same date, and query member history.
- [ ] Run the focused Python tests and confirm failures are caused by missing columns or missing output fields.
- [ ] Add nullable columns, additive migration, conditional UPSERT preservation, and nullable query output.
- [ ] Rerun focused Python tests and confirm they pass.

### Task 2: Render Member Damage History

**Files:**
- Modify: `src/api/types.ts`
- Modify: `src/components/memberDetailData.ts`
- Modify: `src/components/MemberDetailDrawer.tsx`
- Modify: the existing stylesheet that owns member drawer history layout
- Test: `src/components/MemberDetailDrawer.test.tsx`

- [ ] Add failing tests for nullable attribute points, the two-series percentage chart, and the insufficient-history state.
- [ ] Run the focused Vitest file and confirm expected failures.
- [ ] Extend `MemberHistoryRow`, derive honest chart points, and add the responsive chart without altering the existing power/level visualization.
- [ ] Rerun focused tests and confirm they pass.

### Task 3: Support Dual Guild Power Series

**Files:**
- Modify: `src/pages/guildPowerChart.ts`
- Modify: `src/components/GuildPowerHistoryChart.tsx`
- Test: `src/pages/guildPowerChart.test.ts`
- Test: `src/components/GuildPowerHistoryChart.test.tsx`

- [ ] Add failing tests for primary/comparison series, names, stable colors, legend, and tooltip configuration.
- [ ] Run focused Vitest files and confirm expected failures.
- [ ] Extend chart data and rendering with an optional comparison series while preserving single-guild behavior.
- [ ] Rerun focused tests and confirm they pass.

### Task 4: Integrate Shared Comparison State

**Files:**
- Modify: `src/pages/GuildPage.tsx`
- Test: the closest existing `GuildPage` test file, or create `src/pages/GuildPage.test.tsx` if none exists

- [ ] Add failing tests for selection loading members plus history, day-range refresh, shared action state, stale-request protection, and cancellation.
- [ ] Run the focused page tests and confirm expected failures.
- [ ] Extend comparison state with target identifiers, history, loading/error behavior, and wire both page sections to the same dialog and cancel action.
- [ ] Rerun focused tests and confirm they pass.

### Task 5: Verify And Release

**Files:**
- Modify only source/test/docs files required by Tasks 1-4
- Do not stage `runtime/data`, `runtime/outputs`, `runtime/secrets`, generated build output, or local deployment state

- [ ] Run focused Python and Vitest tests, then broader related tests.
- [ ] Run `npm.cmd run lint`, `npm.cmd run build`, and `git diff --check`.
- [ ] Verify desktop/mobile UI in the local app and inspect console/network failures.
- [ ] Explicitly stage source, tests, and docs; commit and push.
- [ ] Run the repository release flow, then verify `.release-commit`, `wendingtai.service`, the daily timer, public `/healthz`, and identifiers in the served bundle.
