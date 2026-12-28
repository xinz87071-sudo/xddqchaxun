# 本站合盟规划：阶段 A 数据预检

日期：2026-11-03（Asia/Shanghai）。这是数据预检交付，不是已可使用的合盟搜索页面。

设计：`D:/桌面/xddqchaxun/docs/local-alliance-planner-design-20261103.md`。
路线：`D:/桌面/xddqchaxun/docs/plans/2026-11-03-alliance-planner-roadmap.md`。
执行计划：`D:/桌面/xddqchaxun/docs/plans/2026-11-03-alliance-planner-data-preflight.md`。

本次代码在独立分支 `feat/alliance-preflight-20261103`，目录
`D:/桌面/xddqchaxun/.worktrees/alliance-preflight-20261103`；未合回 main、未推送、未同步 5199、未发布线上。
下列相对路径均以该隔离源码目录为工作目录；合回 main 后才能在原源码根直接执行。

## 交付和不做的事

- Python 3.12+ 标准库预检工具；没有新增安装依赖。
- 仅 `GET /local-data/alliance-planner/readiness`：会员绑定本盟，管理员可显式选目标。
- 当前仅建立数据门槛，**没有模型注册、训练、启用或规划任务**。整体 `status` 始终 `blocked`；即使 `dataState=ready`，也不能运行搜索。
- 不复制原项目计算内核、外部数据层或默认经验参数；不登录游戏、不采集、不操作成员。
- 不改原始历史库。只读连接采用 `mode=ro`、`query_only=ON` 和只读事务，不调用会迁移的 `connect_db/init_db`。
- 本阶段没有前端入口、POST jobs 或模型启用清单；这些由后续阶段单独实现。

## 运行配置

应用复用现有 `XDDQ_HISTORY_DB`、`XDDQ_RUNTIME_ROOT`、`XDDQ_OUTPUTS_ROOT`、`XDDQ_SCRIPTS_ROOT`、`XDDQ_PYTHON`、合区目录和证据路径解析。
证据根固定为配置输出根下的 `full_member_pool`；Python 脚本固定为配置脚本根的 `planner_local_data.py`。
浏览器不能提交数据库路径、证据路径、快照日期、模型参数或原始成员池。
缺少配置文件/数据库、损坏库、不支持 schema 或 Python<3.12 时返回安全的系统不可用；不切换到源码目录的小型库。
本次未读取账号密码、票据或账号存储文件。

### 库存 CLI（只读）

```powershell
Set-Location 'D:\桌面\xddqchaxun\.worktrees\alliance-preflight-20261103'
$env:PYTHONIOENCODING='utf-8'
python -B runtime/scripts/planner_local_data.py summary --db 'D:\桌面\问鼎台5199\runtime\data\xddq_history.sqlite3'
```

stdout 只有一行 `{type:"result",value:...}`，`value.reportKind="inventory-audit"`。
该命令只报库存日期、行数、评级月份及派生记录数，**不能证明某个范围 ready 或实测来源已识别**。
审计表缺失用 `null`，不把它解释为零派生记录。

`scope-audit --db <固定配置路径> --evidence-root <固定证据根>` 从 stdin 接收一个严格 JSON：
`{schemaVersion:1,operation:"scope-audit",scope:<由本站 scope builder 生成的内部范围>}`。
不要手工缩减参考池或写一个能通过的 scope。无可信目录时应报告 scope_unresolved。
参数/JSON 错误退出 2，库/查询错误退出 1，正常 blocked 报告退出 0；错误只输出安全协议码。

## 数据合同与来源证据

