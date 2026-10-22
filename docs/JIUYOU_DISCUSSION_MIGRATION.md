# 九幽讨论区数据库迁移

适用版本：讨论区与胜负预测 V4。

## 2026-10-22：结算基线来源与安全回填

Node `baselineScores()` 和 Python `_snapshot_baseline_scores()` 现在按稳定 unionId 选择紧邻的上一结果周快照；小组编号每周会重排，不再让更早的同组编号记录优先。新确认的基线内部保存 `settlementBaselineSource`（来源类型、captureId、结果周），不接受上传包提供该内部字段，也不在公共 DTO 暴露。

同一 capture、正确结果周的真实赛前观察（包括 0）保留；没有来源的旧基线若与有效上一周快照不同，使用可复核的上一周记录；缺紧邻周时不能用两周累计差冒充本周分。重复联盟、跨月份/战区/半区、未来快照均不能作为新基线证据。旧基线在没有更强证据时仅作为兼容保留，不作为安全历史回填的充分来源。

维护工具 `runtime/scripts/repair_jiuyou_baselines.py` 默认 dry-run，显式指定 `XDDQ_JIUYOU_DB`、月份和周次（2 或 3）。只回填 12 个唯一联盟、基线有有效来源、增量恰为不重复 1–12 的完整组；只修改 `finalRank`、`weeklyPoints`、`settlementBaselineScore`、`settlementBaselineSource`，保留原始累计分、战力、账号关联、审核/发布和阵营。

```sh
XDDQ_JIUYOU_DB=/srv/wendingtai/runtime/data/jiuyou.sqlite3 \
  /srv/wendingtai/venv/bin/python -B /srv/wendingtai/runtime/scripts/repair_jiuyou_baselines.py \
  --event-month 2026-10 --week-index 3
# 审查 dry-run 的 changes、skipped、planSha256 后，才可在同一数据库上 apply。
# --apply 还必须提供 --expected-plan-sha256 与新的绝对 --backup-dir。
```

Apply 在写事务内重新生成并匹配清单哈希，使用独立只读连接备份九幽 SQLite，执行 integrity_check，再定点更新；清单变化、备份失败或非派生字段变化都会回滚。普通发布的数据库备份不包含九幽库，因此不能省略这个专用备份。回填后再次 dry-run 应无变更；不完整组不强制补齐，不触发真实登录或采集。

## 变更

`SiteAuthService` 初始化 `site_auth.sqlite3` 时会幂等创建：

- `jiuyou_discussion_topics`：按九幽月份、周次、战区、半区、分组保存主题；
- `jiuyou_discussion_replies`：保存主题回复及其可空的 `parent_reply_id`，用于楼中楼；
- `jiuyou_discussion_topic_likes`：按主题与站内账号保存一次点赞；
- `jiuyou_match_predictions`：按九幽月份、周次、战区、半区、分组和站内账号保存一条胜负预测；
- 主题、回复和点赞所需的范围/主题索引。

从 V1 升级时，服务启动会幂等执行 `ALTER TABLE jiuyou_discussion_replies ADD COLUMN parent_reply_id` 并建立父回复索引。V3 同时幂等创建点赞表及其索引，不修改既有主题或回复。V4 幂等创建预测表及索引；同一账号在同一分组改选时更新原记录，不会累计多票。已有回复的父回复字段为空，保持原有一级回复顺序和内容不变。

阵营划分保存在九幽采集 JSON 中，而不是 SQLite：管理员可设置多个阵营，其中最多一个为中立阵营。中立阵营仅在公开分组中展示，服务端在生成预测候选时会排除它；少于两个非中立阵营时，服务端不会接受任何胜负预测。预测写入、改选和撤销均由服务端按比赛日北京时间 21:00 截止校验。

赛后结算不新增数据库表。管理员对已有分组点击“结算并获取结束分数”后，服务端会先将九幽采集 JSON 备份到 `runtime/backups/pre-jiuyou-settlement-*`，再只使用该记录原有的采集账号启动九幽积分榜读取；脚本将最新 `unionScore` 和当前分组排名原子合并回同一份九幽采集 JSON，绝不新建或覆盖其他分组记录。首次导入的赛后分组仅在分组周次等于结算周次、且 12 个妖盟排名完整并恰好为不重复的 1 至 12 时，才会直接写入结束排名和本周加分；更新已有同周分组时，仍要求累计分数差恰好为 1 至 12。证据不完整或异常时，保留未结算状态，可稍后再次获取。

读取历史记录时，会对已保存的同周完整 1–12 分组排名执行幂等回填；这只补齐缺失的结束排名/本周加分，不覆盖已有不一致的人工结果。

删除采用软删除，保留删除时间、操作人和管理员原因；不会改动 `xddq_history.sqlite3`、采集产物或私密目录。

## 本地迁移与验证

1. 停止本地开发服务，备份 `runtime/data/site_auth.sqlite3` 及同目录 `-wal`、`-shm` 文件到带时间戳的备份目录。
2. 启动服务或运行 `npm test -- --run server/siteAuth.test.ts`，`SiteAuthService` 会自动执行迁移。
3. 以管理员身份打开九幽管理，对已结束的记录点击“结算并获取结束分数”，确认任务完成后显示结束累计积分、结束排名和本周加分；异常积分时应只更新累计积分，不应错误结算。
4. 添加至少两个非中立阵营和可选的一个中立阵营，保存后重新审核并发布。
5. 以会员身份打开已发布分组，确认结算状态显示结束累计积分且中立阵营没有押注按钮；对非中立阵营选择、改选、取消各一次，并确认比赛日北京时间 21:00 后接口返回截止错误。
6. 发布主题、一级回复和回复中的回复；分别执行一次点赞和取消点赞，并在管理员页删除一条记录。

## 回滚

代码回滚到讨论区 V1/V2/V3 不会删除或误读新增的可空字段、点赞表或独立预测表，原有一级回复仍可显示。结算数据位于九幽采集 JSON，若需要撤销一次结算，停止服务后恢复结算前的该 JSON 备份；不要人工修改成员分数。若必须回退数据库结构：

1. 停止服务并恢复迁移前备份的 `site_auth.sqlite3`、`-wal`、`-shm`。
2. 确认备份恢复后再启动服务。

不要在运行中的数据库上直接执行 `DROP TABLE`。保留已迁移数据库时，旧版本可忽略新增字段，之后重新部署讨论区版本即可恢复楼中楼数据。
