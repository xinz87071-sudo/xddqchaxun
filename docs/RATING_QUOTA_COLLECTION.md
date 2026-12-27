# 评级采集与名额补全（2026-11-13）

## 完成口径

评级补全要求同一妖盟同时具备当月有效成员评级与游戏采集的四档名额上限。成员评级已齐但名额缺失，仍列为待补全。无法核验时保持待核查，不按已齐处理。

四档顺序是至尊、巅峰、精锐、逍遥（`rate=4,3,2,1`）。`limit` 是配置上限，`current` 是占用人数，不能互相替代。0 上限与超额占用均有效，例如 `5/3` 不能改写成 `5/5`。四档缺项、重复档位或非法值均不补造默认值。

查询返回五类 `backfillReason`：

- `complete`：成员评级与四档名额均齐。
- `rating_missing`：仅缺成员评级。
- `quota_missing`：仅缺名额上限。
- `both_missing`：两项都缺。
- `unknown`：成员名册、来源身份、文件或数据库无法核验。

当前接口启用联合检查后，原先只看成员评级的三人容差不再使待补全妖盟变成已齐。旧任务没有名额字段时保留兼容展示，不伪造已核查结果。

## 实际采集入口

1. 管理页批量成员评级更新：`daily_update_cross_regions.py --rating-only`；“更新本月待补全”另加 `--only-pending-month`。
2. 账号卡本跨服评级采集：`collect_rating_account.py` → `collect_cross_region.py --use-existing-login --rating-update` → `direct_cross_top_unions_ws.py`。
3. 按已保存山头范围手动补评级：`collect_manual_rating_account.py` → `collect_manual_rating_backfill.py`；批量手动任务同样调用后者。

以上评级入口采集后均重新读数据库与名额证据确认完成。仅网络请求成功不能把任务标为已补全。

当既有目标集的成员评级已经齐、只有部分妖盟缺名额时，两个批量模式与单账号入口均只补名额：跨服入口复用排名响应，跳过成员详情和属性请求；手动入口复用已有妖盟详情请求，忽略响应中的成员评级。此模式不导入成员、不覆盖成员快照，也不刷新成员采集时间。

本轮不新增采集账号、探测接口或自动调度。

## 名额证据

新增公共模块 `runtime/scripts/rating_quota_collection.py`，统一提取、持久化与查询四档名额。

- 从真实排名/详情响应核对妖盟编号和源服，按来源区、妖盟、源服保留最新证据。
- 每日侧文件位于 `outputs/full_union_pool/full_union_data_YYYYMMDD_rating_quota.json`，不覆盖主池的 `full_union_data_latest.json`。
- 使用文件锁和原子替换；同时间的冲突证据保留并阻止完成判定。
- 精确身份下的新响应若没有完整名额，保存无有效配置的负证据，阻止回退到旧配置；不保存原始响应或凭证。
- 当月、非未来观测与合区失效时间均参与检查。缺少准确源服或无法读取证据时保持未知。
- 新侧文件已通过既有 `guild_quota_evidence.py` 规划器读取链回归；规划器仍自行检查更严格的物理范围连续性，管理端“已补全”不等于模型已可执行。

## 管理面板

评级覆盖页显示实际缺评级人数、缺名额妖盟、名额待核查、待补跨区和账号估算。缺名额的跨区不会被“隐藏已齐”误隐藏；摘要与明细使用同一完成口径。

明细分别展示缺评级人数、缺名额和四档真实上限。仅名额待核查时保留已知的成员评级进度，避免误报成员名册也未知。未知范围不编造账号数量。

手动补采页的 `pendingBackfillRanges` 按逐盟联合覆盖生成，与“完全缺失成员评级山头”分开。任一妖盟缺名额或待核查，其所在山头仍属于待补范围；无目标山头不混入。任务汇总展示去重后的五类妖盟数，旧任务缺分类字段时不显示虚假的 0。

## 开发阶段验证与运行边界（发布前记录）

实现位于 `C:/Users/aori/.codex/worktrees/alliance-selection-20261112/xddqchaxun`。

