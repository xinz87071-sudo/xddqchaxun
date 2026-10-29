# 每日采集：WSS 会话恢复与并发互斥

## 当前策略（2026-10-29 源码）

取消网站采集链路自行添加的风险冷却、日级额度和连带暂停。本文描述当前源码，不代表已经提交或部署；离线测试不能替代真实登录与入库验收。

- 删除每账号每日一次、全池每日 24 次 fallback 配额。
- 删除连续两次 fallback 失败后当日熔断。
- 删除验证码/风险导致全池当日暂停，以及失败账号的进程内风险黑名单。
- 删除验证码正常账号 60 秒/全局 8 秒、风险账号 1200 秒/全局 60 秒的本地冷却。
- 九幽一个账号遇到验证码/风险时只记录该账号失败，其他进行中和排队账号继续，不再整批取消。
- 九幽手动范围任务不再因历史 tokenStatus=error 拒绝所选账号；管理员显式 disabled、缺少材料且无凭据、未知账号或错范围仍拒绝。

## 恢复控制流

```text
无可用 JSON，但有唯一、未停用、非空已保存凭据
  → 串行获取 JSON → 一次 WSS 验证
已有 JSON
  ├─ WSS ret=0：接纳真实认证会话
  ├─ 明确 WSS ret=30：串行刷新 JSON → 一次 WSS 验证
  ├─ typed wss_login/no_response：原 JSON 再重连一次
  │    ├─ ret=0：接纳，不调用 SDK
  │    ├─ 明确 ret=30 或再次 no_response：串行刷新 → 一次 WSS 验证
  │    │    ├─ ret=0：恢复成功，后续阶段可复用新材料
  │    │    └─ 失败：如实记录，不在本次刷新内递归重试
  │    └─ 其他错误：失败，不自动改作会话过期
  └─ 连接/网络/无效响应/一般拒绝/业务 ret=30：不直接触发 SDK 刷新
```

HTTP 返回 JSON、SDK 返回 proof、渠道接受票据、player/login 成功和 WSS ret=0 是不同阶段，不能互相冒充。
账号/区服绑定、原会话和票据一致性、代理一致性、管理员禁用与 --no-auto-refresh 均保留。
单任务的 max_attempts（默认每账号 2 次）、单次验证码求解和等待超时仍有界；新阶段/新任务不继承日级配额或风险停止，不增加无限循环。
显式 --account-id 只允许指定账号，找不到不借用其他账号材料。

## 跨进程互斥与旧文件

RecoveryBudget 保留原 API 名称及构造参数以兼容调用方，现在仅持有：

```text
${XDDQ_RUNTIME_ROOT}/locks/session-recovery.json.lock
```

互斥覆盖 SDK 刷新和新 JSON WSS 验证；取消时先等待正在运行的 SDK worker 结束再释放，不允许尚未结束的登录与新登录重叠。
锁冲突和锁文件 I/O 错误仍明确失败，不降级成无锁运行；风险/失败/success outcome 本身不持久化任何停止状态。
旧 session-recovery.json 完全不再读取、改写、删除；其中 blocked、次数、未来日期或损坏内容都不会阻断新任务。
验证码分支同样只使用 admission.lock，忽略并保留旧 admission.json。发布时继续保护所有 runtime，不需要删除旧 JSON。
历史任务中的 recovery_budget_* 诊断仍可显示；旧失败任务不会被改成成功，新任务不会产生旧日级配额/熔断拒绝。

## 保留的非风控停止条件

- 真实 SDK/渠道拒绝、错误密码、无效票据和身份不匹配让当前尝试失败；不伪造通过。
- 九幽连续网络/会话故障、活动周期切换、用户取消等原任务控制继续保留；它们不是风险黑名单。
- 管理员 disabled、范围不匹配、缺输入、不可用依赖和不支持的网络 profile 不绕过。
- 未接入网站的旧 tencent_captcha.ProtocolSolver 与独立 collect_zone1_jiuyou_power CLI 不在本轮网站链路修改范围；不会因名称相似误替换实际入口。

## 代码与离线验证

核心：automatic_captcha.py、session_recovery_budget.py、collect_full_union_pool.py、collect_jiuyou_all_groups.py、jiuyou_pool.py。
成员、小世界/神脊补采和 pending 子进程复用全盟恢复策略；所有网站凭据入口仍经 login_gateway → channel_login → automatic_captcha → worker。

```powershell
python runtime/scripts/run_login_tests_offline.py
python runtime/scripts/run_login_tests_offline.py test_pending_today_updates
# 此套件含一个只访问临时目录的真实子进程文件锁测试，其余调用均为 mock：
cd runtime/scripts
python -m unittest test_jiuyou_pool
```

受保护测试器阻止外部网络、浏览器/外部进程和真实私密 runtime 访问。验证旧 blocked 状态不阻止恢复、同账号跨阶段可再次尝试、超过 24 个账号可顺序执行、无冷却 sleep、真实活锁仍互斥、异常释放、九幽其他账号继续及真实失败不被改成成功。

## 线上验收边界

本地通过不等于线上生效。发布须核验服务器 commit 和实际脚本；按约定真实账号执行时，以 WSS ret=0 与目标业务数据入库为准。
无需清理生产旧风险状态，不自动批量登录或无限重试；若服务端明确拒绝，保留真实阶段、错误码和脱敏证据，不能声称客户端能取消服务端限制。

## 历史背景

2026-10-18/19 的每日任务曾大量出现 WSS no_response，原来只有明确 ret=30 才刷新；随后增加重复 no_response 的有界恢复与日级预算。
2026-10-29 排查确认，旧全池 blocked 状态会把一次验证码失败扩散到当天其他账号。当前策略删除的是这些客户端自行持久化的限制，不改变 no_response 的未知语义。
