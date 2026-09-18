# 问鼎台项目交接文档

> 维护、上传、发布、回滚和故障排查请优先阅读 [维护与发布交接手册](./MAINTENANCE_HANDOFF.md)。本文保留业务架构与功能交接细节。

> 文档版本：V2.2<br>
> 更新时间：2026-08-18<br>
> 历史发布基线提交：`cebc928 Use SDK credentials for Jiuyou queries`<br>
> 本次状态：`0.0.7` 已部署生产，账号库九幽采集与全成员账号池说明已更新<br>
> 线上域名：`https://xddqhub.xyz`<br>
> 本文不记录账号、密码、Cookie、Token、`app_pst` 或登录材料。

## 1. 当前结论

问鼎台已经从早期参考站前端复刻，演进为带自有数据采集、SQLite 历史库、站内账号权限、管理员工作台和 HTTPS 部署配置的完整系统。当前可用能力包括：

- 响应式首页、排行榜、搜索、跨服分布、妖盟详情和个人属性图表；
- 游客、普通用户、妖盟会员、管理员四级有效权限；
- 账号注册、登录、HttpOnly Cookie 会话、改密、禁用和强制下线；
- 微信小程序游客登录、公开排行榜，以及网站账号与一个小程序身份的一次性绑定/解绑；
- 妖盟会员续期、联盟标签单个/批量维护、妖盟收录/排除和评级账号配置；
- 全妖盟总战力、全成员、成员六维、成员进出记录、每日历史和月度评级采集；
- 本盟、可用合区范围的 XLSX 导出；
- Nginx/Caddy HTTPS、systemd、备份、审计、安全响应头和接口限流；
- 九幽查询已切换为账号池账号密码经渠道 SDK 自动刷新登录材料。

## 2. 资产与目录边界

### 2.1 代码源

`D:\桌面\xddqchaxun`

- Git 仓库和提交源；
- GitHub：`https://github.com/xinz87071-sudo/xddqchaxun`；
- 前端、服务端、采集脚本、部署配置和公开文档都应在此维护；
- 提交前必须检查 `git status`，只提交本次任务文件。

### 2.2 本地运行副本

`D:\桌面\问鼎台5199`

- 本地 `http://127.0.0.1:5199` 的整合运行目录；
- 含本地 `runtime/data`、`runtime/outputs` 和 `runtime/secrets`；
- 数据库、输出和私密文件不能被 Git 覆盖或删除；
- 从代码源同步时只同步确认过的代码、静态资源和部署文件。

### 2.3 分析与原始资料

`D:\桌面\xddq妖盟网页`

- 保存协议分析、参考资源、九幽交接和原始脚本；
- `docs\九幽查询交接_20260804.md` 是九幽协议专项说明；
- `secrets` 和私密账号工作簿禁止写入公开仓库，也禁止在日志中输出内容。

### 2.4 服务器

- 应用目录：`/srv/wendingtai`；
- Node 服务只监听 `127.0.0.1:5199`；
- 公网入口由 Nginx 或 Caddy 提供 HTTPS；
- 持久数据位于 `/srv/wendingtai/runtime`；
- 服务器 SSH 凭据只由项目负责人线下保存，不写入本文和 Git。

## 3. 系统架构

```text
浏览器
  -> HTTPS 443 (Nginx/Caddy)
  -> 静态资源 /srv/wendingtai/dist
  -> 127.0.0.1:5199 独立 Node HTTP 服务
       -> security 中间件
       -> /api 站内账号和白名单接口
       -> /local-data 本机业务数据接口
       -> /local-admin 管理与采集接口
       -> SiteAuthService
       -> runtime/outputs + SQLite

微信小程序
  -> HTTPS 443 (同一 Nginx/Caddy)
  -> /api/mini/auth/login（服务端 jscode2session）
  -> Bearer 小程序 Token（与网站 Cookie 隔离）
  -> 公开排行榜 / 绑定状态 / 一次性绑定码

runtime/scripts/*.py
  -> 渠道 SDK / player login / WSS
  -> 妖盟、成员、评级和九幽采集
  -> runtime/outputs/*.json、*.xlsx
  -> runtime/data/xddq_history.sqlite3

site_auth.sqlite3
  -> 用户、会话、妖盟会员、联盟标签、管理妖盟、访问统计、小程序身份和绑定码
```

技术栈：

