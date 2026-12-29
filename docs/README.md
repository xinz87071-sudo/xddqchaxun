# 问鼎台文档导航

[返回仓库首页](../README.md) · [微信小程序](../miniapp/README.md) · [系统架构](../SYSTEM_ARCHITECTURE.md) · [安全说明](../SECURITY.md)

本目录按问题提供入口。旧设计、阶段验收和发布记录保留原路径，方便追溯。涉及当前权限、计算规则或线上版本时，先核对对应代码、测试和实际发布记录。

## 查业务规则

| 问题 | 说明与实现 | 回归用例 |
| --- | --- | --- |
| 两个位面如何配成下一档合区？ | [跨服归属与合区推断](跨服归属与合区推断规则_20261001.md) · [双向配对](../server/futureMerge.ts) · [服段校验](../server/alliancePlannerScope.ts) | [位面配对](../server/futureMerge.test.ts) · [名册范围](../server/alliancePlannerScope.test.ts) |
| 模拟妖盟如何计算评级和属性均值？ | [双位面排名](../server/crossMergeSimulation.ts) · [阵容统计](../shared/mergeSimulation.ts) | [模拟妖盟测试](../server/crossMergeSimulation.test.ts) |
| 合盟规划怎样处理缺员、名额和合区日期？ | [合盟规划接入与验收](ALLIANCE_PLANNER_INTEGRATION.md) · [预检](../server/alliancePlannerReadiness.ts) · [任务队列](../server/alliancePlannerQueue.ts) | [预检](../server/alliancePlannerReadiness.test.ts) · [任务](../server/alliancePlannerJobs.test.ts) · [双端接口](../server/alliancePlannerHttp.test.ts) |
| 妖盟属性增幅、成员对比和趋势列如何计算？ | [榜单查询](../server/localRankings.ts) · [属性定义](../src/localData/attributeCatalog.ts) · [趋势列](../src/pages/attributeTrendColumns.ts) | [榜单](../server/localRankings.test.ts) · [趋势偏好](../miniapp/trendPreferences.test.ts) |
| 九幽分组、战区战力榜和下周预测从哪里来？ | [分组与榜单](../server/jiuyou.ts) · [预测说明](JIUYOU_GROUP_PREDICTION.md) · [预测计算](../src/features/jiuyouPrediction/predict.ts) | [九幽数据](../server/jiuyou.test.ts) · [预测规则](../src/features/jiuyouPrediction/predict.test.ts) |
| 实采评级、合区后失效与至尊线预测有什么区别？ | [评级与名额](RATING_QUOTA_COLLECTION.md) · [合区后评级失效](member-observed-rating-epochs.md) · [每日至尊线](SUPREME_DAILY_RESULTS.md) | [评级变化](../runtime/scripts/test_history_db_rating_merge.py) |
| 积分什么时候扣，网页和小程序如何共用？ | [积分规则](../server/personalPoints.ts) · [小程序登录与积分](../miniapp/README.md) | [个人积分](../server/personalPoints.test.ts) · [小程序规划与模拟](../miniapp/planningParity.test.ts) |

## 开发、验收与发布

- **新环境**：从[仓库首页](../README.md)确认依赖和目录。网页路由在 [src/App.tsx](../src/App.tsx)，小程序页面在 [miniapp/app.json](../miniapp/app.json)，共用的服务端入口在 [server/application.ts](../server/application.ts)。
- **本地联调**：先核对源码与本地运行副本的区别。使用 [同步工具](../deploy/scripts/syncLocalReplica.mjs) 时，先以 `--dry-run` 查看来源、目标和待复制数量。它同步网站和服务端代码，不同步小程序、业务数据库或登录资料。
- **线上发布**：按[部署与恢复交接](DEPLOYMENT_AND_RECOVERY_HANDOFF.md)核对候选提交、服务与回滚路径。健康检查只确认服务可响应，还要验收本次变更对应的页面或接口。
- **微信发布**：按[小程序说明](../miniapp/README.md)完成开发者工具编译和真机验收。若使用审核专用身份，另见[审核说明](小程序审核共享绑定码.md)。

## 历史资料

[早期项目交接](PROJECT_HANDOFF.md)、[维护手册](MAINTENANCE_HANDOFF.md)、[阶段性预检设计](ALLIANCE_PLANNER_DATA_READINESS.md)、[实施计划](plans/) 和 [设计记录](superpowers/specs/) 用于查询当时的决策。文内的提交号、权限范围、人数门槛和验收数字只代表记录时的状态。
