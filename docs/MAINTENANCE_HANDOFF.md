# 问鼎台维护与发布交接手册

最后更新：2026-09-12
适用代码源：`D:\桌面\xddqchaxun`
线上域名：`https://xddqhub.xyz`
GitHub：`https://github.com/xinz87071-sudo/xddqchaxun`

本文是后续接手、日常维护和发布时的优先入口。它描述当前实际系统，不保存账号密码、Cookie、Token、`app_pst`、登录 JSON、私密工作簿、服务器凭据或生产数据内容。

## 最新状态

- 当前应用版本：`0.0.8`（以 `package.json` 为准）。
- 已部署提交：发布后通过 `/srv/wendingtai/current/.release-commit` 实时核对，不在本文写死。
- 发布候选：发布后通过 `readlink -f /srv/wendingtai/current` 实时核对，不在本文写死。
- 公网健康检查：`https://xddqhub.xyz/healthz` 返回 HTTP 200 且 `ok=true`。
- `wendingtai.service` 与 `wendingtai-daily-collection.timer` 均为 `active/enabled`。
- `0.0.8` 延续账号库九幽采集和本机 MuMu 两条独立链路；具体提交以 Git 和线上 `.release-commit` 为准。

## 1. 接手顺序

每次接手任务按以下顺序阅读：

1. 本文：维护、发布、恢复和排查。
2. `docs/PROJECT_HANDOFF.md`：业务功能、权限和数据规则。
3. `SYSTEM_ARCHITECTURE.md`：运行拓扑和模块边界。
4. `SECURITY.md`：安全约束和上线检查。
5. 涉及模块的源码和测试。
6. 九幽问题再读 `D:\桌面\xddq妖盟网页\docs\九幽查询交接_20260804.md`。

开始任何修改前执行：

```powershell
cd 'D:\桌面\xddqchaxun'
git status --short
```
必须保留已有改动；不要用 `git reset --hard`、`git checkout --` 或清空目录来整理环境。

## 2. 目录边界

| 位置 | 作用 | 操作要求 |
|---|---|---|
| `D:\桌面\xddqchaxun` | Git 代码源，唯一修改、测试、提交和推送位置 | 只放源码、测试、公开配置和文档 |
| `D:\桌面\问鼎台5199` | 本地运行副本，`http://127.0.0.1:5199` | 可浏览器验收和本机采集；保留其 runtime |
| `D:\桌面\xddq妖盟网页` | 九幽 WSS 分析、原始脚本和专项资料 | 不当作问鼎台 Git 源或部署包 |
| `/srv/wendingtai` | 线上应用根目录 | 只能通过候选发布流程切换版本 |

线上持久目录固定为：

```text
/srv/wendingtai/runtime/data       # xddq_history.sqlite3、site_auth.sqlite3
/srv/wendingtai/runtime/outputs    # 采集结果和任务产物
/srv/wendingtai/runtime/secrets    # 私密账号池、登录材料
/srv/wendingtai/runtime/backups    # SQLite 备份
```

上述目录不进 Git、不进发布归档、不由代码发布覆盖。不要把本地数据库或输出直接复制到线上。

运行目录的权限是服务可用性的前置条件：`/srv/wendingtai/runtime` 必须为 `wendingtai:wendingtai` 且可由该用户写入；`/srv/wendingtai/runtime/locks` 必须预先存在、归属 `wendingtai:wendingtai`，建议权限为 `0700`。网页手动全量采集和每日 timer 都会在该目录取得同一个 `daily-collection.lock`。如果页面出现 `EACCES: permission denied, mkdir .../runtime/locks`，先修复目录属主和权限，不要重复启动采集。

## 3. 系统组成

### 3.1 前端

- `src/App.tsx`、`src/router.tsx`：路由和页面入口。
- `src/pages/`：首页、登录注册、排行榜、搜索、跨服、妖盟详情、九幽和管理页面。
- `src/components/`：布局、侧栏、表格、图表、管理面板、九幽讨论和筛选控件。
- `src/localData/`：本地数据 API 客户端、类型、排序、导出和摘要转换。
- `src/styles/`、`src/index.css`、`src/App.css`：主题、响应式布局和全局样式。
- `miniapp/`：微信小程序独立工程，与网站共仓库但单独由微信开发者工具构建；包含游客登录、公开排行榜、跨服、九幽只读、搜索、个人中心和网站绑定页。小程序不被 Vite 网站构建读取。