- 前端：React 19、TypeScript、Vite 8、wouter、Axios、Recharts；
- 服务端：独立 Node HTTP 中间件、Node 内置 SQLite；
- 数据采集：Python 3、HTTP/WSS、渠道 SDK 登录；
- 存储：两个 SQLite 数据库加受控 JSON/XLSX 运行产物；
- 部署：Nginx 或 Caddy、systemd、Let's Encrypt。

## 4. 前端与页面权限

主要路由定义在 `src/App.tsx`：

| 路由 | 页面 | 权限 |
|---|---|---|
| `/` | 首页 | 公开；登录后按账号妖盟展示入口 |
| `/login`、`/register` | 登录注册 | 公开 |
| `/rankings` | 多类排行榜 | 游客仅有限条目，会员按规则解锁 |
| `/search` | 妖盟、成员、跨服搜索 | 有效会员 |
| `/cross-servers` | 妖盟分布与跨服 | 有效会员 |
| `/guild/:id` | 妖盟详情 | 已登录，服务端继续校验数据范围 |
| `/guild/cross/:regionId/:unionId` | 自有跨服妖盟详情 | 已登录，敏感字段按会员关系裁剪 |
| `/me` | 个人中心 | 已登录 |
| `/admin` | 管理工作台 | 管理员 |

权限判断不能只依赖前端隐藏按钮。所有敏感数据和管理操作必须在服务端再次校验。

有效角色：

| 角色 | 来源 | 能力 |
|---|---|---|
| 游客 | 无会话 | 首页和受限排行榜 |
| 普通用户 | `base_role=user`，无有效妖盟会员 | 基础登录能力，受限业务页 |
| 妖盟会员 | 所属妖盟会员到期时间有效且仍在盟 | 搜索、跨服、成员明细、趋势和导出 |
| 管理员 | `base_role=admin` | 全部会员能力和管理工作台 |

会员资格按 `region_id + union_id` 绑定妖盟。妖盟开通后，当前在盟且身份匹配的账号共享会员状态。用户改游戏名时，成员采集会按 `player_id` 识别同一角色并同步站内显示名；注册时仍必须同时校验角色 ID 与当前角色名。

## 5. 站内账号和数据库

### 5.1 `site_auth.sqlite3`

由 `server/siteAuth.ts` 维护，WAL 模式并启用外键：

- `site_users`：用户名、scrypt 密码哈希、基础角色、绑定角色与妖盟、禁用状态；
- `site_sessions`：只保存会话 Token 的 SHA-256 哈希和过期时间；
- `site_alliance_memberships`：妖盟会员到期时间；
- `site_alliance_tags`：妖盟所属联盟标签；
- `site_daily_metrics`：页面访问和点击统计；
- `site_managed_alliances`：主动收录或排除的妖盟。

管理员账号仅在数据库没有管理员时从服务器环境变量或私密种子文件初始化。不要在源码中写默认管理员密码。

### 5.2 微信小程序游客与网站绑定

- 小程序通过 `wx.login()` 将临时 `code` 交给服务端；服务端调用微信 `jscode2session`，只保存 HMAC 后的 `openid`，不向小程序返回或持久化 `session_key`。
- 小程序默认是游客身份，使用独立 Bearer Token；游客只访问公开首页和排行榜，不继承网站会员搜索、导出、九幽互动或管理员权限。
- 网站登录用户可在个人中心生成一个 8 位、10 分钟有效且成功后即消费的一次性绑定码；明文只返回生成响应一次。
- 一个网站账号最多绑定一个小程序身份，一个小程序身份最多绑定一个网站账号。网站解绑会立即撤销小程序 Token，并从解绑时间起冷却 7 天；冷却期内双方都不能换绑。
- 绑定码生成、状态查询和解绑使用网站 Cookie 并继续要求浏览器 `Origin`；小程序登录、身份查询和 claim 使用 Bearer Token，不依赖网站 Cookie。
- 小程序已接入绑定账号后的会员只读搜索、跨服和九幽分组/月榜；仍不包含小程序管理员、成员导出、九幽讨论/预测写操作、微信支付或消息推送。个人中心只读展示网站账号信息，密码修改和解绑操作仍在网站完成。

### 5.3 `xddq_history.sqlite3`

由 `runtime/scripts/history_db.py` 维护：

