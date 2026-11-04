# 问鼎台合盟规划修复与接入实施计划

> 执行：按已批准设计使用 executing-plans / TDD；指定 GPT-6 Luna 只读审查再次因模型不支持失败，主线程执行和自审，不换模型、不冒称独立审查。

**Goal:** 修正本站移植内核三处已复现守卫，完成受保护任务与页面，整合源码并定向同步 5199。
**Spec:** D:/桌面/xddqchaxun/docs/local-alliance-planner-design-20261103.md
**Architecture:** 既有只读 readiness → 严格参数与任务归属 → 服务端快照/显式模型策略 → 有界 Python 纯计算与独立回放。页面只展示本站数据，不提交成员池/模型参数。无已验证模型时真实任务 blocked；合成夹具仅用于测试。
**Tech Stack:** React / TypeScript / Node / stdlib Python，复用现有路由和子进程边界。

## 全局边界

- 唯一代码源 xddqchaxun，沿用 feat/alliance-preflight-20261103 worktree；原项目保留不覆盖。
- 本盟卡增长默认每30天1.5%，显式可调；不混入外部群体模型训练。
- 本站已训练成长候选仍未启用；不存在真实五档评级和规则启用证据时停算，不沿用原经验常量。
- 不外站联网、不采集、不改历史库、不发布线上、不自动重启/启动5199。
- 定向同步前备份，排除 runtime/data、runtime/config、runtime/outputs、runtime/secrets。

## 顺序与验收

- [x] 1. 纯核来源冻结与三处守卫：alliance_planner/xddq_planner，tests；先复现 readiness 绕过、非法 rate/tier、未知回放事件，再最小修复；旧纯核回归保持通过。
- [x] 2. 本站策略与 worker：planner_local_policies.py、local_alliance_planner.py；严格模型/规则输入、不继承固定评级/名额、不强迫受控成长；大整数、禁网、独立回放和结果归一化测试。
- [x] 3. 有界任务与权限：shared/alliancePlanner.ts、server/alliancePlannerJobs.ts、Runner/Routes；POST/GET/DELETE、自身任务、全局/用户1任务、取消/30秒硬超时、64KiB请求限制；绕过预检必须失败。
- [x] 4. 问鼎台页面与入口：AlliancePlannerPage、localData client、App/Layout/GuildPage；准备状态、人数/点名、1.5%控制、保护、任务、逐月结果/JSON；不可用时展示真实原因。
- [x] 5. 集成验收：Python/相关TS、类型检查、构建、lint、差异审查、桌面/移动端；区分合成链路和真实阻塞。
- [x] 6. 源码整合与5199定向同步：保留备份和hash，保护运行数据；不启动/重启，不冒称生产上线或真实规划成功。

## 2026-11-04 验收进度

- 1–4 已实现并通过目标回归；Python 纯核61项、数据/策略38项、worker11项、原包离线回归62项通过。
- 真实 application HTTP + 临时SQLite + Python worker 已覆盖 blocked → 临时合成模型 ready → 成功及独立回放；没有启用真实模型或修改真实数据库。
- 已核看1440桌面和390手机、明暗主题截图；合成夹具链路无横向溢出及pageerror，不冒称真实业务效果。
- 最终固定代码、单worker全仓回归：306文件通过，2170项通过、7项跳过，636.45秒；命令使用 `--maxWorkers=1 --testTimeout=60000 --hookTimeout=30000`，不改变生产30秒任务上限。
- 前序迭代发现并修复3项接线/换行静态测试不一致、模式参数的数组类型宽松和HTTP夹具25/50ms轮询触发真实限流。既有重型评级HTTP套件在原main单worker基线为2项通过；未弱化业务断言或生产限流。所有失败与复验日志保留。
- 构建/类型检查通过，lint退出0（仅仓库既存warnings）；新增文件和纯核本地差异已自审，原9模块来源哈希及改造后10模块的LF规范哈希已核对。
- 定向同步预览为70个文件：59个新增、11个副本与起点一致，无覆盖冲突；备份/新增/hash/保护目录/拒绝无关副本改动均用一次性Git夹具验证。
- 指定GPT-6 Luna审查返回模型不受支持（404），没有独立审查产物；由主线程逐项自审，不静默更换模型。
- 工程验收与真实模型启用分离；实际范围仍受数据、当月评级和显式批准模型的门槛保护。

## 集成期间的并行源码更新

- main从b073564推进到fc2bb39（管理员配额及账号JSON并发刷新）。已经合入隔离分支并保留全部更新，application与rateLimit自动合并后逐段审查，无冲突。
- 本功能同步清单按fc2bb39与集成版本的差异选择，仍为70个文件；不将同一时期的Nginx、管理员账号面板等其他独立文件顺带同步。
- 两个重叠文件application.ts、http/rateLimit.ts按合并后的完整源码同步，保留并行main的管理员端改动；规划自己的限流、单任务和30秒硬上限不变。
- 合并后的组合版本再次全仓通过：306文件、2175项通过、7项跳过，629.31秒；构建、lint及差异检查通过。证据为 `full-vitest-combined-main.log`、`build-combined-main.log`、`lint-combined-main.log`。此组合版本才推进运行副本同步。

## 整合与同步完成记录

- 功能提交4e3d195；并行main合入后，源码main已快进到ba58f4a。后续仅追加交付记录，不改变已验证计算代码。
- 5199定向同步70文件：新增59、覆盖前备份11，逐文件SHA-256一致。原文件备份及前后清单位于 `D:/桌面/问鼎台5199/.local-code-backups/20261104-140940-alliance-planner/`；该目录的 `manifest-after.json` 已独立校验全部目标和备份哈希。
- 初次元数据守卫发现Windows目录st_size在0/4096间波动；连续两次只读诊断差异均为653个目录的size，文件元数据变化为0。排除没有文件内容意义的目录大小后，29,374项的元数据复核前后哈希一致；保留原始诊断及零拷贝复核收据，未静默略过失败。
- 未复制runtime数据/配置/输出/secret/cache/log/backup，未迁移、采集、启用模型、发布或启动/重启5199。真实服务加载和真实规划开放仍须单独验收，不标为完成。
- worktree保留用于被忽略的测试/视觉/同步证据，不强制清理或删除任何证据。