技术栈为 React 19、TypeScript、Vite、wouter、Axios、Recharts 和 lucide-react。前端构建产物为 `dist/`；生产环境不运行 Vite。

### 3.2 服务端

- `server/index.ts`：生产入口，构建成 `dist-server/index.mjs`。
- `server/application.ts`：Node HTTP 路由、运行目录、采集任务和业务 API。
- `server/security.ts`：Host、Origin、请求体、安全响应头和限流。
- `server/siteAuth.ts`：用户、会话、角色、会员、标签和审计数据库。
- `server/jiuyou.ts`：九幽分组、发布、阵营、讨论、预测和结算规则。
- `server/localRankings.ts`、`server/guildAccess.ts`：排行榜、本地妖盟及会员范围。
- `server/ttlCache.ts`：底层短时缓存；不能缓存角色相关响应。

主要路由边界：

```text
/api/*          站内账号、登录和公开受控接口
/api/mini/*     微信小程序游客登录、身份查询和绑定操作
/local-data/*   本地排行榜、跨服、妖盟、九幽客户数据
/local-admin/*  管理员采集、审核、发布、结算和审计接口
/healthz        服务健康检查
```

所有管理和敏感数据接口都必须服务端校验身份、角色、对象范围和限流，不能只隐藏前端按钮。

### 3.3 Python 采集层

入口位于 `runtime/scripts/`：

- 常规跨服：`collect_cross_region.py`、`collect_cross_union_power.py`、`collect_full_union_pool.py`、`collect_full_member_pool.py`。
- 登录会话：`channel_login.py`、`game_session.py`、`refresh_login_material_from_credentials.py`。
- 评级：`collect_rating_account.py`、`daily_update_cross_regions.py`。
- 九幽：`direct_holyland_union_list_ws.py`、`collect_jiuyou_union_power.py`、`collect_jiuyou_admin_groups.py`。
- 数据库和备份：`history_db.py`、`backup_databases.py`。

九幽标准链路为：账号池 `account_id` -> 渠道 SDK 登录 -> `player/login` -> WSS -> `209501/209502/209503`。命令行不接收明文账号、密码、Token 或 `app_pst`。验证码、防刷或 `110403` 等结果必须停止重复登录。

### 3.4 跨服账号池与当前 MuMu 登录 JSON

- 账号池统一保存普通跨服账号和评级账号；`ratingAccount=true` 只标识该账号用于游戏评级采集，不另建第二份账号数据。妖盟会员提交评级账号后会直接写入运行时跨服账号池和私密凭据池，不再进入“跨服评级账号审核”队列。
- 管理页只显示脱敏状态：登录 JSON 可用、风控拦截、登录 JSON 不可用或待获取；不得展示 Token、密码、登录 JSON 内容或完整材料路径。
- `lastVerifiedAt` 是最后一次成功获取/验证登录 JSON 的时间，`lastCollectedAt` 是最后一次成功跨服数据采集时间，`lastError` 是最近一次脱敏失败原因。
- “当前 MuMu 获取 JSON”只在本机 `127.0.0.1` 管理页可用。它复用 `collect_cross_region.py --capture-login-only`：读取当前已登录 MuMu、完成 `player/login` 校验、检查角色服段属于所选跨服后写入新的私密登录材料；不会继续抓取跨服榜或成员数据。
- “重新获取 JSON”使用私密账号池中的既有凭据；出现 `110403`、验证码或风控时停止重复点击，等冷却或人工处理后再尝试。使用已有 JSON 采集跨服、以及评级账号的重新采集评级，均在账号池同一行启动并轮询任务状态。

全跨服个人数据使用同一份跨服账号池，不使用当前 MuMu 作为每日采集入口：

