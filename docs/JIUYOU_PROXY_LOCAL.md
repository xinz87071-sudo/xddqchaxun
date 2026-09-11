# 九幽本地代理验证

## 当前状态

- 2026-09-11 已验证 KDL 白名单代理 HTTPS、游戏 WebSocket 登录和 209501 基础分组读取。
- 账号 cross-355 使用已有登录材料，识别为 2026-09 第 1 周，第 1 战区上半区，11 个分组。
- 未验证账号密码刷新和完整成员采集；月度协调器已实现并通过单账号实测，定时器和自动发布未启用。
- 第一次节点在 HTTPS 预检时断开，没有发送游戏登录；换节点后完成受控验证。

## 环境

代码源为 `D:\桌面\xddqchaxun`，本地网站运行目录为 `D:\桌面\问鼎台5199`。
使用独立环境 `.venv-jiuyou-proxy\Scripts\python.exe`，系统 Python 保持不变。
依赖使用项目 `requirements.txt`，WebSocket 代理要求 websockets >= 15。

提取链接优先从当前进程环境变量 `WENDINGTAI_KDL_API_URL` 读取；没有环境变量时，
从本机私密文件 `runtime/secrets/jiuyou_proxy_api.url` 读取。
该文件被 Git 忽略，不会进入代码源、运行副本同步清单或 JSON 包。
不要把链接放在命令参数、源码或日志中。每次任务只提取一个代理，不自动更换代理或回落直连。
白名单必须包含运行机器的实际出口。

## 单账号识别

如果还没有固定配置，可以在 PowerShell 中通过隐藏输入写入本机私密文件：

```powershell
$secret = Read-Host 'KDL 提取 API 链接' -AsSecureString
$url = [System.Net.NetworkCredential]::new('', $secret).Password
[System.IO.Directory]::CreateDirectory('D:\桌面\问鼎台5199\runtime\secrets') | Out-Null
[System.IO.File]::WriteAllText(
  'D:\桌面\问鼎台5199\runtime\secrets\jiuyou_proxy_api.url',
  $url.Trim(),
  [System.Text.UTF8Encoding]::new($false)
)
```

以后从协调器启动时不需要再输入链接；临时环境变量仍然可以覆盖私密文件。

使用你已有的登录 JSON，替换下面的路径；输出文件必须尚不存在：

```powershell
.\.venv-jiuyou-proxy\Scripts\python.exe runtime/scripts/jiuyou_proxy_runner.py `
  --login-json '实际的登录JSON路径' `
  --mode discover `
  --output 'runtime/outputs/jiuyou_proxy_smoke/discovery-new.json'
```

默认 `discover` 只读取基础分组，不采集妖盟成员，不写网站数据库。
输出包含活动月份、周次、战区、半区、分组数量、gameTypes；不含 token 或代理密钥。
识别来自当次实际分组，不会按山头推测，也不会把不同战区混合为一个结果。

## 后续完整采集

将 `--mode discover` 改为 `--mode collect`，输出为网站兼容的本地导入包。
此入口已接线、尚未做真实完整采集验收。积分榜或成员请求失败即停止，不自动重连账号。
生成文件不代表已导入数据库，仍需走现有导入、审核、发布流程。

`--account-id` 可代替 `--login-json` 使用现有账号刷新链路；需要正确的
`XDDQ_RUNTIME_ROOT`、账号库和私密配置。此模式未做真实登录验证，不应直接全量运行。

结束后清理环境变量：

```powershell
Remove-Item Env:WENDINGTAI_KDL_API_URL
```

## 失败处理

失败输出仅包含阶段、错误类型和分类，不打印原始响应、API 链接或游戏 token。
`proxy_extract` / `proxy_https` 失败说明尚未进入游戏连接。
`game_discovery` 失败需要区分会话失效、网络错误、账号风控；不要连续换 IP 登录。
当前账号库的 valid 标签不是实时游戏会话有效性的保证。

## 共享账号池扩展

入口：`runtime/scripts/jiuyou_pool.py`。
默认账号池：`D:/桌面/问鼎台5199/runtime/secrets/cross_accounts.private.csv`。
不会复制密码到九幽覆盖表。CSV 通过结构化解析读取，空行跳过，重复或缺失 account_id 拒绝执行。
`discover` / `collect` 默认只使用 `valid` 且登录材料文件存在的账号。
`auto` 使用账号密码刷新链路；历史 `error` 账号也会纳入，用新代理重新尝试一次。
`disabled` 和没有账号密码的空行始终跳过，不会被自动解禁。
账号池有效标记不是实时会话有效性证明。

2026-09-11 默认材料模式只读预览：654 行，25 行可复用材料，31 行错误或禁用，598 行缺材料；
`auto` 的刷新模式按账号密码重新计算可用数。
同日通过新协调器实测 cross-355，当月归属已落盘，重复识别计划为空；共享 CSV 哈希未变化。

所有命令默认预览，不提取 IP、不登录。只有加 `--execute` 才执行。

```powershell
# 预览当月尚未识别的账号
.\.venv-jiuyou-proxy\Scripts\python.exe runtime/scripts/jiuyou_pool.py plan

