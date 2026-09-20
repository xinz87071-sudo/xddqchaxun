# 跨服成员评级手动补采系统 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在不改变现有评级采集、自动更新和单账号采集语义的前提下，新增管理员可配置账号山头责任范围并按指定山头范围手动补采游戏评级的独立系统。

**Architecture:** Node 服务端负责账号安全投影、山头解析、冻结目标快照、任务互斥和子进程生命周期；独立 Python 采集器只读取冻结快照并直接请求 `201604/1604`，由单一聚合器串行写入评级专用 SQLite 事务。React 管理端在原有评级区块之后增加独立面板，账号管理页增加所在山头筛选与责任范围编辑；旧评级接口、脚本、任务 JSON 和定时任务保持原样。

**Tech Stack:** TypeScript、React、Vite、Vitest、Node.js、Python 3、unittest、SQLite、WebSocket、PowerShell。

**Spec:** `docs/superpowers/specs/2026-09-20-manual-rating-backfill-design.md`

## Global Constraints

- 代码源只在 `D:\桌面\xddqchaxun` 修改；`D:\桌面\问鼎台5199` 仅通过 `npm run sync:local` 同步受管源码。
- 不读取、打印、提交或复制密码、Token、Cookie、完整 login JSON、私密 CSV/XLSX 内容。
- 新功能不修改旧接口 `/local-admin/rating-accounts/monthly-update`、`/local-admin/rating-update/jobs/:jobId` 与 `/local-admin/cross-accounts/:accountId/rating-collection` 的请求、响应和行为。
- 新手动任务不进入定时任务；未配置 `manualRatingScope` 的账号不参加新任务，但继续参加旧评级采集。
- 账号责任范围允许重叠；重复尝试增加 `attemptTotal`，不增加 `targetUnionTotal`。
- 页面和任务产物只展示“完全缺失”，不产生“部分缺失”。无目标山头归类为 `no_target`，不归类为缺失。
- 任务资格要求 `ratingAccount === true`、`tokenStatus === 'valid'`、登录材料文件存在且含 `ret=0` 的 `playerId`、`token`、`wsAddress`。
- 手动补采只写合法整数 `rate=0..4`，且只更新已存在、仍在盟成员的评级字段；不得补造成员日记录或修改战力、属性、等级、小世界、神脊、成员关系和 `collection_runs`。
- 只有 `completed` 与 `completed_with_failures` 可以更新 `runtime/data/manual_rating_backfill_state.json`。
- 所有新增行为按测试先行完成；每个任务独立验证后再进入下一任务。

---

### Task 1: 纯领域模型、山头解析与缺失区间算法

**Files:**
- Create: `server/manualRatingBackfill.ts`
- Create: `server/manualRatingBackfill.test.ts`
- Read: `src/localData/ownedCrossRegions.ts`
- Read: `src/localData/fullUnionPool.ts`

**Interfaces:**
- Consumes: `StoredCrossAccount`、山头目录及当前已知妖盟投影。
- Produces:
  ```ts
  export interface ManualRatingScope { minSid: number; maxSid: number; updatedAt: string }
  export interface ManualRatingTarget {
    targetSid: number
    targetRegionId: number
    targetUnionId: string
    targetServerId: number
    unionName: string
  }
  export function normalizeManualRatingScope(input: unknown, maxSid: number): { minSid: number; maxSid: number }
  export function resolveAccountHomeMountain(account: Pick<StoredCrossAccount, 'serverId'>, regions: SourceRegion[], mountains: MountainCatalogRow[]): { sid: number; name: string } | null
  export function buildManualRatingTargetSnapshot(input: SnapshotInput): ManualRatingTargetSnapshot
  export function selectManualRatingAccounts(accounts: SafeManualAccount[], minSid: number, maxSid: number): SafeManualAccount[]
  export function buildManualRatingCoverage(input: CoverageInput): ManualRatingCoverage
  export function mergeManualRatingAttempts(attempts: ManualRatingAttempt[]): ManualRatingUnionResult[]
  export function calculateCompleteMissingRanges(targets: ManualRatingTarget[], successfulKeys: Set<string>, minSid: number, maxSid: number): MissingSummary
  export function updateManualBackfillState(previous: ManualBackfillState, job: ManualRatingBackfillJob): ManualBackfillState
  ```

