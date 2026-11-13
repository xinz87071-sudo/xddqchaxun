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
