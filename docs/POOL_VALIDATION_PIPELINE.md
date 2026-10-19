# 账号池校验流水线与耗时展示

## 目标不变

全妖盟战力、全妖盟成员采集仍尽量准备配置的并行账号数（网站默认分别为 6、12）；不是一个账号通过就立即开始。现有 JSON 的 WSS 校验并发默认仍为 4，渠道 SDK 刷新仍串行，不增加 SDK 并发、不放宽验证码 gate 或每日恢复预算。

只有真正收到有效 `R_PLAYER_LOGIN`，且其 `ret` 为整数 0，才计为可用会话。文件存在、HTTP 成功、以前验证成功均不能替代本轮 WSS 认证。

## 去掉批次屏障

旧实现每批等待 `gather` 的所有校验结束，再逐个刷新该批失败账号；串行刷新完成之前，后面候选的现有 JSON 也无法继续校验。

新实现：

```text
有界 WSS 校验槽位（validation_concurrency）
  ├─ 完成一个即处理结果并补入下一候选
  ├─ 成功 → 持有真实 WSS session，直到交给采集器
  └─ 符合原有恢复条件的失败 → 恢复队列
                                  ↓
                         单一串行 RefreshCoordinator
                         预算/gate/SDK/WSS 规则保持不变
```

SDK 刷新进行期间，其他槽位可继续校验现有 JSON。达到账号目标后，不再派发新校验或新的 SDK 刷新；取消剩余校验并等待 socket 清理，已开始的刷新仍需完成其安全收尾。候选耗尽仍不足目标时，沿用原行为：返回已取得的部分可用池；若一个也没有，才由调用方报告无可用会话。

同一 event-loop tick 完成的结果按候选原顺序处理。只有交给调用方的 selected sessions 被保留；多余 session、取消任务返回的 session、异常路径下持有的 session 均由选择器清理。

## 关闭等待与认证超时分开

池会话的 `close_timeout` 从 3 秒改为 0.5 秒，减少放弃连接时的尾部等待。正常 `open_timeout` 和 `S_PLAYER_LOGIN` 响应等待不变；同材料两次 typed `no_response` 才允许原有受限恢复的规则也不变。

缩短关闭等待不代表认证通过，也不把 `no_response` 判为过期或风控。不要为提速把登录返回码验证改成仅判断连接建立。

## 目录写入保护

现在 WSS 诊断落盘可以与 SDK 线程工作交叠，因此自动刷新传入与 `login_diagnostics.persist_account_evidence` 相同的进程内 metadata RLock。刷新实现只在既有初读、设备上下文及最终合并写入等临界区使用它，不把锁扩展到渠道登录网络请求。最终写入重新合并当前账号目录，防止覆盖另一条账号刚写入的 WSS 诊断。

这不是新的跨进程任务队列；既有 gateway、共享采集锁和恢复预算仍承担各自原来的职责。

## 进度契约

`job.validation` 保留旧字段，并新增：

- `candidateTotal`：候选总数。
- `validationActive`、`validationPending`：当前 WSS 校验数量、尚未派发数量。
- `refreshQueued`、`refreshInFlight`、`refreshCompleted`：恢复队列/活动状态/已完成的恢复判定数。
- `elapsedSeconds`：本轮选择器已耗时。
- `estimatedRemainingSeconds`、`estimateBasis`：预计剩余时间及估算依据。
- `selectionState`：`selecting`、`ready` 或 `exhausted`。

没有新结果时最多每秒报告一次心跳。没有成功样本时 ETA 为 `null`；有成功样本后，以当前实际 ready 速率估计剩余目标耗时：

```text
ETA ≈ (target - accepted) × elapsed / accepted
```

这不是倒计时、超时保证或固定 SLA；后续账号状态不同、SDK 等待、保护策略及清理收尾都可能改变它。

`refreshAttempted` 和 `refreshCompleted` 包括预算拒绝等恢复判定，不能称作密码请求次数或成功刷新次数。前端使用“刷新判定”“已处理刷新候选”，并区分单账号额度与全池暂停。

旧任务没有 validation 或新增字段时仍可正常读取。账号池 ready 后进入采集阶段不再显示“正在检查”；停止中/已停止不继续显示过期 ETA。

## 验证边界

离线测试覆盖并发上限、串行 SDK、去除慢批屏障、达标停止派发、多余 session 清理、取消时 SDK 排空、原认证及预算规则、进度与 ETA。离线调度对照使用相同目标数和并发数，仅使用 fake sockets / fake SDK，不可当作线上耗时承诺。

线上仍须分别验证“本轮能生成 JSON 并认证成功”和“隔几分钟/跨任务再次使用是否仍有效”。一次立即重连成功，只能排除该条件下必然的一次性使用限制，不能据此推断无限 TTL。