- 候选记录来自 `runtime/secrets/cross_accounts.local.json`；账号密码和设备画像只从私密 CSV/XLSX 读取，不进入浏览器或 Git。
- `runtime/scripts/collect_full_member_pool.py` 只接收有有效登录材料的候选；登录 JSON 必须能解析出 `playerId`、Token 和 WSS 地址。
- 同一个 `playerId` 只保留一个候选，避免同一角色被重复分配。
- `runtime/config/full_union_account_pool.json` 记录最近成功会话的顺序和池大小；全成员任务按该顺序优先选取。
- 先复用已有登录 JSON 验证 WSS；明确 WSS `ret=30` 可进入受限串行刷新，连续两次原材料 WSS 登录 `no_response` 的限量恢复、跨阶段日级预算与停止条件见 [每日采集会话恢复](DAILY_COLLECTION_SESSION_RECOVERY.md)。`no_response` 不代表已确认过期；取得 HTTP JSON 后仍须验证 WSS。验证码或防刷必须停止，不得并发重复登录；具体部署状态以线上脚本和提交为准。
- `ratingAccount=true` 只是评级用途标记，仍属于统一跨服账号池；月度评级任务才额外筛选评级账号。提交时不会强制登录或立即采集，账号获得有效登录 JSON 后即可被普通跨服和月度评级任务使用；旧数据中的 `ratingReviewStatus=pending` 只作为历史字段，不再阻塞候选选择。
- 当前 MuMu 只用于本机手动取得新的登录 JSON，不会自动加入服务器每日全成员采集流程。

## 4. 数据规则

### 4.1 数据库

- `runtime/data/xddq_history.sqlite3`：采集批次、妖盟战力、成员每日战力/等级、状态、进出记录、六维最新属性和评级历史。
- `runtime/data/site_auth.sqlite3`：站内用户、会话哈希、会员、联盟标签、管理妖盟、访问统计和审计。

数据库修改必须遵循：备份 -> 迁移 -> 验证 -> 保留回滚方案。代码发布不能覆盖线上数据库。

小程序相关表也位于 `site_auth.sqlite3`：

- `mini_identities`：只保存 HMAC 后的微信 `openid`、短期小程序 Token 哈希、绑定关系和解绑冷却时间；不保存原始 `openid` 或 `session_key`；
- `mini_binding_codes`：网站账号生成的一次性绑定码哈希、有效期和消费时间；明文绑定码只在生成响应中返回一次；
- 生产环境必须固定配置 `WENDINGTAI_MINI_IDENTITY_SECRET`。缺少该变量时开发环境会临时生成密钥，但服务重启会使已有小程序 Token 失效，不能作为生产配置。

### 4.2 保存语义

- 战力始终使用十进制字符串保存和传输；前端排序和计算使用 `BigInt`。
- 妖盟总战力、成员战力和等级每天保留当天最晚一份。
- 成员六维属性只保留最新值；评级按月更新。
- 九幽初始状态按采集时战力顺序保存；结算状态保存结束排名、积分和晋级信息。
- 九幽本地导出包只包含业务数据，不包含账号、密码、Token、登录材料或设备信息。

### 4.3 妖盟成员人工评级

- 管理员人工评级保存在 `runtime/data/site_auth.sqlite3` 的 `site_guild_manual_member_ratings` 表中，按区域、妖盟和成员键保存；不会写入或改写 `runtime/data/xddq_history.sqlite3`。
- 可选评级为 `云游`、`逍遥`、`精锐`、`巅峰`、`至尊`。`云游`只代表未分配，不设人数上限；人工配置不做名额校验。
- 管理员可在跨服妖盟成员页逐人或按当前筛选结果批量维护评级。普通用户只能查看当前生效的评级结果。
- 成员页的游戏评级只使用成员详情采集实际返回的 `rate`；不再要求评级账号池，也不使用人工评级补全缺失游戏值。
- 游戏返回 `rate=0` 时显示云游；没有返回或值非法时不显示评级。人工评级配置仍保留在管理库中，但不参与游戏评级展示和统计。
- 游戏评级模式下的名额只能取自游戏妖盟榜 `OtherUnionData.gradeList`。采集器将其写入全妖盟池结果的 `grade_list`，详情投影为 `grades.*.max`；绝不能从该妖盟当前各评级成员人数推算名额。
- 历史快照若没有 `grade_list`，页面只显示当前人数，不显示 `当前/名额`。重新完成对应战区的全妖盟采集后，才会显示该次游戏采集的名额。