- [ ] **Step 1: 写失败测试**

  在 `server/manualRatingBackfill.test.ts` 覆盖：范围端点校验；六位和七位完整服号唯一映射；歧义或未命中返回 `null`；目标按 `(targetRegionId,targetUnionId)` 去重；重叠账号全部保留；目标成功优先于失败；同成员取 `(finishedAt,attemptSequence)` 最大值；有目标但全部失败才是 `complete_missing`；无目标是 `no_target`；连续山头正确压缩；失败任务不更新长期状态。

- [ ] **Step 2: 验证测试因缺少模块而失败**

  Run:
  ```powershell
  npx vitest run server/manualRatingBackfill.test.ts
  ```
  Expected: FAIL，错误明确指向 `server/manualRatingBackfill.ts` 或导出函数不存在。

- [ ] **Step 3: 实现最小纯函数模块**

  所有函数只接收普通对象并返回新对象，不读写磁盘、不读取账号凭据、不启动进程。快照排序固定为 `targetSid,targetRegionId,targetUnionId`，摘要对稳定 JSON 做 SHA-256；任务目标 key 固定为 `${targetRegionId}:${targetUnionId}`。

- [ ] **Step 4: 验证领域测试通过**

  Run:
  ```powershell
  npx vitest run server/manualRatingBackfill.test.ts
  ```
  Expected: PASS，0 failed。

- [ ] **Step 5: 提交**

  ```powershell
  git add server/manualRatingBackfill.ts server/manualRatingBackfill.test.ts
  git commit -m "feat: add manual rating backfill domain model"
  ```

---

### Task 2: 账号安全投影与责任范围持久化

