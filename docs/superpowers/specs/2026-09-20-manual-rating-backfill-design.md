# 跨服成员评级手动补采系统设计

## 1. 目标与边界

在现有跨服采集账号池和成员评级数据链路旁新增一套管理员手动触发的“评级补采”系统。管理员为账号保存补采责任山头范围，再选择本次目标山头范围；系统只在两者交集内查询已知妖盟成员评级，将合法游戏评级写入现有历史数据库，并报告本次目标范围内完全没有取得评级的山头区间。

本功能只用于补采游戏接口返回的成员评级，不是已有的“人工给成员指定评级”功能。两者必须使用不同名称、接口和数据模型，避免管理员误操作。

以下现有链路必须保持原样：

- “更新本月未成功”和“一键更新所有”成员评级任务；
- `daily_update_cross_regions.py --rating-only`；
- 单账号“重新采集评级”；
- `ratingAccount` 的现有含义和资格判断；
- 原评级任务的接口、任务 JSON、自动调度和数据库展示规则；
- 既有人工成员评级配置及其游戏评级优先规则。

新功能不加入自动定时器，不替换每日或按月评级获取，仅由管理员手动启动。新链路故障不得阻塞或改变旧评级链路。

## 2. 术语

- **账号所在山头**：根据账号已验证的完整游戏区服号和当前山头目录推导出的山头编号与名称。
- **手动补采责任范围**：管理员为某账号保存的山头起止范围，仅决定该账号在新手动补采任务中可以负责哪些目标。
- **本次目标范围**：管理员启动一次补采任务时选择的山头起止范围。
- **已知目标妖盟**：当前妖盟目录中具有合法 `unionId`、可解析到目标山头且未被排除的妖盟。
- **目标成功**：某已知目标妖盟在本轮至少有一个账号取得成功响应，返回至少一条合法游戏评级，并完成该响应的评级持久化事务。
- **完全缺失山头**：该山头存在已知目标妖盟，但这些目标在本轮均未成功。
- **无目标山头**：当前目录在该山头没有已知目标妖盟；不算完全缺失。

## 3. 采用方案

采用独立任务方案：新建手动补采接口、任务调度器、任务结果 schema 和管理面板，复用已有账号登录材料、`201604/1604` 协议解析能力以及评级安全写库能力。

不采用给现有按月评级任务增加范围参数的方案。旧任务目前承担自动更新语义，把手动山头范围塞入旧入口会使账号责任范围、缺失统计和旧任务状态互相耦合，增加回归风险。

不采用仅支持单账号单范围的方案。该方案无法自动利用多个账号的已保存范围，也无法在整个目标范围内准确计算完全缺失山头。

## 4. 账号数据模型与持久化

### 4.1 运行账号字段

运行账号配置只增加手动补采责任范围。账号所在山头是服务端读取时的派生投影，不写回账号文件：

```ts
interface ManualRatingScope {
  minSid: number
  maxSid: number
  updatedAt: string
}

interface StoredCrossAccount {
  // 既有字段保持不变
  manualRatingScope?: ManualRatingScope | null
}

interface SafeCrossAccount {
  // 既有脱敏字段保持不变
  homeMountainSid?: number | null
  homeMountainName?: string | null
  manualRatingScope?: ManualRatingScope | null
}
```

字段含义：

- `homeMountainSid` 和 `homeMountainName` 是每次读取时根据当前目录计算的安全投影，不持久化，不作为登录凭据，不替代 `serverId` 或 `serverRange`。
- `manualRatingScope` 是管理员保存的正式手动补采责任范围。
- 范围端点包含在内，必须满足 `1 <= minSid <= maxSid <= 当前目录最大山头号`。
- 多个账号的责任范围允许重叠，不做排他校验。
- 删除账号时，范围随该账号运行配置一起删除。

### 4.2 保存位置

`manualRatingScope` 保存到现有运行账号配置 `runtime/secrets/cross_accounts.local.json`，继续由服务端统一读写和脱敏。`homeMountainSid/homeMountainName` 不保存。不得把范围写入源码、Git 跟踪文件或浏览器本地存储。

私密 CSV/XLSX 仍只承载账号凭据及其既有字段。本次不扩展私密表格列，避免普通范围设置触发凭据表同步、覆盖或编码风险。

公开管理接口可以返回派生山头和补采范围这些安全字段，但不得返回密码、Token、Cookie、登录 JSON 路径或完整登录材料。