# 统一入口预览：先划分账号；全部成功后才会显示 collect 阶段
# auto 会按账号密码刷新，因此也会包含历史 error 账号
.\.venv-jiuyou-proxy\Scripts\python.exe runtime/scripts/jiuyou_pool.py auto --limit 3

# 单账号月度识别验收，不要直接从全量开始
.\.venv-jiuyou-proxy\Scripts\python.exe runtime/scripts/jiuyou_pool.py discover --account-id cross-355 --limit 1 --execute

# 按当月已识别的每个战区/半区选一个主账号，先预览
.\.venv-jiuyou-proxy\Scripts\python.exe runtime/scripts/jiuyou_pool.py collect

# 定时入口预览，配置未启用时不执行任何任务
.\.venv-jiuyou-proxy\Scripts\python.exe runtime/scripts/jiuyou_pool.py tick
```

识别成功的账号当月跳过，换月自动使用新的状态文件。
每完成一个账号立即原子保存，状态文件为账号池所在 runtime 下的
`outputs/jiuyou_pool/YYYY-MM.json`。每次脚本启动会创建一个按北京时间命名的目录，
例如 `outputs/jiuyou_pool/runs/20260911_203015_042/`，本轮全部 JSON 和 `job.json` 都放在里面。
每个账号子进程只提取一个代理；该代理贯穿该账号的登录和 WSS 连接，不会在同一账号内自动换代理重登。
供应商可能重复返回同一出口，因此“每个账号提取一次”不等于保证出口 IP 绝对不同。
默认主账号按 account_id 排序选择，同半区其余账号列为备用，不会在风控或网络异常后自动切换。
采集前在同一游戏连接里重新检查活动月份和半区；决赛分组不当作上下半区采集。

`auto` 是一阶段一阶段推进的手动入口：

1. 当月仍有账号未成功划分时，只执行 `discover`，本次结束后不会立即采集。
2. 当所有可用账号都有合法战区/半区记录时，才按每个战区/半区选一个主账号执行 `collect`。
3. 某账号失败或进程中断时，自动入口暂停，不会把未完成账号当作已完成，也不会偷偷切换到采集。

`auto` 默认会在一轮内继续处理剩余账号；某个账号失败只记录到本轮 `job.json`，
不会阻止后续账号。整轮结束时命令返回失败状态，并在月度状态中保留失败账号，
下一轮 `auto` 会给它重新提取一个代理再尝试一次。每个账号在一轮内最多尝试一次。
非 `auto` 的旧入口仍在失败时暂停；处理原因后可手动 `resume --execute` 清除暂停标记。
也可以显式执行 `auto --retry-failed --execute` 重试失败账号。
进程中断留下的 running 状态同样会阻止定时自动续跑，先人工确认后恢复。

`--refresh-login` 是显式使用共享 CSV 密码刷新登录的选项；`auto` 已隐含开启该选项。
因此 `auto --execute` 会让每个有凭据账号各提取一次代理并尝试登录，包括历史 `error` 账号。
同一账号若再次触发风控，只记录失败并进入下一账号，不连续更换 IP。
批量运行即使部分账号失败，也会继续生成其他账号的 JSON；最终需要根据 `job.json` 的
`failedCount` 和月度状态补跑失败账号。
该模式以指定 CSV 为准，不先从旧 Excel 导入；原有刷新逻辑仍会同步登录状态到 CSV/Excel。
请先备份账号资料并单账号验证。

## 定时配置

模板：`deploy/jiuyou_schedule.example.json`。复制到共享 runtime 的
`config/jiuyou_schedule.json` 后再编辑；当前没有安装或开启 Windows 定时任务。

- `enabled`：默认 false，启用后 tick 才判断任务。
- `refreshLogin`：默认 false。true 会在定时任务中刷新账号登录，必须先单账号验收。
- `discoveryDay` / `discoveryTime`：当月分组开放后的日期和时间，示例值不是已确认业务日程。
- `collectionWeekdays`：周一为 1，周日为 7。
- `collectionTime`：北京时间，每个计划日到点后首次 tick 执行一次。
- `disabledAccounts`：不参与九幽的 account_id 列表，不修改跨服采集配置。
- `primaryAccounts`：如 `{"1:upper":"cross-355"}`；指定账号必须已识别属于对应半区。

Windows 任务计划程序后续可每 5 分钟调用一次：

```powershell
.\.venv-jiuyou-proxy\Scripts\python.exe runtime/scripts/jiuyou_pool.py tick --execute
```

任务运行账户需要独立配置提取 API 环境变量；交互终端变量不会自动传给任务计划程序。
请勿将含密钥的链接直接写入任务参数。月度首次识别失败后不会每 5 分钟重新登录。

共享池锁覆盖新协调器和跨服 `daily_update_cross_regions.py` 命令行入口；其他旧的独立登录、
手动采集或 MuMu 入口不全部受此锁保护，运行新任务时不要同时启动这些入口。

尚未实现：自动导入网站数据库、自动审核发布、决赛定时采集。
完整采集输出仍需按现有导入流程处理，本次不启用任何后台定时器。