- `collection_runs`：采集批次；
- `union_power_history`：妖盟总战力历史；
- `member_daily_history`：成员每日战力和等级，只保留当天最晚记录；
- `member_latest_attributes`：成员六维属性最新值；
- `member_union_status`：当前/离盟状态和最后信息；
- `member_union_events`：加入和离开事件；
- 兼容表 `member_attr_history` 和采集批次表。

战力必须作为十进制字符串保存和传输；前端排序使用 `BigInt`，不能先转 JavaScript `number`。

## 6. 数据采集链路

### 6.1 常规妖盟和成员

```text
cross_accounts.private.xlsx
  -> refresh_login_material_from_credentials.py
  -> channel_login.py
  -> game_session.py / player login
  -> WSS 查询脚本
  -> collect_full_union_pool.py / collect_full_member_pool.py
  -> history_db.py
  -> runtime/outputs + xddq_history.sqlite3
  -> /local-data API
```

账号池要求：

- Excel 密码列固定为文本；
- SDK 登录按账号串行处理，验证码或防刷错误出现时停止重复尝试；
- 已有有效登录 JSON 可以并发使用；需要重新 SDK 登录的账号并发为 1；
- 全成员采集和多组高并发总战力采集不要同时执行，尤其是小内存服务器。

更新语义：

- 妖盟总战力：每天保留当天最晚一条；
- 成员战力、等级：每天保留当天最晚一条；
- 成员六维：只保留最新值；
- 成员评级：有本跨服评级账号时采集，按月更新；
- 管理页提供“更新今日未成功”“更新本月未成功”和全量更新入口。

全成员个人数据的账号池使用规则：

1. `collect_full_member_pool.py` 默认从私密 `runtime/secrets/cross_accounts.local.json` 读取候选账号；凭据来源是同目录下的私密 CSV/XLSX，不能把这些文件复制到代码源或提交到 Git。
2. 候选必须有可加载的登录 JSON；采集器会校验 `playerId`、Token 和 WSS 地址，并按 `playerId` 去重。
3. `runtime/config/full_union_account_pool.json` 只保存最近成功会话的顺序和池大小，不保存密码或 Token；全成员任务优先沿用该顺序。
4. 账号先复用已有登录 JSON并发验证，失败账号再由串行的渠道 SDK 刷新登录材料。遇到验证码、防刷或 `110403` 时立即停止重复登录。
5. 每日 timer 先运行全妖盟采集，再运行全成员采集；手动“更新全部成员”和“更新今日未成功”使用同一候选池、WSS 会话和数据库写入逻辑。
6. `ratingAccount=true` 仍属于统一跨服账号池；它只影响月度评级任务的筛选，不会自动从全成员候选池中排除。妖盟会员提交评级账号后直接写入运行时账号池和私密凭据池，不再经过单独的跨服评级账号审核；旧 `ratingReviewStatus=pending` 记录不再阻塞候选选择。
7. 当前 MuMu 仅是本机手动生成登录 JSON 的入口，不是服务器每日全成员采集的账号池来源。

### 6.2 九幽查询

当前标准链路：

```text
私密账号池 account_id
  -> 读取账号密码和稳定设备画像
  -> 渠道 SDK 登录
  -> app_pst / uid / uname（仅内存）
  -> 选择或有限探测 serverId
  -> POST /s{serverId}_http/player/login
  -> 生成本地登录材料
  -> WSS S_PLAYER_LOGIN
  -> 209501 基础信息
  -> 209502 分组
  -> 209503 成员名单与妖力汇总
```

入口脚本：

- `runtime/scripts/direct_holyland_union_list_ws.py`；
- `runtime/scripts/collect_jiuyou_union_power.py`。

推荐参数是 `--account-id` 和明确的 `--server-id`。`--login-json` 只用于复现已有材料。命令行不提供账号、密码和 token 参数。WSS 重连复用当前进程刚生成的登录材料，不重复触发 SDK 登录。

专项文档：`D:\桌面\xddq妖盟网页\docs\九幽查询交接_20260804.md`。

### 6.3 本地九幽采集包导入

当服务器出口受到游戏侧限制时，九幽分组和赛后积分可只在本机采集，再由管理员网站导入。标准流程：