## 5. 本地开发和验收

### 5.1 启动

```powershell
cd 'D:\桌面\xddqchaxun'
npm install
npm run dev
```

默认地址：`http://127.0.0.1:5199`。同步到本地运行副本前，把同名旧代码备份到 `D:\桌面\问鼎台5199\.local-code-backups\<时间戳>`，只复制本次变更文件，绝不覆盖其 `runtime/data`、`runtime/outputs`、`runtime/secrets`。

### 5.2 验证命令

```powershell
cd 'D:\桌面\xddqchaxun'
npm test -- --run
npm run lint
npm run build
git diff --check
```

小程序工程检查：

```powershell
cd 'D:\桌面\xddqchaxun'
node -e "for (const f of ['miniapp/app.json','miniapp/project.config.json','miniapp/sitemap.json']) JSON.parse(require('fs').readFileSync(f)); console.log('miniapp JSON ok')"
npm test -- --run miniapp/miniapp.test.ts
```

微信开发者工具打开 `miniapp/` 后，使用未提交的 `project.private.config.json` 填写真实 AppID；微信后台的 request 合法域名必须包含 `https://xddqhub.xyz`。真实微信登录依赖服务器配置 `WENDINGTAI_MINI_APP_ID`、`WENDINGTAI_MINI_APP_SECRET` 和固定的 `WENDINGTAI_MINI_IDENTITY_SECRET`。小程序只调用 HTTPS API，不复用网站 Cookie。

Python 测试按文件执行，例如：

```powershell
python runtime\scripts\test_collect_jiuyou_admin_groups.py
python runtime\scripts\test_direct_holyland_union_list_ws.py
python runtime\scripts\test_collect_jiuyou_union_power.py
python runtime\scripts\test_collect_cross_region.py
```

浏览器至少验收 `1440x1100` 与 `390x844`，覆盖游客、普通用户、会员、管理员，以及加载、空态、错误、重试和会话过期状态。真实采集只做单账号窄范围验证。

## 6. 采集与九幽操作

### 6.1 每日定时采集

`wendingtai-daily-collection.timer` 每天北京时间 02:00 触发：先全妖盟战力，再全妖盟成员。定时服务和管理员手动任务共享锁，成员采集跨北京时间日期会自动停止。

全成员阶段使用 `collect_full_member_pool.py`：默认最多使用 12 个已通过 WSS 验证的会话，账号池验证并发默认 4，成员六维属性窗口默认 3；服务器环境变量可以在受限范围内调整。任务会将已知妖盟分片分配给这些会话，读取成员名单、成员战力/等级和六维属性并写入历史数据库。管理员手动“更新全部成员”和“更新今日未成功”使用同一脚本和同一账号池。

只读检查：

```bash
systemctl is-enabled wendingtai-daily-collection.timer
systemctl is-active wendingtai-daily-collection.timer
systemctl list-timers wendingtai-daily-collection.timer --all
systemctl status wendingtai-daily-collection.service
```

正常状态是 timer `enabled/active`，oneshot service 在两次执行之间为 `inactive`。先查日志、锁和失败覆盖，再决定是否补采，不要并发运行全量任务。

### 6.2 本机九幽包

服务器出口受到游戏侧风控时，在本机管理员页执行“本机采集并下载包”：

1. 默认选择“账号库”来源；这条链路使用账号池 `account_id`，通过渠道 SDK 刷新登录材料后读取九幽分组，不读取当前 MuMu。
2. 只有明确选择“当前 MuMu”入口时，才会读取本机当前已登录的 MuMu 并生成登录 JSON；该入口只在 `127.0.0.1` 管理页可用。
3. 账号库模式下按编号、跨服或最近使用筛选，浏览器不展示密码。
4. 等任务成功后下载包；包名包含月份、周次和战区。
5. 在线上 `/admin` 选择“导入本地采集包”。
6. 审核战区半区、分组、妖盟名单和阵营，必要时调整。
7. 发布后客户才可见本周分组；赛后使用结算入口导入结束排名和积分。

新导出任务记录 `accountId`，服务端据此统计“已用九幽采集账号”。旧包没有账号标识时不能安全反推来源账号，不要手工补写历史次数。

## 7. Git 上传和服务器发布

