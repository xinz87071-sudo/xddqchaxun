# 问鼎台部署与恢复交接

最后更新：2026-09-12

适用代码源：`D:\桌面\xddqchaxun`
线上域名：`https://xddqhub.xyz`

本文件只记录可公开的部署流程、验证步骤和项目边界。它**不包含**服务器地址、SSH 用户、密码、私钥路径、Cookie、Token、账号、登录材料或其他凭据。此类材料只保存在项目负责人管理的本地私密说明中，且不得提交 Git。

## 1. 当前部署状态

| 项目 | 当前值 |
|---|---|
| Git 分支 | `main` |
| GitHub | `https://github.com/xinz87071-sudo/xddqchaxun` |
| 待发布提交 | 不在文档中写死；发布前用 `git rev-parse HEAD` 与 `git ls-remote origin refs/heads/main` 核对 |
| 线上提交 | 发布前通过已授权 SSH 与 `current` 软链接实时核对 |
| 当前生产 API 入口 | 独立 Node 进程 `dist-server/index.mjs` |
| 生产服务 | `wendingtai.service` |
| 生产应用根目录 | `/srv/wendingtai` |
| 持久运行目录 | `/srv/wendingtai/runtime` |
| 健康检查 | `https://xddqhub.xyz/healthz` |

生产环境不运行 Vite。Vite 仅用于本地开发和前端构建；生产 systemd 应运行：

```text
/usr/bin/node /srv/wendingtai/current/dist-server/index.mjs
```

## 2. 三个目录的职责

| 目录 | 职责 | 操作要求 |
|---|---|---|
| `D:\桌面\xddqchaxun` | Git 代码源与唯一提交来源 | 在此修改、测试、提交、推送 |
| `D:\桌面\问鼎台5199` | 本地运行副本，地址为 `http://127.0.0.1:5199` | 只定向同步代码；保留其运行数据 |
| `D:\桌面\xddq妖盟网页` | 九幽 WSS 分析、专项资料与原始脚本 | 不当作问鼎台代码源或部署包 |

禁止把代码源或 Git 部署包覆盖到下列目录：

```text
runtime/data
runtime/outputs
runtime/secrets
```

数据库、输出、私密工作簿、密码、Token、Cookie、`app_pst`、登录 JSON 和服务器凭据均不得读取、输出或提交。

## 3. 本地开发与验收

在代码源执行：

```powershell
cd 'D:\桌面\xddqchaxun'
git status --short
npm test -- --run
npm run lint
npm run build
```

Python 脚本按目标测试文件执行，例如：

```powershell
python runtime\scripts\test_collect_jiuyou_admin_groups.py
```

需要同步到本地运行副本时，只复制本次明确变更的代码、样式和静态资源；先在 `D:\桌面\问鼎台5199\.local-code-backups\<timestamp>` 备份同名旧文件。同步后重启本地 Vite，检查：

```text
http://127.0.0.1:5199/
http://127.0.0.1:5199/admin
```

浏览器验收至少覆盖：

```text
1440 x 1100
390 x 844
```

并检查加载、空态、错误、重试、管理员权限和移动端窄屏布局。

## 4. 候选发布前提

发布顺序固定：

```text
本地修改 -> 测试与构建 -> GitHub 推送 -> 项目负责人确认 -> 候选发布 -> 线上复测
```

发布前必须同时满足：

1. `git status --short` 没有输出；
2. 当前 `HEAD` 已推送到 `origin/main`；
3. 本机 SSH 已信任服务器主机密钥；
4. 本机 SSH key 或 `ssh-agent` 可登录部署账户；
5. 远程部署账户具备无交互 `sudo`，用于备份和重启服务；
6. 线上 `https://xddqhub.xyz/healthz` 在发布前返回 `200`。

日常更新的唯一推荐入口是项目负责人本机私密目录中的 `更新问鼎台.ps1`：它会先做 SSH、主机指纹、远端目录、磁盘和 `sudo -n` 预检，再执行测试、构建、推送、本地副本同步和候选发布。`release.mjs` 仅用于排查或高级手动发布，不要使用旧服务器地址；私密脚本中的 `-InstallService` 只在首次迁移或明确修复 systemd 时使用。

Windows 上若 `ssh-agent` 未运行，由项目负责人加载已授权的私钥。私钥文件名和路径只在私密说明中维护，不写入命令历史、Git 或聊天记录：