1. 在本机 `http://127.0.0.1:5199/admin` 打开“九幽管理”，默认选择“本机采集并下载包”；
2. 默认使用“账号库”来源：选择账号后由账号池凭据刷新登录材料并读取九幽；这不是当前 MuMu 采集；
3. 只有明确选择“当前 MuMu”时，才读取本机 MuMu 当前登录态生成登录 JSON；该入口仅限本机管理页；
4. 在“账号库”中按采集编号、跨服、备注或掩码账号筛选，也可只查看已用九幽采集账号；必要时切换“账号密码”并输入已配置账号的凭据；
5. 等待任务完成，点击“下载采集包”；
6. 在公网“九幽管理”选择“导入本地采集包”，再执行审核和发布。

脚本入口仍保留用于故障排查：

```powershell
cd 'D:\桌面\问鼎台5199'
python runtime\scripts\collect_jiuyou_admin_groups.py --account-id '<账号池标识>' --export-file runtime\outputs\jiuyou_admin\local-import.json
```

- 脚本只接收 `account_id`，不提供账号、密码、Token 等明文命令行参数；
- 面板导出接口仅接受非生产环境的 `127.0.0.1` 或 `localhost` Host，且必须有管理员会话；
- 导出文件为 `wendingtai-jiuyou-import` JSON，只包含月份、周次、分组、妖盟、战力、累计积分和排名；不含账号标识、密码、登录 JSON、Token、`app_pst` 或设备信息；
- 管理员在“九幽管理”中选择“导入本地采集包”并提交。服务器严格校验结构、战区半区、每组 1–12 个不重复妖盟和十进制战力，导入记录固定为待审核；少于 12 个妖盟的游戏原始分组可审核、发布，但不会参与赛后自动结算；
- 同月同周相同分组不会覆盖审核、阵营或发布状态。首次导入的赛后分组仅在“分组周次等于结算周次”且包含完整、无重复的 1–12 名分组排名时，才会直接写入结束排名和本周加分并解锁结算状态；更新已保存的同周分组时，仍优先用赛前、赛后累计积分差校验结算；
- 已存在的历史记录在读取时也会幂等回填同一条件下的完整分组排名，避免部署新规则后旧记录继续显示为锁定；
- 服务器采集入口保留为备用。遇到验证码或防刷错误须停止，不得自动换出口或重复登录。

## 7. 管理工作台

`/admin` 使用整页左侧导航，一次只渲染当前选中面板，避免所有管理模块同时挂载造成卡顿。当前主要面板包括：

- 运行概览和今日统计；
- 今日妖盟、成员更新覆盖；
- 跨服账号和登录材料状态；
- 全妖盟/全成员/月度评级采集任务；
- 妖盟收录、排除与联盟标签；
- 妖盟会员续期；
- 站内账号查询、筛选、禁用、启用和强制下线；
- 安全、审计、备份和异常状态。

管理员接口分别位于 `/api/admin/*` 和 `/local-admin/*`。每个处理函数必须检查服务端管理员身份，不得仅凭页面来源放行。

### 7.1 联盟标签批量维护

“联盟标签”面板现支持搜索词和山头范围共同筛选、原生复选框多选、全选完整筛选结果、取消个别妖盟、批量设置标签和批量清除标签：

- `GET /api/admin/alliance-tags?q=&sid_min=&sid_max=` 最多返回 400 条显示行，但 `total` 和 `selectionDigest` 基于完整匹配集合；
- 山头范围复用跨服页的双滑块、起止数字输入和山头名称，服务端使用闭区间交集判断；
- 显式选择以 `regionId + unionId` 为稳定键，最多 400 个唯一目标；
- “全选筛选结果”不会把全部 ID 展开到请求体，而是提交筛选快照、完整数量、身份摘要和少量排除项；
- `POST /api/admin/alliance-tags/batch` 在服务端重新读取非 excluded 注册目录并复算目标；数量或身份摘要漂移时返回 `409 selection_changed`，不执行写入；
- 批量设置和清除都在一个 SQLite `BEGIN IMMEDIATE` 事务内完成，任一写入失败会整体回滚；
- 成功审计只记录操作、选择模式和 `matched/changed/unchanged` 汇总，设置操作另记规范化标签名和颜色，不记录完整妖盟 ID 列表；
- 前端收到 409 会清空选择、按原筛选刷新并提示重新选择；其他失败保留选择和编辑内容供重试。