### 7.1 修改、提交和推送

固定顺序：本地修改 -> 测试构建 -> 推送 GitHub -> 负责人确认 -> 候选发布 -> 线上复测。

日常更新优先使用项目负责人本机私密目录中的 `更新问鼎台.ps1`，不要手填旧服务器地址或直接复制占位符命令。执行顺序为：

```text
更新问鼎台.ps1 -Preflight
更新问鼎台.ps1
```

`-Preflight` 只检查本地路径、SSH 主机指纹、远端目录、磁盘和 `sudo -n`，不构建、不推送、不同步、不重启。`-InstallService` 只在首次迁移或明确修复 systemd 时使用；日常更新不要带该参数。`release.mjs` 保留为高级手动入口。

```powershell
cd 'D:\桌面\xddqchaxun'
git status --short
git diff --check
git add <本次修改的文件>
git commit -m "<简短变更说明>"
git push origin main
git status --short
git log -1 --oneline
```

小程序发布边界：提交 `miniapp/` 的源码、公开配置、测试和文档；不要提交 `miniapp/project.private.config.json`、真实 AppID 配置、AppSecret、服务器 Token 或微信开发者工具缓存。网站和小程序仍从同一提交发布，但网站由 Vite/Node 构建，小程序由微信开发者工具单独上传和审核。未完成微信后台合法域名和服务器环境变量配置前，不宣布小程序登录已上线。小程序底栏固定为：首页、排行榜、跨服、九幽、我的；搜索和绑定是普通页面。

每次代码更新在本机验收前必须同步运行副本。该脚本只复制公开代码和 `runtime/scripts`，会先备份本地副本中将被替换的文件，且不会覆盖 `runtime/data`、`runtime/outputs`、`runtime/secrets`、`runtime/backups` 或 `runtime/logs`：

```powershell
cd 'D:\桌面\xddqchaxun'
npm run sync:local -- --dry-run
npm run sync:local
```

推荐显式列出 `git add` 文件，不要把运行数据、输出和私密文件加入提交。发布必须使用已推送且工作区干净的提交。

### 7.2 候选发布

部署授权、SSH key、known-hosts 和 agent 方式只查阅 `LOCAL_DEPLOY_ACCESS.md`，不要把凭据写进命令行、脚本、日志或聊天。

先做计划检查：

```powershell
cd 'D:\桌面\xddqchaxun'
node deploy\scripts\release.mjs --host '<服务器>' --user '<部署账户>' --app-dir '/srv/wendingtai' --dry-run
```

负责人确认后执行：

```powershell
node deploy\scripts\release.mjs --host '<服务器>' --user '<部署账户>' --app-dir '/srv/wendingtai'
```

只有首次迁移到版本化 systemd 单元才使用 `--install-service`。脚本会创建归档、启动 SQLite 备份、执行 `npm ci`/`npm run build`/`npm prune --omit=dev`、原子切换 `current`、重启服务、检查本机 `/healthz`，失败自动回滚。发布包永远不包含 `/srv/wendingtai/runtime`。

Cloudflare HTML 缓存只适用于短时 HTML 外壳；`/api/`、`/local-data/`、`/local-admin/`、`/healthz` 不得进入公共缓存。发布后按需清理 HTML 页面缓存。

### 7.3 发布后复测

```powershell
Invoke-WebRequest -Uri 'https://xddqhub.xyz/healthz' -UseBasicParsing
```

必须 HTTP 200 且 JSON 中 `ok=true`。随后回归首页、登录、排行榜、搜索、跨服、一个妖盟详情、管理员页、账号池、评级状态、采集任务和九幽管理；检查桌面与移动端无白屏、错位、溢出或首屏跳动。

授权 SSH 只读核对：

```bash
cat /srv/wendingtai/current/.release-commit
systemctl is-active wendingtai.service
systemctl is-enabled wendingtai-daily-collection.timer
systemctl is-active wendingtai-daily-collection.timer
```

## 8. 回滚、备份和恢复

### 8.1 代码回滚

发布脚本在构建、重启或健康检查失败时自动切回上一版本。异常时先执行：

```bash
systemctl status wendingtai.service --no-pager
journalctl -u wendingtai.service -n 100 --no-pager
readlink -f /srv/wendingtai/current
```