- 当前快照必须是北京时间当天，评级必须是同月且经过已有合区失效规则校验的真实游戏证据。
- `rate=0` 是真实云游，缺评级不是 0。保留在日历史/状态表中的 rate、人工标签和未知来源月标签不作为新游戏评级。
- 当前直接月快照只接受本站 `full-member`/`game` 来源，并复用月评级只读查询及合区门槛。对未知历史导入来源宁可弃权。
- 当月评级只在冻结可信范围的 source aliases 内按角色、妖盟关联；不借范围外评级，aliases 的评级冲突则阻塞。只有确实存在被 cutoff 排除的旧游戏评级证据才报告 rating_invalidated；有合区门槛但没有旧证据时仅报告缺失。
- 目录使用既有 union-aware 实际合区解析器；显示补齐范围不作为物理范围证明。失败/缺失目标不从已知分母删除。
- 仅能证明 `known-catalog-only`，不是游戏总量证明；同批次不可用证据不足时仍按 failed 阻塞，不静默缩减分母。
- 当前名额读 rate 4、3、2、1 的 `limit`；不是 `current`、现有人数或默认 `[2,3,5,5]`。
- 战力只接受规范的非负十进制字符串，不转换成 JS Number；报告不返回角色原始 ID、名字和个人战力。
- backfill/projection 审计键优先于“看起来相同”的实测值；两者重叠使用 backfill 优先的去重分类。
- 没有审计行不等于实测。正面证据须来自固定受保护目录的成功采集产物，并逐条匹配角色、**采集时间**、战力、源范围、妖盟和物理服。
- **已有 full-member 产物不保证含逐条 `recorded_at`。** 缺该字段时不拿文件 mtime、completedAt、summary 计数或 last_seen_at 代替，记录计入 `unprovenPoints`，当天基准不能放行；未擅自改变采集器补证。
- 普通批次的凭据记观察时间，日表可能记录稍后的落库时间。两者不一致时，仅对有起止时间的当日 compact proof 核对整盟：同一观察时刻、批次内唯一入库记录、名册人数与全部角色/服/战力匹配、在盟状态更新时间与该次入库一致。后续仅补属性改写日表时间，还需匹配独立补采批次和同一成员的属性更新时间。不能仅凭同日或相差几秒放行；不改原始时间，不接受回填或推算值。
- 预检只读取当天命名产物及 latest，最多 64 个文件、单文件解压 32 MiB、累计解压 64 MiB；超过证据预算不给隐式通过。拒绝文件符号链接越出根目录，不递归扫描其他目录。
- 成长区间只取同角色、同范围、相邻且两端均已证明实测的记录。派生端点、重叠时间、负增长不强行置零，也不跨过派生点连接两端；本阶段不拟合参数。

## 接口、安全和资源

认证前、无会员权限、非法方法/参数和限流时均不运行 SQL worker。mini token 不扩展原白名单。
会员不接受覆盖目标参数；管理员按既有目标解析后再次复核实际归属。
专用 readiness bucket 每分钟 40 次；每个应用实例只容许一个活动预检。繁忙返回 409，不排队。
stdin 64 KiB、stdout 累计 2 MiB、单行 512 KiB、stderr 64 KiB；整体服务期限 30 秒，Python 查询期限 28 秒。
断连、超时和应用 close 取消并等待自己的子进程回收，不触碰其他采集/搜索任务。stderr 不进入浏览器错误或审计。
读取前后核对 DB/WAL、目录及证据版本；合区 cache 正在刷新时只返回阻塞，不把旧展示代际包装为新快照。
公开版本是哈希，不含路径和内部版本 parts；审计只记授权目标、状态、问题码和去敏版本。

HTTP：业务 blocked 为 200；未登录 401；越权/mini 不允许 403；非法参数 400；忙/取消 409；系统不可用 503；限流 429。
已授权的未知 planner 子路由（包括 jobs）404；readiness 非 GET 为 405 和 `Allow: GET`；不会转发到外站。
错误响应是固定白名单码，不回传 SQL、异常全文、stderr、令牌或本机路径。

## 阻塞码

| 码 | 含义 |
| --- | --- |
| stale_snapshot | 所选范围缺当天完整战力/采集快照 |
| scope_unresolved | 无法唯一确认实际物理服范围 |
| pool_incomplete | 已知目录、失败目标或成员列表完成证据不足 |
| roster_mismatch | 成员缺失/重复、战力冲突、物理范围或实测来源不符 |
| rating_missing | 缺当月真实游戏评级 |
| rating_invalidated | 评级未通过既有合区后有效性门槛 |
| quota_unknown | 四档当前名额未知 |
| snapshot_changed | 读取期间源版本变化或目录代际正在刷新 |
| growth_unavailable | 本阶段没有已校验本站成长模型 |
| rating_model_unavailable | 本阶段没有已校验本站评级模型 |
| rule_profile_unverified | 本阶段尚未核验名额/结算/卡战力规则 |