**Files:**
- Modify: `src/localData/types.ts`
- Modify: `src/localData/normalizers.ts`
- Modify: `server/application.ts`
- Modify: `server/ratingAccountPool.test.ts`
- Create: `server/manualRatingScope.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `normalizeManualRatingScope()` 与 `resolveAccountHomeMountain()`。
- Produces:
  ```text
  POST   /local-admin/cross-accounts/:accountId/manual-rating-scope
  DELETE /local-admin/cross-accounts/:accountId/manual-rating-scope
  ```
  `SafeCrossAccount` 新增 `manualRatingScope`、`homeMountainSid`、`homeMountainName`，但仍不暴露 `token`、`loginMaterialPath` 或凭据。

- [ ] **Step 1: 写失败测试**

  测试合法保存、端点反转/越界返回 400、不存在账号返回 404、清除范围、旧账号无字段兼容、仅 `cross_accounts.local.json` 被写入、响应不含敏感字段、六位与七位服号的所在山头投影。

- [ ] **Step 2: 验证测试失败**

  Run:
  ```powershell
  npx vitest run server/manualRatingScope.test.ts server/ratingAccountPool.test.ts
  ```
  Expected: FAIL，新路由或新字段不存在；旧测试仍应通过其既有断言。

- [ ] **Step 3: 实现类型、投影和独立路由**

  保存操作只更新目标账号的：
  ```ts
  manualRatingScope: { minSid, maxSid, updatedAt: new Date().toISOString() }
  ```
  清除操作删除或设为 `null`。写入沿用运行账号 JSON 的原子写方式，不调用私密 CSV/XLSX 同步队列。`/local-admin/cross-accounts` 在脱敏后追加实时派生的 `homeMountainSid/homeMountainName`。

- [ ] **Step 4: 验证新旧账号测试通过**

  Run:
  ```powershell
  npx vitest run server/manualRatingScope.test.ts server/ratingAccountPool.test.ts server/productionRuntime.test.ts
  ```
  Expected: PASS，旧评级账号加入、单账号采集和脱敏断言不变。

- [ ] **Step 5: 提交**

  ```powershell
  git add src/localData/types.ts src/localData/normalizers.ts server/application.ts server/manualRatingScope.test.ts server/ratingAccountPool.test.ts
  git commit -m "feat: persist manual rating account scopes"
  ```

---

### Task 3: 评级专用 SQLite 事务与幂等审计

**Files:**
- Modify: `runtime/scripts/history_db.py`
- Modify: `runtime/scripts/test_history_db.py`

**Interfaces:**
- Produces:
  ```python
  def persist_game_ratings(
      rows,
      *,
      region_id: int,
      union_id: str,
      recorded_at: str,
      job_id: str,
      attempt_sequence: int,
      db_path=DEFAULT_DB_PATH,
      connection=None,
  ) -> dict[str, int]:
      ...
  ```
  并新增 `member_rating_observations`，主键为 `(job_id,attempt_sequence,player_id)`。

- [ ] **Step 1: 写失败测试**

  使用临时 SQLite 验证：仅 `0..4` 整数有效；字符串、布尔值、负数和 `5` 被跳过；仅当前 `member_union_status` 中仍属于目标盟的成员可写；更新现有当日 `member_daily_history.rate`；无当日行时不插入；保留战力和全部属性；失败/空输入不清除旧评级；同一 observation 重放幂等；事务异常完全回滚。

- [ ] **Step 2: 验证测试失败**

  Run:
  ```powershell
  Set-Location runtime/scripts
  python -m unittest test_history_db.HistoryDatabaseTest.test_persist_game_ratings_updates_only_existing_members
  ```
  Expected: FAIL，`persist_game_ratings` 尚不存在。

- [ ] **Step 3: 实现迁移与事务**

  在既有 schema 初始化中使用 `CREATE TABLE IF NOT EXISTS` 创建审计表；单事务先写 observation，再按目标 `region_id/union_id/player_id` 条件更新 `member_union_status.rate`，随后仅更新已存在的当日行。返回 `received/valid/observed/statusUpdated/dailyUpdated/skipped` 计数。

- [ ] **Step 4: 验证数据库测试通过**

  Run:
  ```powershell
  Set-Location runtime/scripts
  python -m unittest test_history_db
  ```
  Expected: PASS，0 failures；既有“缺失评级不覆盖有效值”测试继续通过。

- [ ] **Step 5: 提交**

  ```powershell
  git add runtime/scripts/history_db.py runtime/scripts/test_history_db.py
  git commit -m "feat: persist manual game rating observations"
  ```

---

### Task 4: 离线采集器核心、任务产物与完全缺失汇总

**Files:**
- Create: `runtime/scripts/collect_manual_rating_backfill.py`
- Create: `runtime/scripts/test_collect_manual_rating_backfill.py`

**Interfaces:**
- Consumes: `target_snapshot.json`、运行账号 JSON、Task 3 的 `persist_game_ratings()`。
- Produces:
  ```text
  runtime/outputs/manual_rating_backfill/<jobId>/job.json
  runtime/outputs/manual_rating_backfill/<jobId>/attempts.jsonl
  runtime/data/manual_rating_backfill_state.json
  ```
  以及纯函数 `eligible_manual_accounts()`、`build_work_items()`、`normalize_rating_members()`、`classify_rating_response()`、`calculate_complete_missing_ranges()`。

- [ ] **Step 1: 写失败测试**

  覆盖严格登录材料资格、范围交集、重叠账号保留、目标去重、`attemptTotal` 与 `targetUnionTotal` 分离、合法评级解析、错误分类 `login_unavailable/timeout/ret_error/no_valid_rating/persist_failed`、任一成功覆盖失败、无目标不计缺失、失败任务不更新长期状态、任务文件原子写入与 attempts JSONL 脱敏。

- [ ] **Step 2: 验证测试失败**

  Run:
  ```powershell
  Set-Location runtime/scripts
  python -m unittest test_collect_manual_rating_backfill
  ```
  Expected: FAIL，新模块不存在。

- [ ] **Step 3: 实现离线核心与 CLI**

  CLI 使用：
  ```text
  --job-id
  --target-snapshot
  --accounts-file
  --db
  --output-root
  --state-file
  --max-account-concurrency
  --request-timeout
  ```
  写入的 `participatingAccounts` 只包含账号 ID/标签/所在山头/范围/计数，不包含 token、密码、Cookie、login JSON 路径或原始帧。

- [ ] **Step 4: 验证离线测试通过**

  Run:
  ```powershell
  Set-Location runtime/scripts
  python -m unittest test_collect_manual_rating_backfill test_history_db
  ```
  Expected: PASS，0 failures。

- [ ] **Step 5: 提交**

  ```powershell
  git add runtime/scripts/collect_manual_rating_backfill.py runtime/scripts/test_collect_manual_rating_backfill.py
  git commit -m "feat: add manual rating backfill collector core"
  ```

---

### Task 5: WSS 执行、账号内串行与单写入者

**Files:**
- Modify: `runtime/scripts/collect_manual_rating_backfill.py`
- Modify: `runtime/scripts/test_collect_manual_rating_backfill.py`
- Read: `runtime/scripts/direct_cross_top_unions_ws.py`
- Read: `runtime/scripts/direct_union_detail_ws.py`

**Interfaces:**
- Consumes: `ws_connect_and_login()`、`request_union_detail_in_group()`、`decode_rsp_union_detail()`、Task 4 工作项。
- Produces: `collect_account_targets()` 与 `run_manual_rating_backfill()`；每账号一个 WSS，账号内串行，账号间有界并发，结果进入单一写库聚合器。

- [ ] **Step 1: 写失败测试**

  用离线 fake WSS/注入依赖验证：不请求 `201651` 或 `22103`；每个目标只发送 `201604`；请求携带冻结快照的 `targetUnionId/targetServerId`；同账号不并发；不同账号最多达到配置并发；单一 writer 按 attemptSequence 串行提交；后续失败不覆盖先前成功；每条尝试追加一行脱敏 JSON。

- [ ] **Step 2: 验证测试失败**

  Run:
  ```powershell
  Set-Location runtime/scripts
  python -m unittest test_collect_manual_rating_backfill.ManualRatingBackfillAsyncTest
  ```
  Expected: FAIL，异步执行接口不存在。

- [ ] **Step 3: 实现 WSS 执行层**

  复用协议模块的登录和 `201604/1604` 函数，但绝不调用 `direct_cross_top_unions_ws.run()`。登录材料在执行时再次验证；每个账号异常只终止该账号的剩余工作并记为失败，不取消其他账号；聚合器收到合法结果后调用 Task 3 事务，只有事务提交成功才将目标标为成功。

- [ ] **Step 4: 验证采集器与旧协议回归**

  Run:
  ```powershell
  Set-Location runtime/scripts
  python -m unittest test_collect_manual_rating_backfill test_direct_cross_top_unions_ws test_daily_update_cross_regions test_collect_cross_region test_history_db
  python -m py_compile collect_manual_rating_backfill.py direct_cross_top_unions_ws.py daily_update_cross_regions.py history_db.py
  ```
  Expected: 全部 PASS，py_compile exit 0。

- [ ] **Step 5: 提交**

  ```powershell
  git add runtime/scripts/collect_manual_rating_backfill.py runtime/scripts/test_collect_manual_rating_backfill.py
  git commit -m "feat: execute scoped manual rating collection"
  ```

---

### Task 6: 覆盖概览、冻结快照、任务生命周期与互斥

**Files:**
- Modify: `server/application.ts`
- Modify: `server/manualRatingBackfill.ts`
- Modify: `server/manualRatingBackfill.test.ts`
- Create: `server/manualRatingBackfillRoutes.test.ts`

**Interfaces:**
- Produces:
  ```text
  GET  /local-admin/manual-rating/coverage?minSid=1&maxSid=200
  POST /local-admin/manual-rating/jobs
  GET  /local-admin/manual-rating/jobs/:jobId
  ```
  任务目录固定为 `runtime/outputs/manual_rating_backfill/<jobId>/`。

- [ ] **Step 1: 写失败测试**

  测试管理员鉴权、范围校验、覆盖概览、无目标/无账号范围、冻结快照字段与摘要、启动 Python 参数、任务读取、子进程 `exit/error` 清理 active ID、启动失败落 `failed`、旧评级/全妖盟/全成员/九幽与新任务双向互斥、旧任务无新任务时仍可启动。

- [ ] **Step 2: 验证测试失败**

  Run:
  ```powershell
  npx vitest run server/manualRatingBackfillRoutes.test.ts server/manualRatingBackfill.test.ts
  ```
  Expected: FAIL，新路由和 active ID 不存在。

- [ ] **Step 3: 实现服务端生命周期**

  新增 `activeManualRatingJobId`；POST 启动时加载当前目录，生成包含 `schemaVersion/jobId/generatedAt/catalogDigest/exclusionDigest/requestedMinSid/requestedMaxSid/targets/sha256` 的冻结快照并原子写盘，然后 spawn 独立 Python。coverage 和 job API 只返回脱敏 DTO。所有旧任务启动检查增加新 active ID；新任务检查全部旧 active 状态。

- [ ] **Step 4: 验证服务端及旧入口回归**

  Run:
  ```powershell
  npx vitest run server/manualRatingBackfillRoutes.test.ts server/manualRatingBackfill.test.ts server/ratingAccountPool.test.ts server/productionRuntime.test.ts server/startupDataMigrations.test.ts
  ```
  Expected: PASS，旧评级入口 URL、body、mode 与任务类型断言保持不变。

- [ ] **Step 5: 提交**

  ```powershell
  git add server/application.ts server/manualRatingBackfill.ts server/manualRatingBackfill.test.ts server/manualRatingBackfillRoutes.test.ts
  git commit -m "feat: add manual rating backfill job api"
  ```

---

### Task 7: 前端类型与客户端 API

**Files:**
- Modify: `src/localData/types.ts`
- Modify: `src/localData/client.ts`
- Modify: `src/localData/client.test.ts`

**Interfaces:**
- Produces:
  ```ts
  updateCrossAccountManualRatingScope(accountId, { minSid, maxSid })
  clearCrossAccountManualRatingScope(accountId)
  fetchManualRatingCoverage({ minSid, maxSid })
  startManualRatingBackfill({ minSid, maxSid })
  fetchManualRatingBackfillJob(jobId)
  ```
  以及独立的 `ManualRatingBackfillJob`、`ManualRatingCoverage`、`ManualRatingMissingRange` 类型。

- [ ] **Step 1: 写失败测试**

  在 `client.test.ts` 精确断言 scope POST/DELETE、coverage 查询参数、job POST/GET URL、JSON body、非 2xx 错误传播；断言新类型不复用或扩展旧 `RatingUpdateJob`。

- [ ] **Step 2: 验证测试失败**

  Run:
  ```powershell
  npx vitest run src/localData/client.test.ts
  ```
  Expected: FAIL，新导出函数不存在。

- [ ] **Step 3: 实现类型和客户端函数**

  使用既有 `fetchJson` 和管理员请求约定；coverage 仅在端点存在时传 `minSid/maxSid`；新 DTO 字段与服务端完全一致，任务状态限定为 `pending|running|completed|completed_with_failures|failed`。

- [ ] **Step 4: 验证客户端测试通过**

  Run:
  ```powershell
  npx vitest run src/localData/client.test.ts
  ```
  Expected: PASS，0 failed。

- [ ] **Step 5: 提交**

  ```powershell
  git add src/localData/types.ts src/localData/client.ts src/localData/client.test.ts
  git commit -m "feat: add manual rating backfill client api"
  ```

---

### Task 8: 账号所在山头筛选与责任范围编辑

**Files:**
- Modify: `src/components/MountainRangeFilter.tsx`
- Modify: `src/components/MountainRangeFilter.test.tsx`
- Modify: `src/components/AdminGuildAccountPanel.tsx`
- Modify: `src/components/AdminGuildAccountPanel.test.ts`
- Modify: `src/index.css`

**Interfaces:**
- Consumes: Task 7 scope API 和 `SafeCrossAccount` 安全字段。
- Produces: 账号列表中的“所在山头”“手动补评级范围”、所在山头范围筛选、范围保存/清除交互。

- [ ] **Step 1: 写失败测试**

  覆盖 `MountainRangeFilter heading` 可选标题；账号搜索包含山头编号和名称；所在山头筛选只影响可见列表；未知山头显示“未知”；未配置显示“未配置”；编辑器以现有范围初始化；保存与清除调用独立 API；操作不触发旧采集、不修改 `ratingAccount/topN`；源码和 DOM 文案不暴露敏感字段。

- [ ] **Step 2: 验证测试失败**

  Run:
  ```powershell
  npx vitest run src/components/MountainRangeFilter.test.tsx src/components/AdminGuildAccountPanel.test.ts
  ```
  Expected: FAIL，新 UI 和调用不存在。

- [ ] **Step 3: 实现账号 UI**

  山头筛选与责任范围编辑使用不同本地 state；筛选不写后端。每个账号只有点击保存时写 scope，点击清除时 DELETE。按钮与输入在移动端单列显示，账号卡片原有刷新/采集/移除操作保持顺序和语义。

- [ ] **Step 4: 验证账号 UI 测试通过**

  Run:
  ```powershell
  npx vitest run src/components/MountainRangeFilter.test.tsx src/components/AdminGuildAccountPanel.test.ts src/components/AdminCrossAccountPanel.test.ts
  ```
  Expected: PASS，0 failed。

- [ ] **Step 5: 提交**

  ```powershell
  git add src/components/MountainRangeFilter.tsx src/components/MountainRangeFilter.test.tsx src/components/AdminGuildAccountPanel.tsx src/components/AdminGuildAccountPanel.test.ts src/index.css
  git commit -m "feat: configure manual rating mountain scopes"
  ```

---

### Task 9: 独立手动补采管理面板

**Files:**
- Create: `src/components/AdminManualRatingBackfillPanel.tsx`
- Create: `src/components/AdminManualRatingBackfillPanel.test.tsx`
- Modify: `src/pages/AdminPage.tsx`
- Modify: `src/pages/AdminPage.test.ts`
- Modify: `src/index.css`

**Interfaces:**
- Consumes: Task 7 coverage/start/job API 与山头目录。
- Produces: 旧“成员评级更新”区块之后的“手动补采游戏评级”独立面板。

- [ ] **Step 1: 写失败测试**

  覆盖默认山头范围、范围变化重新加载 coverage、启动前显示目标山头/妖盟/可用账号数、运行时轮询、目标妖盟与账号尝试分开计数、完成后只显示“完全缺失”和“无目标”、不出现“部分缺失”、启动/运行错误可见、运行时按钮禁用、旧两个评级按钮及旧 client 调用完整保留。

- [ ] **Step 2: 验证测试失败**

  Run:
  ```powershell
  npx vitest run src/components/AdminManualRatingBackfillPanel.test.tsx src/pages/AdminPage.test.ts
  ```
  Expected: FAIL，新组件尚不存在。

- [ ] **Step 3: 实现独立面板与页面挂载**

  组件持有自己的 range、coverage、jobId、job、loading、error；仅状态为 `pending/running` 时轮询；终态停止。缺失区间使用 `129–149 山头` 或 `210 山头`；诊断列表只显示脱敏账号标签、山头范围、成功/失败计数和错误类别。

- [ ] **Step 4: 验证面板及旧评级 UI 回归**

  Run:
  ```powershell
  npx vitest run src/components/AdminManualRatingBackfillPanel.test.tsx src/pages/AdminPage.test.ts src/localData/client.test.ts
  ```
  Expected: PASS；旧 `onRatingUpdate('only-pending-month')` 与 `onRatingUpdate('all-rating')` 断言继续通过。

- [ ] **Step 5: 提交**

  ```powershell
  git add src/components/AdminManualRatingBackfillPanel.tsx src/components/AdminManualRatingBackfillPanel.test.tsx src/pages/AdminPage.tsx src/pages/AdminPage.test.ts src/index.css
  git commit -m "feat: add manual game rating backfill panel"
  ```

---

### Task 10: 完整回归、离线端到端回放与本地 5199 验收

**Files:**
- Modify only if a regression is proven: files already listed in Tasks 1–9.
- Do not modify or copy: `runtime/data/**`、`runtime/outputs/**`、`runtime/secrets/**`、`runtime/backups/**`、`runtime/logs/**`。

**Interfaces:**
- Produces: 测试、构建、脱敏离线回放和本地运行副本验收证据；不启动真实游戏采集，不推 GitHub，不部署生产。

- [ ] **Step 1: 运行 TypeScript/React focused tests**

  ```powershell
  npx vitest run server/manualRatingBackfill.test.ts server/manualRatingScope.test.ts server/manualRatingBackfillRoutes.test.ts server/ratingAccountPool.test.ts server/productionRuntime.test.ts src/localData/client.test.ts src/components/MountainRangeFilter.test.tsx src/components/AdminGuildAccountPanel.test.ts src/components/AdminCrossAccountPanel.test.ts src/components/AdminManualRatingBackfillPanel.test.tsx src/pages/AdminPage.test.ts
  ```
  Expected: exit 0，0 failed。

- [ ] **Step 2: 运行 Python focused tests 与语法检查**

  ```powershell
  Set-Location runtime/scripts
  python -m unittest test_collect_manual_rating_backfill test_history_db test_direct_cross_top_unions_ws test_daily_update_cross_regions test_collect_cross_region
  python -m py_compile collect_manual_rating_backfill.py direct_cross_top_unions_ws.py daily_update_cross_regions.py collect_cross_region.py history_db.py
  ```
  Expected: exit 0，0 failures。

- [ ] **Step 3: 运行完整前端/服务端验证**

  ```powershell
  Set-Location D:\桌面\xddqchaxun
  npm test -- --run
  npm run lint
  npm run build
  git diff --check
  ```
  Expected: 四条命令均 exit 0；若仓库已有与本功能无关的基线问题，记录精确命令与错误并先区分归因。

- [ ] **Step 4: 运行无网络、临时目录端到端回放**

  使用测试夹具生成两个重叠账号、三个目标山头、一个无目标山头；fake WSS 返回一成功一失败和一全部失败；临时 SQLite 已有成员行。验证目标数不因重叠增加、成功写入评级、失败不清空旧值、完全缺失只含全部失败山头、产物不含敏感键，且长期状态只在完成终态生成。

- [ ] **Step 5: 同步本地运行副本**

  ```powershell
  Set-Location D:\桌面\xddqchaxun
  npm run sync:local -- --dry-run --source 'D:\桌面\xddqchaxun' --target 'D:\桌面\问鼎台5199'
  npm run sync:local -- --source 'D:\桌面\xddqchaxun' --target 'D:\桌面\问鼎台5199'
  ```
  Expected: 仅受管源码被复制；运行数据目录均未覆盖。

- [ ] **Step 6: 启动并验收 5199**

  先核对端口 5199 监听进程命令行和 cwd；若不是 `D:\桌面\问鼎台5199` 则停止错误实例，再运行：
  ```powershell
  Set-Location D:\桌面\问鼎台5199
  npm run dev -- --host 127.0.0.1 --port 5199 --strictPort
  ```
  验收 `/healthz` 为 200；管理员账号页可筛选山头、保存/清除范围；采集任务页旧评级按钮仍存在且新面板独立；不点击真实“开始补采”。

- [ ] **Step 7: 最终安全审计与提交**

  ```powershell
  git status --short
  git diff --check
  git grep -n -I -E '(password|token|cookie|authorization|loginMaterialPath)' -- ':!runtime' ':!docs'
  ```
  人工确认 diff 不含运行数据、凭据和临时产物，再提交任何集成修复：
  ```powershell
  git add <仅本功能源码与测试文件>
  git commit -m "test: verify manual rating backfill workflow"
  ```

---

## Final Acceptance Checklist

- [ ] 旧评级采集、旧自动任务、旧任务 JSON 和旧按钮行为未改变。
- [ ] 每个账号的责任山头范围保存于运行账号 JSON，允许重叠且可清除。
- [ ] 账号所在山头由服务端按完整六位/七位服号唯一解析，未知时不猜测。
- [ ] 手动任务只使用完整有效登录 JSON，只请求冻结目标的 `201604/1604`。
- [ ] 多账号重叠只增加尝试数，任一合法且成功落库的结果使目标成功。
- [ ] SQLite 仅更新评级，失败不覆盖成功，其他成员字段完全保留。
- [ ] 页面和任务只显示完全缺失；无目标山头不算缺失。
- [ ] 任务产物、API 和 UI 均不泄露凭据或登录材料路径。
- [ ] focused tests、完整测试、lint、build、`git diff --check` 与 5199 浏览器验收均有新鲜证据。
