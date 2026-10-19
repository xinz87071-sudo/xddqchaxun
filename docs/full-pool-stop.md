# 全妖盟批量任务的停止控制

2026-10-19，代码源 `D:\桌面\xddqchaxun`。本次仅修改、测试和构建，没有同步 5199、提交、部署或停止用户正在运行的任务。

## 覆盖

- 管理页“全妖盟战力更新”：全量更新、今日未成功两种模式。
- 管理页“全妖盟成员每日更新”：全量更新、今日未成功两种模式。
- 成员评级、九幽、归墟、定时服务以及独立 CLI 不在本次新增网页停止按钮范围。

两个批量采集器申请刷新登录材料时，都会通过原公共函数进入统一登录网关；已有 JSON 的普通 WSS 认证不重新走密码登录。`no account session passed WebSocket login` 仅证明本轮没有选出 WSS 认证成功的会话，不单凭这句判断是验证码、密码或风控。

## 停止语义

1. 点击“停止战力更新”或“停止成员更新”，发送绑定 kind/jobId 的管理员 POST；不新增采集任务、不重做登录。
2. 后端只接受本服务持有子进程句柄的任务，创建该任务的 `.stop` 标记。
3. Python 约每 100ms 检查标记，取消采集主协程；SDK 同步线程收到共享 cancel_event 后，在已有检查点停止后续步骤。已发送的远端请求不能撤回。
4. 取消时尽可能执行已有清理。同步请求或本地工作可能暂时不能响应取消，因此保留停止中的状态。
5. 8 秒宽限后仍未观察到退出，升级终止**这个任务自己的进程树**。Windows 使用已持有 PID 的 `taskkill /PID ... /T /F`；Unix 使用启动时专门建立的进程组，`flock --no-fork` 避免只终止外层锁包装器。8 秒是升级计时，不是承诺任何环境下精确 8 秒内结束。
6. 观察子进程 `close`，完成最终 job 写入之后，才释放活动任务占用并公开 `stopped`。强制终止时 `forced=true`，保留 exitCode。失败或存储异常时不假装停止；可显式重试。

已经提交到 SQLite 的数据和已有文件不回滚、不删除；未提交事务不被当作已完成。强制退出时最后一次进度可能滞后，已经发出的请求也不会因为点击停止被撤销。全妖盟战力采集并非每个内存结果都立即入库，本次没有改变其落库时机。

## 状态和页面恢复

`running → stopping → stopped` 与 `success/failed` 区分。停止 POST 成功只表示请求受理，不是进程已经停止。页面持续轮询，停止中不会解锁新任务。

进入采集页会读取服务持有的活动任务，之后每 5 秒重新核对，因此刷新页面或其他管理员页面也能恢复停止入口。任务状态或停止请求遇到网络错误时，保留活动 ID 和停止入口，不把请求失败当作任务结束。活动状态未确认时暂禁新建批量任务。

服务正常关闭会请求停止并等待这些受控任务退出。服务崩溃、外部强杀或旧版本/独立 CLI 已启动的进程没有恢复为持久化控制句柄；本服务不会根据任意 job 文件/PID 猜测并终止它们。未持有任务返回 409，已停止任务重复停止返回 200。不是 SQLite 持久化队列，也没有实现任意服务器重启后的进程接管。

## 接口

- `GET /local-admin/full-pool/active`：当前受控活动任务。
- `POST /local-admin/full-union-pool/jobs/<jobId>/stop`。
- `POST /local-admin/full-member-pool/jobs/<jobId>/stop`。
- 现有对应 job GET 接口返回实际进度；活动任务同时投影控制器状态，避免 Python 的 running 快照覆盖 stopping。

所有接口在现有管理员会话、Origin/CSRF 边界内。jobId 限制安全字符和长度，停止仅绑定当前持有句柄；不接收外部 PID，不按进程名批量终止。

## 维护文件

- `D:\桌面\xddqchaxun\server\collectionJobControl.ts`：共享句柄、停止、升级、最终状态与生命周期。
- `D:\桌面\xddqchaxun\runtime\scripts\collection_control.py`：Python 取消标记、线程取消事件、原子 job 写入。
- 两个 full-pool collector 的 main 包装、停止参数与账号刷新事件适配。
- `D:\桌面\xddqchaxun\src\pages\AdminPage.tsx`：停止按钮、刷新恢复和轮询。

Windows HTTP 并发验收实际复现了读者短暂占用 JSON 导致 `Path.replace` 的 PermissionError，因此 job 原子替换增加了有上限的本地文件重试。只重试文件重命名，不重试游戏请求或密码登录。

新增公共取消模块后，脚本注册清单已更新；它不是另一个独立登录实现。

## 验证

```powershell
Set-Location 'D:\桌面\xddqchaxun'
python -B runtime/scripts/run_login_tests_offline.py
npx vitest run server/collectionJobControl.test.ts server/fullPoolStopHttp.test.ts server/fullPoolStopRoutes.test.ts src/pages/AdminPage.stop.test.tsx src/pages/AdminPage.test.ts src/localData/client.test.ts
npm run build
```

HTTP 验收使用真实应用、管理员 Cookie/Origin 校验、Python 子进程和 SQLite，但所有采集器/账号/根目录是临时 fixture。覆盖两种任务通过 HTTP 停止、重复停止、数据保留、进程退出后不再写数据。另有真实隔离 Node 父子进程 fixture 检查强制树终止后心跳停止；React/jsdom 点击测试覆盖两种按钮、刷新恢复与失败时保留控制。

没有真实游戏请求、ADB 操作、生产数据写入或对用户已有进程的终止。Windows 进程树已实测；Unix 进程组代码本次未在 Linux 运行机实测。
