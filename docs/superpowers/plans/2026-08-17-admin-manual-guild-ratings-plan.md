# 妖盟成员人工评级与批量配置 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让管理员在跨服妖盟成员页单个或批量维护无上限的人工评级，并在游戏评级成功时自动保留游戏评级优先级。

**Architecture:** 在 `site_auth.sqlite3` 新建独立的人工成员评级表，使用区域、妖盟和原始成员 ID 做稳定键。服务端把人工映射投影到已有 `LocalGuildData`；只有有效游戏评级存在时才保留游戏 `rate`。管理员前端通过受保护成员 ID 调用一个批量写接口，普通用户永远看不到编辑状态。

**Tech Stack:** React 19、TypeScript、Node 内置 SQLite、独立 Node HTTP、Vitest、Vite。

---

### Task 1: 人工评级领域模型与投影

**Files:**
- Create: `server/guildManualRatings.ts`
- Create: `server/guildManualRatings.test.ts`
- Modify: `src/localData/types.ts`
- Modify: `src/localData/normalizers.ts`
- Modify: `src/localData/normalizers.test.ts`

- [ ] 写入 `projectGuildRatings()` 的失败测试：无有效游戏评级时，人工 `3` 被投影为巅峰；有效游戏评级 `2` 存在时，人工 `4` 不覆盖游戏精锐。
- [ ] 运行 `npm exec vitest run server/guildManualRatings.test.ts`，确认因模块尚不存在而失败。
- [ ] 定义 `ManualGuildRating = 0 | 1 | 2 | 3 | 4`、评级值规范化、无上限的 `S/A/B/C` 人数统计和游戏优先投影。
- [ ] 给 normalizer 增加可选投影入参，使人工模式覆盖返回成员 `rate` 和 `grades`，并返回内部 `ratingHasQuota=false`；原有游戏数据调用保持 `ratingHasQuota=true` 和原有行为。
- [ ] 运行 `npm exec vitest run server/guildManualRatings.test.ts src/localData/normalizers.test.ts`，确认通过。
- [ ] 提交：`git commit -m "feat: project manual guild ratings"`。

### Task 2: 站点管理库存储

**Files:**
- Modify: `server/siteAuth.ts`
- Modify: `server/siteAuth.test.ts`

- [ ] 写入失败测试：管理员能将两个成员同时设为至尊，没有上限校验；非管理员和评级 `5` 均抛出 `SiteAuthError`。
- [ ] 运行 `npm exec vitest run server/siteAuth.test.ts`，确认 `setGuildManualRatings` 尚不存在而失败。
- [ ] 在 `initSchema()` 增加表：

```sql
create table if not exists site_guild_manual_member_ratings (
  region_id integer not null,
  union_id text not null,
  player_id text not null,
  rating integer not null check (rating between 0 and 4),
  updated_at text not null,
  updated_by integer references site_users(id),
  primary key (region_id, union_id, player_id)
);
```

- [ ] 实现 `guildManualRatingMap(regionId, unionId)` 与 `setGuildManualRatings(admin, regionId, unionId, assignments)`；去重输入，并在 `begin immediate` 事务中 upsert 全部项目，返回 `matched`、`changed`、`unchanged` 和映射。
- [ ] 再次运行 `npm exec vitest run server/siteAuth.test.ts`，确认通过。
- [ ] 提交：`git commit -m "feat: store manual guild ratings"`。

### Task 3: 妖盟详情投影与管理员 API

**Files:**
- Modify: `server/application.ts`
- Create: `server/guildManualRatingsApi.test.ts`
- Modify: `src/localData/types.ts`
- Modify: `src/localData/client.ts`

