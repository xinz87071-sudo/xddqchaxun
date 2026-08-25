# 游戏成员评级显示实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标：**普通全成员采集保留游戏返回的成员 `rate`，妖盟成员页只显示实际返回的评级，缺失值留空。

**架构：**Python 采集器在成员标准化阶段校验并保留 `0-4` 的游戏评级；沿用现有 SQLite `rate` 列和空值不覆盖保护；TypeScript 投影只采用游戏 `rate`，不以评级账号或人工评级开启/补全显示；React 表格和详情抽屉对空评级不渲染徽章。

**技术栈：**Python unittest、SQLite、TypeScript、React、Vitest、Vite/esbuild。

---

## Task 1: 采集保留游戏评级

**文件：**`runtime/scripts/collect_full_member_pool.py`、`runtime/scripts/test_collect_full_member_pool_rating.py`

- [ ] **Step 1：先改测试，验证当前行为失败。**
  - 将原有“丢弃评级”的测试改成：原始 `rate=4` 时断言 `normalize_member(...)["rate"] == 4`。
  - 增加 `rate=None` 和 `rate=5` 时断言结果为 `None`。
- [ ] **Step 2：运行失败测试。**
  - 命令：`python runtime/scripts/test_collect_full_member_pool_rating.py`
  - 预期：合法 `rate=4` 的断言失败，因为当前代码固定写入 `None`。
- [ ] **Step 3：实现最小校验。**
  - 在 `normalize_member` 前增加 `valid_game_rate(value) -> int | None`，只接受整数 `0..4`。
  - 将固定的 `"rate": None` 改为 `"rate": valid_game_rate(raw.get("rate"))`。
  - 不修改 WSS 请求、账号选择、属性采集或数据库结构。
- [ ] **Step 4：运行测试通过。**
  - 命令：`python runtime/scripts/test_collect_full_member_pool_rating.py`
- [ ] **Step 5：提交。**
  - `git add runtime/scripts/collect_full_member_pool.py runtime/scripts/test_collect_full_member_pool_rating.py`
  - `git commit -m "feat: retain game member ratings in full collection"`

## Task 2: 投影只采用游戏返回评级

**文件：**`server/guildManualRatings.ts`、`server/guildManualRatings.test.ts`、`server/application.ts`、`src/localData/normalizers.ts`、`src/localData/normalizers.test.ts`

- [ ] **Step 1：先加失败测试。**
  - 游戏成员 `rate=4` 与 `rate=null`、同时存在人工评级时，断言结果为 `4/null`，不使用人工评级。
  - 部分成员有评级时，断言成员率为 `[4, null]`、`has_rating=true`、只统计至尊人数。
  - 全部成员缺失评级时，断言 `has_rating=false`。
- [ ] **Step 2：运行失败测试。**
  - 命令：`npm test -- --run server/guildManualRatings.test.ts src/localData/normalizers.test.ts`
  - 预期：当前实现会把缺失值变成 `0` 或人工评级，断言失败。
- [ ] **Step 3：实现最小投影修改。**
  - `projectGuildRatings` 在游戏评级分支直接返回 `normalizeManualGuildRating(gameRate)`，结果类型允许 `null`；不读取人工评级。
  - `buildLocalCrossGuildData` 保留 `null`，并用“是否存在合法 `0..4`”计算 `has_rating`；评级计数仍只统计 `1..4`。
  - `server/application.ts` 的 `gameRatingAvailable` 不再依赖 `ratingAccountReady`，只看当前成员是否存在合法 `rate`；保留旧 meta 字段兼容。
  - 不改变 `gradeList` 名额来源。
- [ ] **Step 4：运行测试通过。**
  - 命令：`npm test -- --run server/guildManualRatings.test.ts src/localData/normalizers.test.ts`
- [ ] **Step 5：提交。**
  - `git add server/guildManualRatings.ts server/guildManualRatings.test.ts server/application.ts src/localData/normalizers.ts src/localData/normalizers.test.ts`
  - `git commit -m "feat: show only collected game member ratings"`

## Task 3: 空评级不渲染

**文件：**`src/components/MemberTable.tsx`、`src/components/MemberTable.test.tsx`、`src/components/MemberDetailDrawer.tsx`、`src/components/MemberDetailDrawer.test.tsx`

- [ ] **Step 1：先加失败组件测试。**
  - 成员表同时渲染 `rate=4` 和 `rate=null`，断言有“至尊”但空成员没有“云游”徽章。
  - 详情抽屉 `rate=null` 时断言没有 `member-detail-rating`。
- [ ] **Step 2：运行失败测试。**
  - 命令：`npm test -- --run src/components/MemberTable.test.tsx src/components/MemberDetailDrawer.test.tsx`
- [ ] **Step 3：实现空值渲染。**
  - `RateBadge` 在 `rate == null || rate === ''` 时返回 `null`。
  - `MemberDetailDrawer` 只有 `showRating` 且 `rate` 非空时渲染评级徽章。
  - 保留 `rate=0` 显示“云游”。
- [ ] **Step 4：运行组件测试通过。**
  - 命令：`npm test -- --run src/components/MemberTable.test.tsx src/components/MemberDetailDrawer.test.tsx`
- [ ] **Step 5：提交。**
  - `git add src/components/MemberTable.tsx src/components/MemberTable.test.tsx src/components/MemberDetailDrawer.tsx src/components/MemberDetailDrawer.test.tsx`
  - `git commit -m "fix: leave missing game ratings blank"`

## Task 4: 回归、构建和更新说明

**文件：**`src/releaseNotes.ts`，以及上述测试文件。

- [ ] **Step 1：增加更新说明。**
  - 按现有版本约定增加“成员评级直接显示游戏采集结果；游戏未返回评级的成员不显示评级”，不声称实时或全服覆盖。
- [ ] **Step 2：运行专项回归。**
  - `python runtime/scripts/test_collect_full_member_pool_rating.py`
  - `npm test -- --run server/guildManualRatings.test.ts src/localData/normalizers.test.ts src/components/MemberTable.test.tsx src/components/MemberDetailDrawer.test.tsx`
- [ ] **Step 3：运行质量检查。**
  - `npm run lint`
  - `npm run build`
  - `git diff --check`
- [ ] **Step 4：检查状态并提交更新说明。**
  - `git status --short`
  - `git diff --stat`
  - `git add src/releaseNotes.ts && git commit -m "docs: note game member rating display"`

## 自审

- 采集、数据库、服务端投影、前端空值和验证均有对应任务。
- 未新增跨服评级账号池，未删除旧管理入口，避免影响历史 TopN 评级能力。
- `rate=0` 与缺失值严格区分；`gradeList` 名额不由成员数推导。
