# 小世界与神脊等级 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让每日成员采集、SQLite、服务端、网站和小程序完整支持小世界等级与神脊阶数，并在成员属性榜中提供各自前 100 名排行。

**Architecture:** 继续复用 `20109` 成员详情请求，在 protobuf 解码层提取可选等级，并用版本化 `DivineInsightDB` 映射识别神脊。三个可空字段贯穿 JSON 快照和三张成员历史表；服务端对成对百分比属性与标量等级采用明确分支，双前端共享相同模式 key 与缺失语义。

**Tech Stack:** Python 3、protobuf wire decoder、SQLite、Node 22 `node:sqlite`、TypeScript、React/Vite/Vitest、微信小程序 JavaScript/WXML/WXSS。

**Spec:** `docs/superpowers/specs/2026-09-18-world-spine-levels-design.md`

## Global Constraints

- 权威代码源是 `D:\桌面\xddqchaxun`；`D:\桌面\xddq妖盟网页` 只提供协议证据；`D:\桌面\问鼎台5199` 只作为运行副本。
- `attrs_ok` 仍只表示原有六项属性完整，不能因三个新字段缺失而失败。
- 缺失值存 `NULL`，明确的整数 `0` 必须保留；旧快照不能覆盖已有有效等级。
- 神脊必须由版本化 `DivineInsightDB[buildId].type == 2` 映射识别，不按列表下标猜测。
- `universe_puzzle_level` 只落库，不展示、不参与排名。
- `universe` 与 `spinal` 只用于 `leader_bonus`，最多 100 人，等级降序、同级战力降序、`player_id` 升序。
- 不读取、提交或输出 `runtime/secrets`、登录 JSON、Token、Cookie 或生产数据库内容。

---

### Task 1: 协议映射与成员详情解码

**Files:**
- Create: `runtime/scripts/data/divine_insight_build_types.v3.9.00.json`
- Create: `runtime/scripts/test_direct_member_attrs_ws.py`
- Modify: `runtime/scripts/direct_member_attrs_ws.py`

- [ ] 写失败测试，构造 field 20、field 29 和多个 field 24，验证只有映射中 `type=2` 的建筑输出 `divine_spinal_level`。
- [ ] 运行测试确认因字段未实现而失败。
- [ ] 提交当前客户端完整 `buildId -> type` 映射、客户端版本和源 SHA-256，并实现一次性缓存加载。
- [ ] 解码 `DivineBuildMsg.field 1/2`，保留零值、未知建筑和缺失值语义；输出 snake_case 三字段。
- [ ] 运行协议测试并确认通过。

### Task 2: 采集快照与 SQLite 持久化

**Files:**
- Modify: `runtime/scripts/collect_full_member_pool.py`
- Modify: `runtime/scripts/history_db.py`
- Modify: `runtime/scripts/test_collect_full_member_pool_rating.py`
- Modify: `runtime/scripts/test_history_db.py`

- [ ] 写失败测试，验证采集响应把三个字段放入成员对象但不改变六项 `attrs_ok`。
- [ ] 写失败测试，验证三张旧表幂等增加可空列、导入保留零、旧快照不覆盖已有等级。
- [ ] 运行 focused Python tests 确认预期失败。
- [ ] 在采集响应、full-member 导入、legacy snapshot 导入、latest/daily/history upsert 和成员查询中透传三个字段。
- [ ] 将迁移抽成通用幂等列补齐，不依赖新建库。
- [ ] 运行全部相关 Python tests 并确认通过。

### Task 3: 服务端成员模型与标量排行榜

**Files:**
- Modify: `server/localRankings.ts`
- Modify: `server/localRankings.test.ts`
- Modify: `src/localData/rankingAttributes.ts`
- Modify: `src/localData/types.ts`
- Modify: `src/localData/normalizers.ts`
- Modify: `src/localData/exportManifest.ts`
- Modify: `src/localData/exportManifest.test.ts`
- Modify: `src/api/types.ts`