不要手动删除 `current`、`releases` 或 `runtime`。人工切换必须保留当前版本路径、上一版本路径和健康检查结果。

### 8.2 SQLite 备份

```bash
systemctl start wendingtai-backup.service
systemctl show wendingtai-backup.service -p Result -p ExecMainStatus
ls -lt /srv/wendingtai/runtime/backups
```

备份目录包含两个数据库和 `manifest.json`。备份失败时停止迁移和高成本采集，先保留日志。

### 8.3 数据恢复

恢复前停止服务和写数据库的采集任务；先为当前数据库再做一个回滚备份；校验目标 `manifest.json` 和 SQLite 完整性；同时恢复两个数据库的同一时间点备份；启动后检查 `/healthz`、登录、排行榜和管理员页。原数据库在业务验收完成前不得删除。

## 9. 故障排查

### 首页或妖盟白屏

```powershell
Invoke-WebRequest -Uri 'https://xddqhub.xyz/' -UseBasicParsing
Invoke-WebRequest -Uri 'https://xddqhub.xyz/healthz' -UseBasicParsing
```

浏览器开发者工具查看第一个失败的 JS/CSS 请求和 Console 错误。核对 `current/.release-commit`、构建产物和反向代理静态根目录，不要只重复重启。

### 登录 502/5xx

查看服务状态、最近日志和 upstream；确认 Node 监听 `127.0.0.1:5199`，再查 `/healthz`。不要把密码或 Cookie 写入日志。

### 九幽“未分类异常”

先看任务详情、失败阶段和导出包是否已经生成。若分组已成功但妖力/积分后处理失败，保留已有分组交管理员审核；验证码、防刷和连续 `ret` 错误必须冷却，不要重复 SDK 登录。

### 已用九幽账号没有增加

确认任务是 `success`，并确认采集器与服务端使用相同的 `XDDQ_RUNTIME_ROOT`/`XDDQ_OUTPUTS_ROOT`。新导出任务必须带 `accountId`；旧包缺少账号标识时不能反推。

### 采集越来越慢或跨天

检查 service 日志、CPU、内存、swap、失败率、重试和锁；确认全成员任务没有与高并发总战力任务重叠。不要只提高并发来掩盖风控或下游延迟。

### 手动采集报 `EACCES` 或 timer 立即失败

先检查锁目录，而不是重试采集：

```bash
stat -c '%A %a %U:%G %n' /srv/wendingtai/runtime /srv/wendingtai/runtime/locks
systemctl show wendingtai-daily-collection.service -p ActiveState -p Result -p ExecMainStatus
```

正确状态应为 `runtime` 属主 `wendingtai:wendingtai`、`locks` 属主 `wendingtai:wendingtai` 且仅服务用户可写。修复后用服务账户创建并删除一个临时锁文件验证，再执行 `systemctl reset-failed wendingtai-daily-collection.service`；不要为了验证而手动启动实际全量采集。

## 10. 安全红线

- 不读取、输出、提交或持久化密码、Token、Cookie、`app_pst`、登录 JSON、私密工作簿和服务器凭据。
- 不新增命令行明文账号密码参数；不把 MuMu 登录态作为九幽标准入口。
- 不因验证码或防刷错误自动换 IP、换代理或重复登录。
- 不绕过服务端权限，只隐藏前端按钮。
- 不将生产数据库、采集输出和私密文件放入 Git 或发布归档。
- 不同时运行全量成员采集和多组高并发总战力更新。
- 不未经负责人确认部署服务器；未通过健康检查和核心页面回归前不宣布发布完成。

## 11. 下一位维护者的最短指令

```text
请先阅读 D:\桌面\xddqchaxun\docs\MAINTENANCE_HANDOFF.md、PROJECT_HANDOFF.md、SYSTEM_ARCHITECTURE.md、SECURITY.md 和本次涉及模块测试。先执行 git status --short，保留已有改动；禁止读取或输出 runtime/secrets、runtime/data、runtime/outputs、私密工作簿和任何凭据。固定流程：本地修改 -> 测试和构建 -> 推送 GitHub -> 我确认后候选发布 -> 线上健康检查和浏览器复测。
```