`dataDay=null`、`expectedGuilds=null` 且 scope 被阻塞时，计数 0 表示本次没有确认到观测，不表示游戏空盟。
不存在/损坏数据库是系统错误，不是“空盟”或一个成功的 blocked 库存。

## 本次本机只读核查

2026-11-03 重新运行库存 CLI 得到：3,775,929 条日记录、134,385 个角色；2026-08-01 至 **2026-09-27**。
月评级只有 **2026-09 的 9,619 条**；补齐键 121,422、外推键 121,511。
该本机库不足以作为 2026-11-03 的当前规划数据，也没有 2026-11 的有效评级。
仅做库存核查，未手工构造真实 scope、未宣称任何实际范围通过检查；**线上数据库状态未核查**。
查询前后主库大小 1,148,715,008 bytes、LastWriteTimeUtc 均未变化；另有临时库 authorizer、哈希和只读拒写回归。

证据位于隔离目录的 `artifacts/alliance-planner-preflight/`，被 Git 忽略，不含个人明细：
`local-inventory.json`、`db-file-metadata.json` 及各项验证日志。

## 回归及已知基线问题

2026-11-03 最终执行结果（目标测试，不是全仓测试）：

| 验证 | 实际结果 | 隔离目录内证据 |
| --- | --- | --- |
| `python -B -m unittest discover -s runtime/scripts -p test_planner_local_data.py -v` | 26 项通过 | `artifacts/alliance-planner-preflight/python-preflight.log` |
| 阶段 A 新增 7 个 TS 文件与相邻权限/合区/进程/mini 回归 | 15 文件、100 项通过 | `artifacts/alliance-planner-preflight/typescript-regressions.log` |
| 真实 HTTP 生命周期验收 | 数据 ready 时整体 blocked；断连回收、后续槽位恢复、应用 close 回收均通过 | `artifacts/alliance-planner-preflight/http-lifecycle.log` |
| `npm run build`（含 tsc） | exit 0 | `artifacts/alliance-planner-preflight/build.log` |
| `npm run lint` | exit 0；本功能无新增 warning，其他文件仍有既存 warnings | `artifacts/alliance-planner-preflight/lint.log` |
| `git diff --check` | exit 0 | 最终差异检查 |
| 既有评级合区套件，自然系统日期 | 9 通过、1 失败；原 main 同样复现 | `artifacts/alliance-planner-preflight/rating-natural-clock.log` 与 `rating-main-natural-clock.log` |
| 同一既有套件，仅临时 mock 月时钟为 2026-10 | 10 项通过，不替代自然日期结果 | `artifacts/alliance-planner-preflight/rating-fixture-clock.log` |

上述 TS 100 项的完整命令保存在阶段 A 计划的执行记录中。HTTP 夹具的账号、数据库、原始证据和临时睡眠 worker 全在临时目录；测试结束清理，未触碰真实账号库和项目预检脚本。

在自然系统日期下，既有 `test_history_db_rating_merge.py` 的
`test_partial_fresh_zero_archives_expired_snapshot_and_restores_only_collected_member` 存在同样的原仓库失败：
夹具固定 2026-10，而生产逻辑只允许刷新当前月（本次为 2026-11）。源仓库 b073564 同样复现；本功能未改该模块和测试。
保留该失败，不将“新增测试通过”写成全仓测试全绿；可用临时 mock 月时钟确认夹具原意，但必须同时报告自然日期失败。

## 实施记录与边界

阶段 A 前 7 项提交依次为 `340f8c4`、`5ccb044`、`8c602f5`、`f91dd49`、`7765013`、`2db3bbe`、`ca60740`；任务 8 由本次阶段交接提交归档。主线程按用户选择顺序实施并自审，没有独立 worker 审阅。
任务 8 除最终守卫测试和文档外，还按失败用例修正了重复时间成长端点、当天证据预算、证据更换阻塞、白名单协议错误以及评级 alias/实际失效证据；并将派生键限制到当天、用 SQL 聚合库存，移除本功能新增 lint warning。不是仅修改测试的提交。
隔离分支保留待审，未合回 main 或推送；原源码 main 仍为阶段 A 计划提交 `b073564`。不因目标验收通过而绕过现有基线失败或自动发布。

后续：阶段 B 先核查可识别实测样本、结算前快照与历史范围，给出候选/弃权报告和缺口清单；不因本阶段数据合同可运行而自动训练、启用模型或启动采集。
