# 每日采集：WSS 无响应的受限会话恢复

## 修复背景

2026-10-18 和 2026-10-19 的生产每日任务正常触发，但既有登录材料对应的 WSS 登录大面积返回 `wss_login/no_response`。原逻辑只有明确的 WSS 登录 `ret=30` 才调用 SDK / player-login 刷新，因此没有恢复机会。`no_response` 是未知状态，不等同于已确认会话过期、密码错误或风控；本修复扩展的是恢复策略，不改变诊断含义。

离线 fixture 只能验证恢复控制流，不能代替线上恢复验收；具体发布状态以对应提交、线上脚本与验收记录为准，不能因为本地测试通过就宣称采集已经恢复。

## 新控制流

### 2026-10-19 后续：缺失材料的首次获取与暂停可见性

- 两个每日 collector 在自动刷新开启时，也会接纳“没有/损坏 JSON，但存在唯一、未停用、非空已保存凭据”的账号。它们以本地 `LoginMaterialUnavailable` 标记进入网关，不先尝试空 Token 的 WSS。
- 初次取材料使用与 no-response fallback 相同的跨进程租约、每账号每天一次和全池日级预算；验证码、明确限制和连续失败仍会停止，不清空保护状态。`--no-auto-refresh` 不启动这个流程。
- 区服相同不是账号相同。旧材料目录兜底必须精确匹配已保存 playerId，不再借用同跨服另一账号最新 JSON；明确材料的 playerId 也会核对。
- 获取成功后仍须真实 WSS `ret=0` 才能进入采集；后续成员阶段读取刚写回的材料，不需要人工预先点击刷新。
- 最终失败作业保留 `validation.automaticRefreshPause` 等诊断，消息明确显示 `recovery_budget_blocked` 等暂停原因，不只留下泛化的“没有可用 WSS 会话”。
- 新增 `--account-id` 精确限制两个 collector 的账号范围，用于单账号生产验收；找不到目标就失败，不自动回退到其他账号。

2026-10-19 的生产只读审计发现：79 个运行账号中 16 个没有显式可读材料，且当日恢复状态为 `stop=blocked`。管理员页手动刷新不受这一自动恢复预算约束，因此“手动刷新后能采集”不能证明后台已自动刷新。此次只在管理员明确允许后，备份并解除旧全池暂停，保留所有计数及验证码 gate，并限制为原授权账号做一次真实链路验收；具体线上结果另存部署验收记录。

```text
使用已有 JSON 验证 WSS
  ├─ ret=0：接纳真实认证会话
  ├─ 明确 WSS ret=30：按既有显式过期流程，受限串行刷新
  ├─ typed wss_login/no_response：原 JSON 再重连一次
  │    ├─ ret=0：接纳会话，不调用 SDK
  │    ├─ 明确 WSS ret=30：按显式过期流程
  │    ├─ 再次 typed wss_login/no_response：申请当日 fallback 配额
  │    │    ├─ 配额允许：串行刷新 JSON，并执行一次真实 WSS 验证
  │    │    │    ├─ ret=0：恢复成功；后续阶段可复用新材料
  │    │    │    └─ 失败：保留该失败诊断，不递归刷新
  │    │    └─ 配额/熔断/锁/状态异常：明确记录原因，不调用 SDK
  │    └─ 其他错误：失败，不触发 fallback
  └─ 连接、网络、无效响应、一般拒绝、业务 ret=30：不直接触发 SDK 刷新
```

应用层 WSS 登录和业务请求严格区分。业务请求超时可能按原有逻辑重连，但只有重连后的 WSS 登录符合上述条件，才能进入会话恢复。共享的底层 `open_session()` 仍是单次认证，取得新 JSON 后不会递归进入恢复流程。

## 跨进程预算和停止条件

所有全盟、成员、小世界/神脊补采和三轮 pending 子进程共享：

```text
${XDDQ_RUNTIME_ROOT}/locks/session-recovery.json
```

- 按北京时间日历日计数；旧日有效状态到次日重置。
- 新增 no-response fallback 每账号每天最多一次，全池每天最多 24 次。
- 连续两次 fallback 恢复失败，当天停止继续 fallback；成功会清零连续失败数。
- 验证码或风控会持久化为当天全池自动刷新停止；密码/凭据错误只阻断该账号。
- 显式 WSS `ret=30` 保留既有每进程每账号尝试上限，不消耗 no-response fallback 配额；仍受验证码/风控全池停止和账号停止约束。
- 进程间独占租约覆盖配额预留、SDK 刷新和新 JSON WSS 验证，不能仅锁住计数而并发执行刷新。
- 配额在刷新副作用发生前预留；中断不退回本次配额，避免重启绕过限制。
- 状态损坏、读写失败或锁冲突时 fail-closed：不擅自清空状态后继续刷新。

状态文件只保存 schema、北京日期、计数、固定停止标记和账号身份散列，不保存密码、Token、登录 JSON、原始账号名或登录材料路径。它属于 runtime，不进入发布归档，不由本地测试或发布复制覆盖。不要通过手动删除生产状态文件来反复重试。

预算限制的是 SDK/HTTP 刷新，不是所有 WSS 握手。定时脚本实际有九次 collector 调用（全盟、全成员、缺等级补采和三轮各自的全盟/成员）；每个有工作的阶段仍可能对无响应的已有 JSON 做初次校验和一次重连。因此全池持续无响应时握手等待会增加，但不会据此在九个进程中反复刷新账号。

## 代码范围

- `runtime/scripts/collect_full_union_pool.py`：重复 no-response 类型、一次原材料重连、pool selection、RefreshCoordinator 和全盟运行中重连。
- `runtime/scripts/collect_full_member_pool.py`：成员重连复用同一恢复策略。
- `runtime/scripts/session_recovery_budget.py`：跨进程租约、日级预算和熔断。
- `runtime/scripts/test_session_recovery_budget.py`：预算、互斥、日期及 fail-closed 测试。
- `runtime/scripts/test_daily_session_recovery_flow.py`：临时账号目录与 JSON、模拟 WSS 的完整恢复及后续阶段复用验证。
- 现有 pool/member 回归测试：保留过期、未知、业务错误、禁用自动刷新等边界。

## 离线验证

从代码源根目录执行；测试器阻止外部网络、外部进程和真实 runtime 私密数据访问：

```powershell
python runtime/scripts/run_login_tests_offline.py test_session_recovery_budget test_daily_session_recovery_flow test_game_ws_session test_collect_full_union_pool test_collect_full_member_pool_session test_pending_today_updates test_collect_full_member_pool_rating test_login_diagnostics
```

验证重点不是把未知错误改成“过期”，而是：原 JSON 恢复不需要 SDK；重复无响应仅有限刷新；取得 HTTP JSON 不等于 WSS 通过；刷新失败不递归；后续 collector 新建 coordinator 也不能绕过日级预算。

## 生产验收

1. 先在既有授权账号上受控执行单账号获取新 JSON 和 WSS 登录验证，记录明确阶段结果，不批量重试。
2. 新材料可恢复时，再按正常提交、测试、推送和用户确认流程部署补丁，保留生产 runtime。
3. 检查线上 commit 与实际 served scripts，然后验证单账号的 `wss_login=passed, code=0`，以及目标采集数据的当天 SQLite 记录。
4. 若新材料依旧 `no_response`，不声称修复已恢复采集；保持熔断，补充无敏感值的帧数量、消息 ID 等证据，继续定位底层响应问题。

网站 health、刷新 HTTP 成功、产物时间戳变化都不能替代真实 WSS 认证和当天目标数据入库验收。