2026-08-17 已使用隔离临时目录完成真实 HTTP 验收：山头分段筛选、显式批量设置、全筛选排除后清除和同数量错误摘要 409 均通过。Playwright 在 `1440 x 1100` 与 `390 x 844` 下验证无 console/page error、无横向溢出、无面板文本溢出，并验证全选后取消个别目标进入三态 checkbox 的 indeterminate 状态。隔离夹具已删除，未读取或修改既有 `runtime/data`、`runtime/outputs`、`runtime/secrets`。

## 8. 安全实现

- 登录会话使用 `HttpOnly; Secure; SameSite=Lax` Cookie；
- 密码使用带随机盐的 scrypt 派生；
- 数据库只保存会话 Token 哈希；
- Nginx/Caddy 强制 HTTPS，并设置 CSP、HSTS、防点击劫持等响应头；
- Host、Origin、请求体大小在反向代理和应用层双重限制；
- 登录、注册、成员验证和管理员接口独立限流；
- 上游请求使用固定 GET 白名单，不存在任意域名/任意路径代理；
- 管理操作写入脱敏审计日志，可配置 Webhook 告警；
- systemd 使用非 root 用户、只允许写 `runtime`、启用沙箱限制；
- 每日备份两个 SQLite 数据库，备份目录和保留天数由环境变量控制。

任何新接口都要同时检查：鉴权、角色、对象范围、输入长度、错误脱敏、审计需求和限流需求。

## 9. 本地开发与验证

```powershell
cd 'D:\桌面\xddqchaxun'
npm install
npm run dev
```

本地地址：`http://127.0.0.1:5199`。

标准验证：

```powershell
npm test -- --run
npm run lint
npm run build
```

Python 脚本测试通常按文件运行，例如：

```powershell
python runtime\scripts\test_refresh_login_material_from_credentials.py
python runtime\scripts\test_direct_holyland_union_list_ws.py
python runtime\scripts\test_collect_jiuyou_union_power.py
```

当前 `runtime/scripts` 没有 Python 包初始化文件，直接从该目录执行 `unittest discover` 时，旧测试 `test_login_and_collect_cross_region.py` 的 `from scripts import ...` 可能产生导入错误。它不是九幽代码回归；后续可统一测试包结构。在修复前按测试文件逐个运行。

浏览器验收至少覆盖：

- 1440 x 1100 桌面端；
- 390 x 844 移动端；
- 深色和浅色主题；
- 游客、普通用户、会员、管理员四种权限；
- 加载、空态、错误、重试和会话过期状态。

## 10. 发布流程

既定顺序：本地修改与验证 -> 推送 GitHub -> 服务器短暂停机热更新。

1. 在 `D:\桌面\xddqchaxun` 完成代码和测试；
2. 检查 `git status` 和 `git diff`，确认没有数据库、输出或私密文件；
3. 提交并推送 `main`；
4. 备份服务器 `runtime/data`、`runtime/secrets` 和必要输出；
5. 更新 `/srv/wendingtai` 的代码和依赖，构建 `dist`；
6. 重启 `wendingtai.service`；
7. 检查 `/healthz`、登录、排行榜、跨服、妖盟详情和管理员页；
8. 数据库不随代码包覆盖，迁移必须先备份再执行。

常用部署文件：

- `deploy/systemd/wendingtai.service`；
- `deploy/systemd/wendingtai-backup.service`；
- `deploy/systemd/wendingtai-backup.timer`；
- `deploy/nginx/wendingtai.conf`；
- `deploy/caddy/Caddyfile`；
- `deploy/scripts/check_health.mjs`。

Nginx 和 Caddy 只能选择一个作为 443 入口。

### 10.1 候选发布和回滚

`deploy/scripts/release.mjs` 提供无凭据命令行的候选发布流程：仅从已推送且干净的 Git 提交创建归档，先启动 SQLite 备份服务，再在候选目录执行 `npm ci && npm run build && npm prune --omit=dev`。通过后原子切换 `/srv/wendingtai/current`，重启独立 Node 服务并调用本机 `/healthz`；失败会自动恢复上一候选版本。

- 持久状态固定为 `/srv/wendingtai/runtime`，候选版本只建立符号链接，绝不覆盖数据库、输出或私密文件；
- 首次切换需先安装版本化 systemd 单元，并将所选 Nginx/Caddy 的静态根目录改为 `/srv/wendingtai/current/dist`；
- 该脚本只接受 SSH 主机、用户和非私密部署参数，要求受信任主机密钥、SSH key/agent 与非交互 sudo；
- `deploy/cloudflare/cache-rules.json` 仅用于缓存 HTML 外壳 60 秒，`/api/`、`/local-data/`、`/local-admin/`、`/healthz` 必须排除。