```powershell
Set-Service ssh-agent -StartupType Manual
Start-Service ssh-agent
ssh-add '<已授权私钥路径>'
```

加载后先执行无副作用预检：

```powershell
& 'C:\Windows\System32\OpenSSH\ssh.exe' -o BatchMode=yes '<部署账户>@<服务器>' "echo ssh-ok; sudo -n true; systemctl is-active wendingtai.service"
```

应出现：

```text
ssh-ok
active
```

如果使用私密更新脚本，先运行 `更新问鼎台.ps1 -Preflight`。该命令不推送、不构建、不同步、不启动备份、不重启服务，只检查目标和权限。

如果 SSH 返回 `Permission denied (publickey,password)`，说明当前会话没有可用部署 key。停止发布，不要在命令行中传密码或把凭据写进脚本。

## 5. 正式候选发布

发布工具：[release.mjs](../deploy/scripts/release.mjs)。它只接受非私密参数，不支持密码、Token、Cookie 或登录材料。

先做计划校验：

```powershell
cd 'D:\桌面\xddqchaxun'
node deploy\scripts\release.mjs `
  --host '<服务器>' `
  --user '<部署账户>' `
  --app-dir '/srv/wendingtai' `
  --dry-run
```

通过后执行发布：

```powershell
node deploy\scripts\release.mjs `
  --host '<服务器>' `
  --user '<部署账户>' `
  --app-dir '/srv/wendingtai'