### 4.3 旧账号迁移规则

- 旧账号没有 `manualRatingScope` 时，显示“未配置手动补评级范围”。
- 未配置范围的账号不参与新手动补采任务。
- 未配置范围不影响该账号参与任何原有评级或跨服采集任务。
- 不根据账号所在山头自动猜测责任范围。
- 保存范围后才参与新任务；清除范围后仅退出新任务。

## 5. 账号所在山头解析

优先使用已验证的完整 `serverId`，再结合当前可信山头目录解析所属山头。实现必须兼容六位和七位完整服号，禁止无条件截取前六位。

解析顺序：

1. 使用账号运行配置中已验证的完整 `serverId`；
2. 在当前山头目录的可信服号区间中查找唯一命中项；
3. 唯一命中时仅投影 `homeMountainSid/homeMountainName`；
4. 无命中或多重命中时返回未知，不猜测山头。

`regionId`、跨服名称和 `serverRange` 只能作为诊断信息，不能在完整服号不明确时冒充账号所在山头。

山头目录变化后，服务端读取账号列表时按当前目录重新计算显示值，不存在旧显示值压过当前可信目录的问题。管理员保存的 `manualRatingScope` 不因目录名称变化自动改写，只在范围超过当前最大山头号时拒绝新任务并提示重新配置。

## 6. 管理界面

### 6.1 账号列表

在“跨服采集账号管理”中，每张账号卡片增加：

```text
所在山头：001 蓬莱山
手动补评级范围：001–032 山头
```

无法唯一解析账号山头时显示：

```text
所在山头：未知
```

未配置范围时显示：

```text
手动补评级范围：未配置
```

账号卡片提供“设置补采范围”操作，复用现有山头范围选择组件。保存、清除范围是独立操作，不修改 `topN`、`ratingAccount` 或账号登录材料。

账号列表增加“所在山头范围”筛选。筛选仅影响页面上显示哪些账号，不触发采集，也不批量改变责任范围。

### 6.2 独立手动补采面板

保留现有“成员评级更新”板块及两个按钮。在其下方新增标题明确的“手动补采游戏评级”板块，避免与已有“人工成员评级”混淆。

面板包含：

- 本次目标起始山头和结束山头；
- 当前目标范围内可参与账号数量；
- 未配置范围的账号数量，仅作提示；
- 当前无人负责的山头区间预览；
- “开始手动补评级”按钮；
- 运行中的目标、账号和完成进度；
- 完成后的成功目标数、失败目标数和完全缺失山头区间；
- 可展开的账号尝试诊断表。

页面不显示“部分缺失”分类。单妖盟失败、部分成员无 `rate` 等细节只放在诊断表中。

## 7. 独立 API

### 7.1 保存账号补采范围

```text
POST /local-admin/cross-accounts/:accountId/manual-rating-scope
{
  "minSid": 1,
  "maxSid": 64
}
```

成功返回脱敏账号和账号列表。清除范围使用同一路径：

```text
DELETE /local-admin/cross-accounts/:accountId/manual-rating-scope
```

### 7.2 读取补采覆盖概览

```text
GET /local-admin/manual-rating/coverage?minSid=1&maxSid=200
```

返回：

- 目标范围；
- 当前可参与账号及其安全标识；
- 有账号责任覆盖的山头区间；
- 无账号责任覆盖的山头区间；
- 无已知目标的山头区间。

覆盖概览不代表游戏接口可达，也不能作为采集成功证据。

### 7.3 启动和读取任务

```text
POST /local-admin/manual-rating/jobs
{
  "minSid": 1,
  "maxSid": 200
}
```

```text
GET /local-admin/manual-rating/jobs/:jobId
```

所有接口仅允许管理员访问，并沿用现有 CSRF、Origin 和管理操作审计策略。

原评级接口保持不变：

```text
POST /local-admin/rating-accounts/monthly-update
GET  /local-admin/rating-update/jobs/:jobId
POST /local-admin/cross-accounts/:accountId/rating-collection
```

### 7.4 任务产物与长期状态

新任务使用独立目录，不混入旧评级任务文件：

```text
runtime/outputs/manual_rating_backfill/<jobId>/job.json
runtime/outputs/manual_rating_backfill/<jobId>/target_snapshot.json
runtime/outputs/manual_rating_backfill/<jobId>/attempts.jsonl
runtime/data/manual_rating_backfill_state.json
```