- 采集入口、成员评级查询、名额证据、合区失效与脚本依赖注册定向 Python 回归：164 项通过。
- 规划器相关 Python 回归：143 项通过。
- 管理端、真实 HTTP/只读 SQLite fixture、组件与客户端定向 Vitest：9 文件 153 项通过，见 `artifacts/rating-quota-20261113/final-ts.log`。
- 类型检查与前后端构建：见同目录 `final-build.log`；本轮改动文件的严格 lint 通过。全仓严格 lint 仍存在非本轮文件的既有警告。
- 1440px / 390px 离线样例截图：同目录 `desktop.png`、`mobile.png`；页面宽度没有溢出视口。样例均为测试数据，不代表真实采集成功。

离线重放：

```powershell
python -B -m unittest discover -s runtime/scripts -p test_rating_quota_collection.py
python -B -m unittest discover -s runtime/scripts -p test_daily_update_cross_regions.py
python -B -m unittest discover -s runtime/scripts -p test_collect_manual_rating_backfill.py
python -B -m unittest discover -s runtime/scripts -p test_query_rating_management.py
$env:VITEST='true'
npx vitest run server/adminRatingManagement.test.ts server/ratingManagementHttp.test.ts server/manualRatingBackfill.test.ts src/components/AdminRatingManagementPanel.test.tsx src/components/AdminManualRatingBackfillPanel.test.tsx
npm run build
node artifacts/rating-quota-20261113/capture.cjs
```

以上为开发阶段记录。当时尚未同步桌面主源码或问鼎台 5199，未重启 5199、未真实补采、未训练模型、未发布生产。截图与 fixture 验收不能替代真实任务验收。后续服务器发布范围与验收另见发布记录。

## 2026-11-13 限定服务器发布候选

评级补采与至尊线从生产基线 `f789df8` 单独集成，排除未发布的合盟规划改动和验证码提示修复。采集名额纯校验已提取到 `rating_quota_values.py`，不再依赖新版规划器。生产保留现有数据库、账号配置、采集输出；至尊线读取生产历史并生成自身派生缓存。本次发布不主动启动真实采集，不重训成长模型，也不同步或重启本地 5199。部署是否成功以发布工作区 `artifacts/release-20261113/` 的验收收据为准。

## 2026-12-27 评级区块启动器

生产历史手动评级任务验证：游戏月评接口只对账号归属服号所在的区块返回有效成员评级，跨区块请求协议成功但 `rate` 全空（`success_without_rate`）。按 `samples/mountains.json` 的起止服号顺序，以 `eid - bid + 1` 累计服号排名划分区块。2026-12-27 首次全区块实跑（3577 个目标）修正了此前对高山区块的推断：可见范围按 512 服号单位（16 个 32 服的当前区）对齐，前 7 块各 4 个单位；其后实测边界为上界 `15872, 17408, 18432, 18944, 19968, 20480, 20992`，剩余为尾部区块。当前共 15 个区块：

- 区块 1–7：每块 2048 服号（1–14336）。
- 区块 8：14337–15872；区块 9：15873–17408；区块 10：17409–18432。
- 区块 11：18433–18944（当前账号池无归属该区块的账号）；区块 12：18945–19968。
- 区块 13：19969–20480；区块 14：20481–20992。
- 区块 15：20993–21230（尾部，当前账号池无归属该区块的账号）。缺账号区块在预览列出、界面默认不勾选，不阻塞其它可运行区块。

边界山头可跨两个区块（如第 103、205、871、922、948、999、1050 山头），因此目标归属按妖盟源服 `targetServerId` 的排名判断，而不是只看目标山头号。

管理页新增「评级区块启动器」面板（`GET /local-admin/manual-rating/blocks`、`POST /local-admin/manual-rating/block-batches`、`GET /local-admin/manual-rating/block-batches/:id`）：