```

首次迁移到版本化服务单元，才需要额外提供 `--install-service`。已经使用 `/srv/wendingtai/current` 与独立 Node 入口的环境，不要重复安装。

发布脚本会：

1. 从已推送的干净 Git `HEAD` 建立归档；
2. 启动 SQLite 一致性备份；
3. 在 `/srv/wendingtai/releases/release-*` 构建候选版本；
4. 执行 `npm ci`、`npm run build`、`npm prune --omit=dev`；
5. 将候选版本的 `runtime` 链接到既有 `/srv/wendingtai/runtime`；
6. 原子切换 `/srv/wendingtai/current`；
7. 重启 `wendingtai.service`；
8. 在服务器本机检查 `/healthz`；失败时自动恢复上一候选版本。

`runtime` 永远不在候选归档内，不会因代码发布被覆盖。

## 6. 发布后复测

先检查线上健康：

```powershell
Invoke-WebRequest -Uri 'https://xddqhub.xyz/healthz' -UseBasicParsing
```

必须为 `200` 且 JSON 中 `ok` 为 `true`。然后在浏览器进行以下回归：

1. 首页、登录、排行榜、搜索、跨服和一个妖盟详情页；
2. 管理员登录后打开 `/admin`；
3. 管理侧栏的妖盟管理、跨服账号池、采集任务与九幽管理；
4. 管理员账号池与评级账号筛选均显示加载、空态和筛选结果；
5. 九幽管理仅使用账号库编号或本地采集包，不在浏览器展示内部登录材料；
6. 1440 x 1100 与 390 x 844 下确认侧栏、表格和筛选控件没有遮挡或溢出。

Cloudflare 如果已缓存 HTML 外壳，发布后只清理 HTML 页面缓存；不可缓存或清理下列接口响应：

```text
/api/
/local-data/
/local-admin/
/healthz
```

## 6.1 每日全量采集定时任务

候选发布使用 `--install-service` 时会一并安装并启用
`wendingtai-daily-collection.timer`。该 timer 按 `Asia/Shanghai` 每天
北京时间 02:00 触发，`Persistent=true`，不设置随机延迟。oneshot service
先执行 `all-existing` 全妖盟战力更新，进程完全结束后再执行
`all-existing` 全妖盟成员更新，再执行一次 `--only-pending-levels`，补采当天
成功成员详情中仍缺少的小世界／神脊字段。上述阶段结束后，固定追加三轮
“更新今日未成功”：每轮先运行妖盟战力的 `--only-pending-today`，等待退出后
再运行妖盟成员的 `--only-pending-today`，不重新执行全量采集。

每个补采子阶段都会重新启动对应 collector，由其读取最新当日成功证据重新
筛选名单，而不是复用第一轮的失败名单：战力读取 latest artifact，成员读取
SQLite 中的清单、属性和等级记录。已成功项目自动跳过，缺失属性／等级的成员
仍可进入后续补采；空名单正常结束。没有成功证据的项目仍视为 pending，所以
全量阶段整体失败时补采范围可能较大。原全量阶段和三轮补采始终串行、共同
持有同一把锁，并复用原有并发和成员属性窗口配置。补采任务 ID 包含日期、
类别和轮次，便于核对执行记录。
每个后续阶段开始前检查北京时间仍为本次任务启动日，若已经跨日则停止并
返回非零状态，避免把“补今天”变成采集第二天。collector 自身已有的日期边界
及账号验证逻辑保持不变。三轮是上限，不循环补到成功。

某阶段返回非零状态时，脚本记录失败并继续后续同日、有界的阶段；只要本次
任一阶段失败，最终退出状态仍为非零。故 systemd 的失败状态不能单独说明
三轮之后仍有未成功项目，需结合管理页当天证据及各轮采集记录判断。整个
oneshot 仍受 `TimeoutStartSec=22h` 限制，跨日或超时不会保证三轮全部完成。

脚本明确使用 `/srv/wendingtai/runtime` 和环境文件中的受控并发，
不通过命令行传入账号、密码、Token 或登录材料。定时脚本与管理员手动全量
入口共享 `/srv/wendingtai/runtime/locks/daily-collection.lock` 的 `flock`，
锁由文件描述符持有，进程异常退出后会自动释放。

只读检查：

```bash
systemctl is-enabled wendingtai-daily-collection.timer
systemctl is-active wendingtai-daily-collection.timer
systemctl list-timers wendingtai-daily-collection.timer --all
systemctl status wendingtai-daily-collection.service
```

每日 service 在两次运行之间应为 `inactive`；管理员手动启动全妖盟或全成员
更新时，如果该 service 正在运行，服务端会拒绝启动以避免重叠。回滚定时任务：

```bash
sudo systemctl disable --now wendingtai-daily-collection.timer
sudo rm /etc/systemd/system/wendingtai-daily-collection.service
sudo rm /etc/systemd/system/wendingtai-daily-collection.timer
sudo systemctl daemon-reload
```

## 7. 回滚与故障处理

发布脚本在候选构建、服务重启或本机健康检查失败时会自动切回上一版本。不要手动覆盖 `runtime` 来回滚代码。

如果发布后外部检查异常：

1. 先确认 `/healthz`；
2. 通过已授权 SSH 查看 `systemctl status wendingtai.service` 和脱敏服务日志；
3. 核对 `/srv/wendingtai/current` 的目标是否是预期候选目录；
4. 按候选脚本保留的上一版本切回，并重启服务；
5. 再检查 `/healthz`、登录和管理员页；
6. 数据库恢复必须先单独备份，并同时恢复两个 SQLite 数据库；详见 [SECURITY.md](../SECURITY.md)。

不使用 `git reset --hard`、不删除 `runtime`、不把本地数据库直接覆盖服务器数据库。

## 8. 当前管理页面功能基线

当前 GitHub `main` 的管理页面基线包含以下入口：

```text
妖盟管理：妖盟采集清单、搜索、采集中/已停用筛选
跨服账号池：已有跨服/手动录入、跨服编号/服段/采集编号搜索、状态筛选
采集任务：评级账号状态筛选、全妖盟/成员/评级更新任务
九幽管理：活动分组采集、本机导出包导入、审核、发布、结算与讨论审核
```

评级账号由客户提交后直接进入运行时跨服账号池和私密跨服账号池；网页仅显示脱敏状态。管理员在“采集任务 -> 评级账号状态”中筛选后，点击“开始采集”即可启动评级采集，不再执行单独的跨服评级账号审核。赛后结算不计入九幽分组采集次数。

## 9. 下一位接手时的最短指令

把下面这一行和本文件链接一起发送：

```text
请先阅读 DEPLOYMENT_AND_RECOVERY_HANDOFF.md、PROJECT_HANDOFF.md、SYSTEM_ARCHITECTURE.md、SECURITY.md 与本次涉及模块源码/测试；先 git status --short，保留既有改动；禁止读取或输出 runtime/secrets、私密工作簿和任何凭据；按 本地修改 -> 测试构建 -> GitHub 推送 -> 用户确认 -> 候选发布 执行。
```