- `job.json` 保存任务阶段、去重统计、快照摘要和最终区间。
- `target_snapshot.json` 保存本轮冻结的目标妖盟 ID、目标 `regionId`、所属山头、生成时间、目录摘要和排除集合摘要。
- `attempts.jsonl` 仅追加脱敏尝试记录，使用 `(jobId, attemptSequence)` 唯一标识。
- `manual_rating_backfill_state.json` 保存每个山头最近一次已完整汇总的手动任务结果，供管理页长期展示当前完全缺失范围。

所有 JSON 状态更新使用“同目录临时文件、刷新完成、原子替换”，并使用 schema 版本。任务产物不得保存登录材料路径、凭据或原始私密响应。任务 API 只返回白名单字段，不直接暴露磁盘路径。

目标快照至少包含：

```text
schemaVersion
jobId
generatedAt
catalogDigest
exclusionDigest
requestedMinSid
requestedMaxSid
targets[]: { targetSid, targetRegionId, targetUnionId, targetServerId, unionName }
sha256
```

`job.json` 保存快照相对标识和 SHA-256。任务恢复、汇总和审计都先校验摘要；运行中目录变化不得重建本轮目标分母。

## 8. 调度流程

1. 管理员提交本次 `minSid/maxSid`。
2. 服务端读取山头目录、已知目标妖盟和脱敏运行账号配置。
3. 校验目标范围，冻结本轮目标快照；运行中目录变化不改变本轮分母。
4. 仅选择同时满足以下条件的账号：
   - 已保存 `manualRatingScope`；
   - 责任范围与本次目标范围有交集；
   - 是现有评级账号；
   - `ratingAccount === true`；
   - `tokenStatus === 'valid'`；
   - `loginMaterialPath` 非空且任务执行时文件真实存在，文件内包含 `ret=0` 的 `playerId`、`token` 和 `wsAddress`。
5. 对每个账号计算：`本次目标范围 ∩ 账号责任范围`。
6. 将交集中的已知目标妖盟分配给该账号。重叠范围不去除其他账号对同一目标的尝试。
7. 每次尝试使用现有 `201604/1604` 请求与响应解析能力，保存脱敏诊断。
8. 任意一次合法成功立即合并到目标结果并安全写库；后续失败不能推翻成功。
9. 所有计划尝试结束后，按冻结的目标快照计算目标成功、目标失败和完全缺失山头。
10. 原子更新任务 JSON 为最终状态；不修改旧评级任务 JSON。

旧页面目前允许仅有缓存 Token 的账号被视作“评级可展示”，但 `201604` 实际建立 WSS 还需要 `wsAddress`；因此新手动补采以完整有效登录 JSON 为执行资格，不能拿仅有 Token 的账号冒充可执行账号。这个更严格的条件仅用于新任务，不修改旧页面、旧月度评级或单账号评级链路。启动后的文件缺失、无法读取或内容无效统一记为 `login_unavailable`。

手动补采任务继续遵守现有采集互斥约束：九幽、全妖盟、全成员或旧评级写任务运行时不得并发启动，避免共用登录材料、数据库和上游限流状态互相干扰。服务端新增 `activeManualRatingJobId`，启动新任务时检查全部旧活动任务；所有旧任务启动函数也增加对该活动 ID 的反向检查。这个改动只增加并发保护，不改变旧任务在无手动任务时的行为。子进程 `exit/error` 两条路径都必须释放活动 ID，并在没有最终任务文件时落一个 `failed` 结果。

## 9. 协议结果与写库规则

每个账号对每个目标的尝试至少保存以下脱敏字段：

```text
accountId
accountLabel
homeMountainSid
responsibilityMinSid
responsibilityMaxSid
targetSid
targetRegionId
targetUnionId
requestId = 201604
responseId = 1604
ret
memberCount
validRateCount
startedAt
finishedAt
status
errorCategory
message
```

不得记录账号密码、Token、Cookie、Authorization、完整登录 JSON 或原始私密响应。

只有同时满足以下条件的记录才能写入评级：

- 协议响应成功；
- 成员能够与现有成员身份稳定匹配；
- `rate` 是整数 `0` 至 `4`。

空评级、非法评级、拒绝、疑似限流、超时、协议错误和登录失效不能清除或覆盖数据库已有有效评级。