- 按山头对照目录生成区块目录与每块目标（只含源服属于该块的非排除妖盟）。
- 账号只取 `tokenStatus=valid` 且登录 JSON 实际可用的跨服账号，按其 `serverId` 归属区块选择；每个区块一账号。预览列出缺账号区块；界面默认只选可运行区块，显式请求缺账号区块时返回 400 并列出区块号。当前区块 11、15 无归属账号，其余 13 块均有可用账号。
- 账号登录名与玩家 ID 别名来自私密账号表；选中账号若与其它区块共用登录身份，调度器串行执行这些区块（即使并发数足够），避免同一账号并发触发账号租约冲突。山区多个账号共用同一登录身份，因此高山区块会按登录身份串行。
- `persist_quota_observations` 使用 `BEGIN IMMEDIATE`、60 秒 SQLite 等待与锁冲突重试，避免多区块并发收尾时名额已归档但数据库写入失败（如缺少该修复，需用归档侧文件回填数据库）。
- 每个区块生成独立的 `manual_rating_backfill` 目标快照与任务，唤起 `collect_manual_rating_account.py --account-id <块内账号> --ignore-account-scope`：先按私密账号表凭据刷新该账号的登录 JSON，再以 `--ignore-account-scope` 调用 `collect_manual_rating_backfill.py`，以本次区块山头范围作为该显式账号的责任范围，不修改账号保存的 `manualRatingScope`。
- 账号选择优先最近一次游戏 WSS 登录已通过的账号，其次是无 WSS 登录阶段证据的账号，最近登录失败的账号排在最后；预览会标注「最近登录失败」。登录刷新失败时，批次区块显示具体失败原因（如 HTTP 403）而不是只显示空结果。
- 批次状态与每块进度（尝试数、入库评级数、无评级数、名额/评级补全分类）在批次文件中持久化，并在读取时叠加对应区块任务的最终投影；服务重启遗留的非终态批次读取为中断失败，不会一直显示采集中。
- 启动入口沿用浏览器管理员鉴权与新增的 `manualRatingBlockStart` 限流；批次文件仅保留区块、公开账号标签与统计，不写入登录名、令牌、密码或登录材料路径。

离线验证：`test_collect_manual_rating_backfill.py` 覆盖 `--ignore-account-scope` 仅对显式账号生效且仍拒绝不可用登录；`server/manualRatingBlocks.test.ts` 覆盖 15 块边界、跨边界目标归属、账号归块与共享别名；`server/manualRatingBlockHttp.test.ts` 走真实 HTTP/应用与假采集器，验证预览、缺账号拒绝、快照按块拆分、共享登录串行、完成投影与中断恢复；`test_rating_quota_collection.py` 覆盖并发占用数据库时的名额写库等待与重试。以上均为离线测试，生产真实采集效果部署后单独验收。

### 2026-12-27 生产全区块实跑记录

- 首轮（旧 12 块划分，3577 个目标）发现高山区块（排名 18433 之后）实际是更窄的 512 服号（16 个当前区）对齐分段：旧块 10–12 中 922–948、948–999、1050 之后大量 `success_without_rate`，据此修正为 15 块；另首轮 4 并发收尾时 7 个块出现名额归档成功但 SQLite 写入失败，已加 `BEGIN IMMEDIATE` + 等待/重试并用归档侧文件回填 1328 条名额观测。
- 修正后复跑区块 10/13/14（对应排名 17409–18432、19969–20480、20481–20992）：分别达到 125/127、250/272、552/601 个“评级+名额齐全”，`successWithoutRate≈0`（块 10/13/14 均 0，仅个别连接/拒绝异常）；区块 12 的唯一归属账号（874，排名 18945–19968）刷新登录被游戏 `player/login ret=505` 拒绝，尚未采集。
- 当前采集器可用账号覆盖缺口：区块 11（18433–18944，82 个妖盟）与区块 15（20993–21230，507 个妖盟）账号池没有任何归属账号；区块 12（18945–19968，270 个妖盟）账号 874 登录被拒。三者合计 859 个目标当前无法由现有账号补全，其余 12 个区块可运行。
- 本轮实跑后生产 `member_monthly_ratings` 2026-12 行数由 116,318 增至 165,074（+48,756），`union_rating_quota_observations` 2026-12 有效名额妖盟 2,995 个。
