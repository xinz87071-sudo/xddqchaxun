# 九幽 MuMu、对阵表导出与更新日志实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在管理员九幽工作台接入本机 MuMu 当前登录态采集、整战区/指定半区 XLSX 对阵表导出、`0.0.2` 更新日志和安全本地副本同步。

**Architecture:** 保留现有 `collect_jiuyou_admin_groups.py` 与 `direct_holyland_union_list_ws.py` 的 WSS 采集链路，通过受控 `--login-json` 让 MuMu 捕获材料成为第二种登录源。导表使用服务端已保存的最小化 capture 数据调用独立 `openpyxl` 构建器；更新日志由版本化前端模块渲染，所有敏感路径留在服务端。本地副本同步使用显式排除和变更备份的 Node 脚本。

**Tech Stack:** React 19、TypeScript、独立 Node HTTP、Python 3、openpyxl、Vitest、Vite。

---

### Task 1: 版本与公开发布记录

**Files:**
- Modify: `package.json`, `package-lock.json`
- Create: `src/releaseNotes.ts`, `src/releaseNotes.test.ts`
- Create: `src/components/AdminReleaseNotesPanel.tsx`, `src/components/AdminReleaseNotesPanel.test.tsx`
- Modify: `src/pages/AdminPage.tsx`, `src/components/AdminSidebar.tsx`, `src/components/AdminSidebar.test.tsx`

- [ ] 将 package 版本统一设为 `0.0.2`，保留 `0.0.1` 基线。
- [ ] 先写测试，断言当前版本、版本顺序、两条日志和管理员栏目文案。
- [ ] 实现只读更新日志组件，显示版本、日期和变更项，不依赖运行数据。
- [ ] 运行 `npm exec vitest run src/releaseNotes.test.ts src/components/AdminReleaseNotesPanel.test.tsx src/components/AdminSidebar.test.tsx`。

### Task 2: MuMu 登录源与任务链路

**Files:**
- Modify: `runtime/scripts/collect_jiuyou_admin_groups.py`
- Create/modify: `runtime/scripts/test_collect_jiuyou_admin_groups.py`
- Modify: `server/application.ts`, `src/localData/client.ts`, `src/localData/types.ts`
- Modify: `src/components/AdminJiuyouPanel.tsx`, `src/components/AdminJiuyouPanel.test.ts`

- [ ] 先增加失败测试：`--account-id` 与 `--login-json` 必须二选一；MuMu 启动路由拒绝非本机请求；任务摘要不含登录路径。
- [ ] 将 collector 参数改为共享登录源，MuMu 任务先调用 `capture_mumu_login_material.py`，再调用 collector 的 `--login-json`。
- [ ] 继续使用现有 job 文件和轮询机制，只保存安全的阶段、进度、数量和错误分类。
- [ ] 在本机模式的账号来源中加入“当前 MuMu 登录态”，公网管理页不渲染该选项。
- [ ] 运行 Python 单测、`npm exec vitest run src/components/AdminJiuyouPanel.test.ts` 和相关 TypeScript 测试。

### Task 3: 对阵表构建与管理员下载

**Files:**
- Create: `runtime/scripts/export_jiuyou_match_table.py`
- Create: `runtime/scripts/test_export_jiuyou_match_table.py`
- Modify: `server/application.ts`, `src/localData/client.ts`, `src/localData/types.ts`
- Modify: `src/components/AdminJiuyouPanel.tsx`, `src/components/AdminJiuyouPanel.test.ts`
- Modify: `src/index.css`

- [ ] 先写失败测试：单半区生成展示表；整战区缺半区拒绝；跨月份/周次/战区拒绝；缺失妖力或积分拒绝；输出不含技术字段。
- [ ] 用最小 JSON 负载调用 openpyxl 构建单 sheet XLSX，组标题和三列格式复用现有 Excel 规则。
- [ ] 添加管理员 POST/GET 下载接口，服务端从 capture store 校验范围并传递最小负载；响应使用 `sendXlsx` 和 `no-store`。
- [ ] 在管理页增加范围选择和下载按钮，显示可用半区状态；按钮只对管理员有效。
- [ ] 运行 Python 导表测试、后端测试、前端测试和一个本地 HTTP 端到端 smoke test。

### Task 4: 本地运行副本同步

**Files:**
- Create: `deploy/scripts/syncLocalReplica.mjs`
- Create: `deploy/scripts/syncLocalReplica.test.ts`
- Modify: `package.json`, `docs/MAINTENANCE_HANDOFF.md`

- [ ] 先写失败测试，锁定路径排除：`runtime/data|outputs|secrets|backups|logs`、环境文件、`node_modules`、`dist`、`dist-server`。
- [ ] 实现 `--dry-run` 和实际复制；对即将替换文件先写入 `.local-code-backups/<timestamp>`，不删除目标文件。
- [ ] 明确复制 `server`、`src`、`public`、`deploy`、`runtime/scripts` 和公开配置，输出复制/跳过数量。
- [ ] 使用该脚本把本次代码同步到 `D:\桌面\问鼎台5199`，保留运行副本 runtime。

### Task 5: 集成验收与提交

**Files:**
- Modify only files proven necessary by Tasks 1-4.

- [ ] 运行全量 `npm test -- --run`、`npm run lint`、`npm run build`、`git diff --check`。
- [ ] 运行全部新增 Python 测试和 `--help` smoke tests，不使用真实登录材料。
- [ ] 启动本地服务，验证管理员/非管理员、本机/非本机 MuMu 路由、单半区/整战区导出和更新日志。
- [ ] 以 `1440x1100` 与 `390x844` 浏览器视口检查管理页无溢出，记录截图路径。
- [ ] 检查代码源和运行副本状态，提交 `0.0.2` 变更；未经新的用户确认不部署公网服务器。