- [ ] 写失败测试，验证 `universe`/`spinal` 排除 NULL、保留 0、同级按大整数战力降序、稳定 ID、limit 100，且平均妖盟榜回退 `damage`。
- [ ] 写失败测试，验证历史成员 bundle 和规范化器把三个可空字段送入个人详情模型。
- [ ] 运行 focused Vitest 确认预期失败。
- [ ] 扩展模式元数据以区分 paired/scalar 和单位；新增 `attributeValue`，标量 SQL 使用 `valid_attribute` 且按等级/战力/ID 排序。
- [ ] 更新跨服历史 bundle 与 API 类型，缺失保持 `null`。
- [ ] 运行 focused Vitest 并确认通过。

### Task 4: 网站个人详情与成员属性榜

**Files:**
- Modify: `src/components/MemberDetailDrawer.tsx`
- Modify: `src/components/MemberDetailDrawer.test.tsx`
- Modify: `src/pages/RankingsPage.tsx`
- Modify: relevant existing stylesheet under `src/`
- Modify/Create: focused ranking UI test if an existing test surface is available

- [ ] 写失败测试，验证个人详情只在值非 NULL 时显示 `小世界：N级`、`神脊：N阶`，且显示零值。
- [ ] 写失败测试，验证成员属性榜出现两个标量模式并使用级/阶而不是百分比，妖盟平均榜不出现它们。
- [ ] 运行 focused Vitest 确认预期失败。
- [ ] 在当前战力区加入紧凑等级行；标量模式隐藏成对排序控件并显示单一排行值。
- [ ] 运行 focused Vitest 与类型检查确认通过。

### Task 5: 小程序个人详情与成员属性榜

**Files:**
- Modify: `miniapp/pages/member-detail/index.js`
- Modify: `miniapp/pages/member-detail/index.wxml`
- Modify: `miniapp/pages/member-detail/index.wxss`
- Modify: `miniapp/pages/member-detail/index.test.ts`
- Modify: `miniapp/pages/rankings/rankings.js`
- Modify: `miniapp/pages/rankings/rankings.wxml`
- Modify: `miniapp/pages/rankings/rankings.wxss`
- Modify: `miniapp/rankingAttributes.test.ts`
- Modify: `miniapp/miniapp.test.ts`

- [ ] 写失败测试，验证个人详情的可选级/阶文案和零值。
- [ ] 写失败测试，验证 `universe`/`spinal` 请求参数、单值格式、成员榜限定，以及神尊/半神筛选状态不回退。
- [ ] 运行 focused Vitest 确认预期失败。
- [ ] 更新小程序模式元数据、数据规范化、WXML 条件和紧凑样式。
- [ ] 运行小程序 focused tests 并确认通过。

### Task 6: 集成、运行副本与发布验收

**Files:**
- Modify only if verification exposes a defect.
- Sync source files to: `D:\桌面\问鼎台5199` via the repository's safe sync command.

- [ ] 用脱敏 fixture 回放“解码 -> 成员快照 -> SQLite -> 排行榜/成员详情”并核对缺失、零值和旧快照保留语义。
- [ ] 运行全部 Python tests、focused Vitest、全量 Vitest、`npm run lint`、`npm run build`、`git diff --check`。
- [ ] 检查工作树，只暂存源码、测试、设计和计划，排除 runtime 数据、输出和凭据。
- [ ] 提交功能分支，将提交快进合并到 `main` 并推送 GitHub。
- [ ] 使用 `npm run sync:local` 同步 5199，确认监听进程 cwd 后启动/重启 `127.0.0.1:5199`，浏览器验收网站。
- [ ] 按既有原子发布链路部署生产，验证服务器 commit、`wendingtai.service`、每日采集 timer、公共 `/healthz` 和新榜单接口字段；小程序源码提交但不代用户上传微信后台。
