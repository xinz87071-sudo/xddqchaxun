# 搜索超时修复与渐进返回

## 范围与当前状态

以下为 2026-10-02 提交前的修复验收快照；生产发布及验收结果另存于本地证据目录。

- 修复基线：`59728cadba3d064cceb17bf522c180c55fa155c7`。
- 本轮只修改搜索热点和搜索响应，不修改跨服划分、滚服推断、合区大小、山头排序或历史数据。
- 本地运行副本 `D:\桌面\问鼎台5199` 已同步，并使用既有登录状态验收。
- 生产数据上的候选重放仅使用未激活的临时脚本和只读历史库。它不是生产登录 HTTP 验收；本轮修复尚未部署生产。

## 已确认的问题

1. 生产 Nginx 日志中，`q=蓬莱山&scope=all` 在 2026-10-02 14:14:55、14:17:13、14:17:38 均发生 upstream timeout。当前代理读超时为 30 秒。
2. 搜索没有复用已编译的当前跨服归属索引，逐条成员证据执行旧的动态归属解析；生产样本有 130455 条成员证据、840 个当前区域定义。
3. 原成员分页和总数查询分别执行相同的最新身份及筛选 CTE，历史库被重复扫描。
4. 原网页等待完整 JSON，并在 loading 结束后才展示已有结果；新搜索也没有终止后端旧查询。

## 实现约束

### 跨服归属

- 搜索使用现有 `createCurrentRegionGuildResolver()`，不另写推断规则。
- 同一 immutable projection generation 的区域时间证据使用 WeakMap 复用。
- 妖盟排除清单仍在每次请求应用，不能因缓存而冻结权限变化。
- 搜索成员公共 ID 仍绑定原始数据来源的 region/union/player identity，避免链接与鉴权不一致。

### 流式接口

- 原 `/local-data/search` 默认 JSON 接口保留。
- 网页请求 `stream=1`，接收 `application/x-ndjson`。
- 登录、会员权限和筛选校验在开启流之前执行；未授权或无效筛选仍返回原来的 JSON 错误状态。
- 事件顺序：`meta` → `regions` → `alliances` → 零个或多个 `members` → `member-total` → `done`。
- 成员每页最多 50 条，批次为最多 20 条，常见一页为 20/20/10；不是自动下载全部历史记录。
- 先收到的结果立即追加显示；总数未知时显示“已获取 N 条，总数统计中”，不能提前显示“未找到”。
- 搜索页面只展示妖盟和成员，不展示独立“跨服”结果栏；后端区域数据及成员、妖盟归属解析保留兼容。
- `X-Accel-Buffering: no`、`Cache-Control: no-store` 和空白 heartbeat 避免代理积攒响应。
- 后续出错保留已到达的结果并提示重试；不得用部分结果冒充完整查询。

### SQLite 与取消

- 使用 `mode=ro` 的历史库连接，查询不执行建表或迁移。
- 一个连接内的只读事务固定查询快照；最新身份选择先于筛选，避免旧区服/旧妖盟误命中。
- 最新身份和条件筛选只执行一次，写入连接专属 UUID 命名的 TEMP table；分页和总数从该临时结果读取。
- 保留原先的精确 Decimal 比较、全局排序、稳定 player_id 次序及 offset 分页语义。
- TEMP table 在正常完成、错误或 generator.close 时清理；先关闭内层迭代器，再关闭数据库连接。
- 修改搜索或离开页面时 AbortController 取消旧请求；服务端连接断开会终止 Python 子进程。
- 进程超时 20 秒；stdout 大小有限；stderr 和内部 SQL 错误不返回浏览器。

## 验证记录

### 自动测试

- 当前代码目录 Vitest：214 个测试文件、1264 项通过。
- Python：407 项通过。
- lint、完整前后端 build、`git diff --check` 通过；lint 无新增错误。
- Vitest 显式排除旧 `.worktrees`，避免将其他分支的历史测试算入当前代码验收。

### 本地真实页面

关键词 `蓬莱山`，范围“全部”：

- 后端仍能解析当前跨服归属；按用户要求，搜索页面不展示独立跨服结果栏。
- 成员总数 148；第二页 50 条、分页 2/3；没有 HTTP 504 或查询超时。
- 同输入只读 Python 第二页重放：修复前约 24.097 秒；修复后约 12.291 秒。
- 最新筛选物化约 11.976 秒；分页约 1.028 毫秒；总数约 0.017 毫秒。剩余本地耗时主要是一次历史最新身份扫描，而非流传输或总数查询。

### 生产数据未激活候选重放

该测试恢复当前持久化 projection，再运行候选搜索链路，不读取登录材料、不激活候选服务、不写原始历史库。

- 冷恢复 projection：约 0.688 秒。
- 恢复后跨服元数据批次：约 0.418 秒。
- 恢复后首批成员：约 2.213 秒。
- 恢复后全部 50 条与总数完成：约 2.222 秒；含冷恢复约 2.91 秒。
- 先前重复扫描候选链路约 4.001 秒，最新版本不再重复扫描。
- 50 条成员全部解析到当前归属，总数仍为 148。
- 成员结果 hash 与重复扫描候选一致；当前跨服 display rows hash 与修复前一致。

这些是固定输入的内部重放，不是“所有查询均低于 1 秒”或生产浏览器端到端延迟保证。

## 回放命令与证据

```powershell
# 权威代码目录 D:\桌面\xddqchaxun
npm.cmd test -- --run --exclude '**/.worktrees/**' --pool=threads --maxWorkers=4 --testTimeout=30000
$env:PYTHONPATH='D:\桌面\xddqchaxun\runtime'
python -m unittest discover -s runtime/scripts -p 'test_*.py'
npm.cmd run lint
npm.cmd run build
git diff --check
```

本地证据目录：`D:\桌面\问鼎台5199\docs\search-progressive-20261002`。

- `exact-search-errors.json`：脱敏生产 timeout 证据。
- `production-readonly-candidate-final.json`：未激活候选耗时、数量及一致性校验。
- `audit-local-search-final.py` / `local-page2-stages-final.jsonl`：本地第二页只读重放。
- `tests-final.log` / `python-tests-final.log` / `build-status-final.json`：最终检查记录。
- `local-search-page2-final.jpg`：真实登录页面查询结果。

生产部署后仍需要使用既有登录状态验收搜索第一页及后续分页；匿名 401 或 healthz 200 不能代替该验收。