- [ ] 写入 HTTP 失败测试：管理员向 `POST /local-data/cross/:region/union/:union/manual-ratings/batch` 传入一个当前成员公开 ID 与 `rating: 3` 得到 `200`；会员得到 `403`；未知公开 ID 得到 `404`。
- [ ] 运行 `npm exec vitest run server/guildManualRatingsApi.test.ts`，确认路由尚不存在而失败。
- [ ] 在 `loadOwnedCrossGuild()` 读取人工映射并投影数据。`gameRatingAvailable` 必须同时满足评级账号可用与当前成员存在有效游戏 `rate`，不能只凭账号配置接管。
- [ ] 在管理员的妖盟详情响应加入 `manualRatingManagement`，键为当前成员受保护公开 ID，值为人工评级；普通用户响应不包含该字段。
- [ ] 实现批量路由：只允许 `admin`，最多 100 个唯一当前成员公开 ID，评级限定 `0..4`，将公开 ID 映射回当前原始成员 ID 后调用站点管理库方法；写审计仅记录区域、妖盟、目标评级和变更数量。
- [ ] 添加 `setCrossGuildManualRatings(regionId, unionId, { memberIds, rating })` 客户端函数，并运行 `npm exec vitest run server/guildManualRatingsApi.test.ts`。
- [ ] 提交：`git commit -m "feat: add manual guild rating api"`。

### Task 4: 成员页单个与批量人工设置

**Files:**
- Create: `src/components/AdminGuildManualRatingControls.tsx`
- Create: `src/components/AdminGuildManualRatingControls.test.tsx`
- Create: `src/components/adminGuildManualRatingSelection.ts`
- Create: `src/components/adminGuildManualRatingSelection.test.ts`
- Modify: `src/components/MemberTable.tsx`
- Modify: `src/components/MemberTable.test.tsx`
- Modify: `src/pages/GuildPage.tsx`
- Modify: `src/index.css`

- [ ] 写入两个失败测试：纯选择状态机在筛选后全选 `member-a/member-b` 并生成 `{ memberIds: ['member-a', 'member-b'], rating: 3 }`；静态渲染的控制组件含有“全选当前筛选结果”“批量人工评级”和“批量设置”，且不含“上限”“超额”或“当前使用”。
- [ ] 运行 `npm exec vitest run src/components/adminGuildManualRatingSelection.test.ts src/components/AdminGuildManualRatingControls.test.tsx`，确认因模块尚不存在而失败。项目没有浏览器交互测试库，因此选择状态机必须作为独立纯函数测试。
- [ ] 实现带复选框、当前筛选结果全选、取消选择、原生评级下拉框和批量设置按钮的控制组件。保存时设置 `aria-busy` 并锁定筛选、选择和提交控件。
- [ ] 扩展成员表：管理员有单行人工评级下拉框，复选框点击不触发行点击详情；非管理员没有任何人工编辑控件。
- [ ] 在 `GuildPage` 接口成功后更新人工映射并清空选择；游戏评级生效时保留游戏评级列和“当前/名额”，人工模式仅显示各档当前人数；两种模式均不显示来源提示。
- [ ] 在 `760px` 以下让工具栏、下拉框和按钮单列排版，成员表维持可横向滚动。
- [ ] 运行 `npm exec vitest run src/components/adminGuildManualRatingSelection.test.ts src/components/AdminGuildManualRatingControls.test.tsx src/components/MemberTable.test.tsx`，确认通过。
- [ ] 提交：`git commit -m "feat: add guild rating batch controls"`。

### Task 5: `0.0.3` 记录、同步和验收

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `src/releaseNotes.ts`
- Modify: `src/releaseNotes.test.ts`
- Modify: `docs/MAINTENANCE_HANDOFF.md`

- [ ] 写入失败测试，断言 `CURRENT_APP_VERSION === '0.0.3'` 且更新日志前两项为 `['0.0.3', '0.0.2']`。
- [ ] 运行 `npm exec vitest run src/releaseNotes.test.ts`，确认当前 `0.0.2` 令测试失败。
- [ ] 将 package、lockfile、版本常量和更新日志升级至 `0.0.3`；交接文档说明人工评级在站点管理库中，游戏评级优先。
- [ ] 运行 `npm test -- --run`、`npm run lint`、`npm run build`、`git diff --check`。
- [ ] 运行 `npm run sync:local`，随后在 `D:\桌面\问鼎台5199` 执行 `npm run build`，并确认 `http://127.0.0.1:5199/healthz` 返回 HTTP `200`。
- [ ] 在管理员跨服妖盟成员页检查单个设置、筛选后全选、批量设置、云游清除、游戏评级优先、非管理员隐藏编辑器和 `390x844` 无控件溢出。
- [ ] 提交并推送：`git commit -m "chore: release manual guild ratings 0.0.3"`、`git push origin main`。不得自动部署公网服务器。