采集工作单元只产生尝试结果，不直接并发写数据库。任务聚合器是唯一评级写入者，并按单调递增的 `attemptSequence` 串行处理完成事件。每个合法成功响应在单个目标妖盟事务内只补丁更新成员 `rate`，不得用缺失字段覆盖其他成员属性。

重叠账号对同一成员返回多份合法评级时，本轮选择排序键 `(finishedAt, attemptSequence)` 最大的合法成功值作为当前值；时间相同时由唯一的 `attemptSequence` 保证稳定顺序。每条尝试以 `(jobId, attemptSequence)` 幂等，重复回放不再次计数。数据库写入失败只把该尝试的持久化阶段标为失败，不伪造目标成功；已经提交的其他目标事务保留。任务成功计数仍按唯一目标妖盟去重。

本轮是否成功必须来自本轮请求，不能因为数据库中存在历史评级就把目标记为本轮成功。页面展示的最近有效评级和本轮补采成功状态是两个不同概念。

## 10. 完全缺失算法

对本次冻结目标范围内的每个山头：

1. 取得该山头的已知目标妖盟集合；
2. 集合为空：标记“无目标”，不计入缺失；
3. 集合中至少一个目标本轮成功：该山头不缺失；
4. 集合中没有任何目标本轮成功：该山头完全缺失。

连续完全缺失山头合并成闭区间：

```text
129–149 山头：完全缺失
210 山头：完全缺失
```

页面不产生“部分缺失”区间。某山头内其他失败目标仍可在任务诊断中查看，但不会改变山头级展示分类。

长期“当前评级完全缺失范围”使用最近一次覆盖该山头且完成汇总的手动补采任务结果计算，并显示结果时间。不同目标范围的任务不得简单用整份最新任务覆盖全局状态；服务端原子更新 `runtime/data/manual_rating_backfill_state.json` 中对应山头，未包含在本轮范围内的山头保持不变。

长期状态 schema 为：

```text
schemaVersion: 1
updatedAt
mountains: {
  "129": {
    sid: 129
    status: "complete_missing" | "has_success" | "no_target"
    jobId
    checkedAt
    targetUnionCount
    successUnionCount
    targetSnapshotSha256
  }
}
```

只有到达 `summarizing` 并成功完成目标快照汇总的 `completed` 或 `completed_with_failures` 任务可以更新长期状态。`failed`、启动失败或中断任务不更新长期状态。若两次任务范围重叠，以 `checkedAt` 较新的山头结果替换；时间相同则使用任务 ID 的稳定字典序决胜。无近期手动任务证据的山头显示“尚未手动核查”，不能冒充完全缺失。任务原始产物按现有运行产物保留策略清理，长期山头状态不随任务产物清理而丢失。

## 11. 任务状态模型

任务使用独立类型：

```text
type: manual-rating-backfill
status: pending | running | completed | completed_with_failures | failed
phase: planning | collecting | persisting | summarizing
```

核心统计按唯一对象计数：

```text
targetMountainTotal
targetUnionTotal
targetUnionCompleted
targetUnionSuccess
targetUnionFailed
attemptTotal
attemptCompleted
validMemberRatingCount
persistedMemberRatingCount
completeMissingMountainRanges
noTargetMountainRanges
unassignedMountainRanges
```

`attemptTotal` 可以大于 `targetUnionTotal`，因为责任范围允许重叠。UI 必须明确区分“目标妖盟数”和“账号尝试数”。

进程异常退出时，服务端或采集器必须将任务落为 `failed`，保留已完成尝试和已安全写入的数据；不能永远停留在 `running`。重新运行会创建新任务，不复用旧任务 ID。

## 12. 错误分类

第一版仅按已观测事实分类：

```text
success               协议成功且至少一条合法评级
success_without_rate  协议成功但没有合法评级
server_rejected       服务端返回明确拒绝码
suspected_rate_limit  观测到疑似限流响应
login_unavailable     登录材料不可用
timeout               请求超时
protocol_error        响应无法按预期协议解析
unknown_error         其他未知错误
```

`ret=36` 只记录为服务端拒绝观测，不能解释成“没有评级”。`ret=1654` 只记录为疑似限流，未验证前不能作为固定业务语义。未知返回必须保留原始数值和脱敏说明，不能静默归入缺失原因。

## 13. 文件与模块边界

实施时优先新增聚焦模块，避免继续扩大 `server/application.ts`：