## 11. 当前已知约束和后续工作

1. `server/application.ts` 当前集中承载大量服务端路由，后续应按认证、公开数据、管理接口和采集任务拆分，但不能在业务迭代中无测试大规模迁移。`vite.config.ts` 只保留开发服务器与前端构建配置，生产环境运行 `dist-server/index.mjs`。
2. 九幽 SDK 新链路已完成单元和模拟 WSS 验证，尚未用负责人选定的真实 `account_id` 做一次线上窄范围复现。
3. `docs/source/API清单.md` 主要记录早期参考站接口，部分权限数量和旧路由已过期，只能作为历史参考，不能覆盖当前代码事实。
4. 根目录 `README.md` 仍保留部分早期 MVP 说明；启动命令有效，但功能边界以本文、`SYSTEM_ARCHITECTURE.md` 和当前代码为准，后续应单独精简 README。
5. 评级只能在目标跨服存在可用评级账号时取得；没有配置时前端不显示评级行。
6. 全量采集受账号风控、验证码和服务器内存限制。调整并发前先观察完整一轮 CPU、内存、swap 和失败率。
7. 图表和历史结论依赖每日数据积累；数据量不足的预测功能应保持隐藏或明确空态。
8. 排行榜、跨服和九幽页面会在客户端短时复用相同请求；跨服和九幽的公开筛选状态会写入 URL，便于分享和刷新恢复，内部采集字段不进入地址栏。
9. 高成本读取和九幽互动均有服务端 IP 限流；成员导出、跨服全集和九幽写操作还由 Nginx 在到达 Node 前限速。`deploy/scripts/loadtest.mjs` 仅允许无会话的公开 GET 基准，连接数最多 20、单轮最长 30 秒。

## 12. 最近关键提交

| 提交 | 内容 |
|---|---|
| `665f61c` | 账号库九幽失败阶段分类、版本 `0.0.7` 与生产发布 |
| `e22dabf` | WSS 断连错误分类与版本 `0.0.6` |
| `cebc928` | 九幽改为账号池 -> 渠道 SDK -> player login |
| `73d4f9d` | 管理工作台响应式侧栏和账号管理 |
| `76e6f35` | 游戏角色改名后保持会员身份并同步名称 |
| `6d928da` | 境界筛选和移动端数据视图优化 |
| `d032ed4` | 合区范围导出改用成员历史数据 |
| `d614020` | 妖盟对比图和导出范围修复 |
| `accb3ca` | 会员弹窗和个人属性双 Y 轴图 |
| `aa80d1f` | 排行榜与跨服数据加载优化 |
| `2855a33` | 高成本接口限流、Nginx 业务限速与只读压测脚本 |
| `c0b81cc` | 九幽分组成功后保留部分采集包；积分/妖力异常不再丢弃已获取分组 |

## 13. 下一位代理的启动清单

1. 先读本文、`SYSTEM_ARCHITECTURE.md`、目标模块测试和最近 Git 提交；
2. 执行 `git status --short`，不要覆盖用户未提交的改动；
3. 明确本次修改属于代码源还是本地运行数据，禁止把两者混用；
4. 不读取或输出 `runtime/secrets`、私密工作簿、Token 和服务器凭据；
5. 先证明一条最窄输入到输出链路，再扩大采集或重构范围；
6. 修改前补测试或明确现有覆盖，修改后运行定向测试、构建和必要浏览器验收；
7. 数据库修改必须提供迁移、备份和回滚办法；
8. 发布时保护服务器 `runtime/data` 和 `runtime/secrets`；
9. 完成后更新本文的状态、约束、验证结果和最近提交。

## 14. 禁止事项

- 不把密码、Token、Cookie、`app_pst` 或登录材料写入源码、文档、命令行历史和日志；
- 不提交 `runtime/data`、`runtime/outputs`、`runtime/secrets`；
- 不使用 mock 数据代替已有真实业务接口；
- 不把 MuMu 当前登录态重新设为九幽标准入口；
- 不在登录 JSON 失效时并发触发多个 SDK 登录；
- 不绕过服务端权限，只做前端隐藏；
- 不覆盖服务器数据库来完成代码部署；
- 不在未验证健康检查和核心页面前宣布部署完成。