- `server/manualRatingBackfill.ts`：参数校验、覆盖计算、任务投影和完全缺失区间；
- `runtime/scripts/collect_manual_rating_backfill.py`：账号—目标调度、协议请求、任务进度和写库编排；
- 复用 `direct_cross_top_unions_ws.py` 中已验证的 `201604/1604` 编解码能力；
- 复用 `history_db.py` 的评级持久化能力，必要时提取一个只接受合法评级的公共函数；
- `src/components/AdminGuildAccountPanel.tsx`：账号山头、筛选和范围编辑；
- 新建 `src/components/AdminManualRatingBackfillPanel.tsx`：独立任务 UI；
- `src/localData/client.ts` 和 `src/localData/types.ts`：独立安全接口类型；
- `server/application.ts` 只负责鉴权、路由和任务进程生命周期接线。

旧的 `startRatingMonthlyUpdateJob()`、旧路由和旧前端事件处理不重构、不重命名。

## 14. 测试策略

### 14.1 纯逻辑单元测试

- 六位、七位完整服号解析为唯一山头；
- 无命中和多重命中保持未知；
- 责任范围与目标范围交集；
- 重叠账号产生重复尝试但唯一目标只计一次；
- 任一成功覆盖其他失败；
- 无目标山头不计缺失；
- 只有完全失败山头进入完全缺失；
- 连续山头正确合并为区间；
- 不产生“部分缺失”输出。

### 14.2 服务端测试

- 仅管理员可保存、清除范围和启动任务；
- 范围越界、反向、非整数时拒绝；
- 安全响应不泄露凭据或登录路径；
- 未配置范围的账号只被新任务跳过；
- 旧评级三个接口的请求和响应保持兼容；
- 并发采集互斥；
- 子进程启动失败和异常退出正确落任务状态。

### 14.3 采集器与数据库测试

- 使用脱敏 fixture 验证 `201604/1604` 成功、拒绝、限流、超时和无评级；
- 只写入 `rate=0..4`；
- 失败响应不清除现有评级；
- 重叠账号冲突按本轮最后合法成功合并；
- 历史评级不能伪造本轮成功；
- 重跑新任务保持数据库幂等。

### 14.4 前端测试

- 账号卡片正确显示所在山头和补采范围；
- 未知山头和未配置范围文案；
- 山头筛选只影响可见账号；
- 范围编辑保存和清除；
- 独立手动补采面板不改变旧评级按钮；
- 显示目标数和尝试数，不把重复尝试当多个目标；
- 只显示完全缺失区间。

### 14.5 回归与验收

- 旧评级相关测试原样通过；
- TypeScript、Python focused tests、完整前端测试、构建和 `git diff --check` 通过；
- 使用脱敏模拟账号和目标做端到端任务回放；
- 本地 5199 验收时不得覆盖 `runtime/data`、`runtime/outputs`、`runtime/secrets`、`runtime/backups` 或 `runtime/logs`；
- 真实游戏接口只在用户另行确认后做小范围、单变量冒烟，不在设计或单元测试阶段启动全量采集。

## 15. 发布与回滚

实现完成后先同步本地 5199 验收。未经用户明确要求，不推送 Git 或部署生产。

正式发布时：

1. 仅提交源码、测试、设计和计划，不提交运行账号、任务产物或数据库；
2. 发布前备份运行账号配置和历史数据库；
3. 发布后核对服务器提交号、服务状态、定时器和公共健康接口；
4. 确认旧评级按钮和旧自动任务仍可启动；
5. 用受控目标范围验证一个手动补采任务；
6. 如新功能异常，可隐藏新面板并停止新任务入口，旧评级链路无需回滚。

## 16. 验收标准

- 现有评级获取、自动更新和单账号评级采集没有行为变化；
- 每个账号可以显示唯一可验证的所在山头；无法验证时明确显示未知；
- 管理员可以保存或清除每个账号的手动补采责任范围，刷新和重启后不丢失；
- 账号所在山头筛选可用，且不修改任何范围；
- 管理员可以选择目标山头范围并启动独立手动补评级任务；
- 账号只处理其责任范围与任务范围的交集；范围重叠允许重复尝试；
- 任一账号成功即可使目标成功，失败不能覆盖已有合法评级；
- 页面只汇总完全缺失山头，不显示部分缺失；
- 无目标山头不算缺失，无本轮证据不冒充成功；
- 所有管理响应和任务产物均不泄露凭据或完整登录材料。
