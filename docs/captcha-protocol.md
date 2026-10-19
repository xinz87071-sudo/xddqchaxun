# 账号登录的实验性腾讯验证码纯协议分支

## 状态与边界

已接入统一 `runtime/scripts/channel_login.py`，不是单独的浏览器脚本。正常登录不请求验证码；只有渠道明确要求验证的 `110403` 才可能调用分支。**默认关闭，不应默认对账号池批量启用。**

2026-10-19 后续专项目录 `_2` 记录了验证码通过/渠道续登和另一次正常登录 WSS `ret=0`；这些是分轮的既有记录，不是同一轮“验证码 → 渠道 → HTTP → WSS”完整证据。代码源已整合 gzip、子阶段诊断、树外路径、有界解压及 Python/TS 诊断透传。随后经用户确认，图片定位 v2 和角色区服判断也已并入统一刷新入口；本次没有追加在线登录。

纯协议在此指 Python 发送 HTTP、NumPy/Pillow 定位单块位置拼图、计算 PoW，独立 Node/jsdom 子进程执行这一次挑战下发的真实 TDC，再由 Python 提交证明。不启动 Chrome、MuMu、ADB，不使用外部打码服务，不伪造“验证通过”，不走容灾票据。

本地识别/TDC 出数据、腾讯验证成功、渠道成功、游戏 HTTP 成功与 WSS 成功是不同 gate。只有同一 WSS 的 `R_PLAYER_LOGIN` 返回整数 `ret=0` 才能说该次游戏认证成功。

## 运行依赖与启用

- `npm ci --ignore-scripts` 安装锁定的 `jsdom@27.4.0`；TDC 子进程要求支持 `--permission` 的 Node，当前验收环境为 Node 24.14.1。不要根据前端构建的 target 推断服务器运行版本已满足。
- `python -m pip install -r requirements.txt` 包含 NumPy/Pillow，以及原有游戏 WebSocket 依赖；请在项目解释器/虚拟环境安装，不要无意更新其他应用的全局环境。
- TDC 不把账号密码、渠道 token、Cookie 或代理认证变量传给子进程。执行有超时、堆上限、文件读白名单和网络 API 阻断；jsdom/Node VM **不是面向恶意脚本的完整安全沙箱**，只执行当前 HTTPS 允许域名返回的 TDC，不能把此入口当作任意用户脚本执行器。
- 树外副本可以显式设置 `XDDQ_CAPTCHA_ROOT`（真实仓库根）和 `XDDQ_CAPTCHA_RUNNER`（真实运行器绝对路径）；源码树内无需设置。两者只控制本地运行路径，不传给 TDC 子进程，不改变 Node 模块解析规则。复制运行器到树外后还需自行确认该位置能解析已安装的 jsdom。

仅对新启动的账号登录/服务进程显式设置：

```powershell
$env:XDDQ_CAPTCHA_MODE = 'protocol'
# 可选；不设置时使用 2026-10-19 37 appstyle=4 的公开配置。
$env:XDDQ_CAPTCHA_APP_ID = '190330050'
# 可选：指定与依赖和权限参数兼容的 Node 可执行文件。
$env:XDDQ_CAPTCHA_NODE = 'C:\Program Files\nodejs\node.exe'
```

`XDDQ_CAPTCHA_MODE=off` 为默认状态。不能用改前端显示、把缺省状态写成通过、或重试旧证明来启用功能。本轮没有改生产环境变量或 5199。

## 状态机

1. 用现有账号、稳定设备画像和绑定的网络 profile 提交一次渠道登录。
2. `code=1`：直接继续，不初始化挑战；`301`：拒绝并停止；HTTP 429 或明确频繁提示：停止。
3. `110403`（包括已由官方 APK 证明会转验证码的旧“触发防刷封禁”文案）：模式关闭则返回 `captcha_required`；开启时进入一次挑战处理。
4. 检查 TDC 运行依赖。拿当前入口的帧版本，只做一次 prehandle，不走自动刷新题面。
5. 只处理已捕获的动态水平、单块、`DynAnswerType_POS` 拼图。先执行 v1；仅 v1 绝对分数不足且不明显歧义时，对同一题面执行 v2。其他题型、仍然低置信度、歧义、超预算或无效资源都停止。
6. 使用当前挑战图片、当前 PoW、当前 TDC；提交一次 verify。`errorCode` 兼容字符串/整数；要求正常非空 `ticket/randstr`，拒绝 `trerror_`。
7. 证明绑定随机登录 attempt、AppId、有效期及单次消费。只给原表单加三项 `img_appid/img_ticket/img_randstr`，不重建密码密文、LAUNCH_TIME、设备或网络上下文；只续登一次。
8. 再次要求验证码、拒绝、网络错误均停止，不循环解算、不切号或换出口。

普通直连模式现在也复用同一个 transport/CookieJar，覆盖渠道、验证码、续登、区服列表与后续游戏 HTTP。部分独立调用者仍有自己的刷新政策，但都经过统一渠道入口，且没有放宽游戏会话验证。

## 同题面定位 v2

`ProtocolSolver` 默认调用 `locate_piece_v2`：v1 接受就直接返回；只有类型化的 `ImageConfidenceError`（低绝对分数）才运行后备算法。图片无效、缺少依赖、纹理不足、没有搜索位置或 v1 已有明显歧义，不运行后备。

- v1 保持 NCC >= 0.78、与次优 X 间隔 >= 0.03。
- v2 要求灰度 NCC >= 0.68、间隔 >= 0.08；梯度幅值 NCC >= 0.55、间隔 >= 0.10；两者 X 距离 <= 4px，分数必须有限。
- 两者都受当前题面 `track_bounds` 和图片尺寸限制；小范围 Y 扫描只用于对齐，提交 Y 始终保持初始值。
- 只在本地使用同一份图片，不再获取题面，不清 gate，不重放票据，也不增加 verify 次数。
- 这些阈值是当前支持题型的启发式条件，不是成功率或服务器接受概率。

## 角色区服判断

实现位于 `runtime/scripts/game_server_discovery.py`，由 `refresh_login_material_from_credentials.py` 调用。

1. 明确 `--server-id` 优先，其次是保存的区服；在维护范围内无歧义的玩家归属/单服范围也可作为既定目标。无范围约束时不猜测六/七位 playerId 前缀。
2. 既定目标只发一次 `player/login`；失败不查询其他区服、不更换目标重试。
3. 区服未知才使用本次渠道返回的 `uid` 和同一个 opener/UA，向固定 `/server/list` 发一次 JSON POST。固定使用当前渠道 uid，不轮试 gxid/xncd，不回退到表单或 GET。
4. 仅解析 `playerServerList` 候选并按维护范围过滤。唯一候选继续一次；空候选返回 `server_no_roles`；多候选返回 `server_selection_required` 和整数 `serverCandidates`；范围不匹配返回 `server_scope_mismatch`。这些不是密码错误。
5. 多候选不会自动登录第一服、不会按顺序试服。第一阶段网关整合已新增管理页候选区服选择器，绑定原任务/账号并由用户确认后另开一次登录；仍可通过已有 `--server-id` 指定。不持久化待选择的渠道 Token。其他业务页尚未全部接入选择器，详见 `login-gateway-contract.md`。
6. 仍校验游戏 HTTP 的 `createPlayer`、playerId 服号和登录材料；列表候选本身不保证角色可用，更不代表 WSS 认证成功。
7. 查询有大小/解压预算并拒绝重定向；429、网络失败、无效响应均停止。重定向 guard 的顺序位于 urllib 默认处理器之前，且不接管其他登录请求。

`--no-server-discovery` 可以禁止未知区服查询，此时缺少既定目标会在渠道密码登录前停止。旧 `--no-probe-range`、`--max-probe` 参数继续兼容，但不再触发任何数字服段展开。`player_login_probe` 保留旧函数名，仅接受一个已选择的区服。

新增 `server_list` 诊断阶段，前端显示为“角色区服判断”。请求使用已观测的当前公开版本字段；若协议变化应审查新证据，不尝试更多请求形态。

## 限速与诊断

- 共享进程锁/文件锁，一次只处理一个挑战；本地间隔默认 60 秒，不会自动等待后重试。
- 九幽批处理遇到任意验证码阶段失败即停止本批，不继续拿其余账号触发更多密码登录；诊断保留具体失败阶段，不把所有失败都定性为风控。
- 明确频繁提示、HTTP 429 或需要保守停止的 code 12，会触发默认 1200 秒的本地保护。仅 code 12、没有明确提示时仍记为验证拒绝，不据此确定原因。这是本地保护政策，**不是服务器 TTL 或保证解除限制的时长**。
- 状态位于运行根目录 `cache/captcha-protocol/gate.json`，仅存版本和下一次允许时间，不存账号、密码、票据或挑战 sess。
- 新增 `captcha` 诊断阶段，前端/服务端白名单共同保留阶段、状态、数字码、时间。人工/自动挑战成功不会使 WSS 自动变成通过；随后渠道 301 仍显示渠道拒绝。
- `substage` 使用 Python/TS 一致的固定白名单，经 `mark_failure`、账号投影和页面诊断行保留。可区分入口/题面、资源获取解压、图片定位、PoW、TDC 依赖/执行、验证提交/响应、证明消费及本地 gate。异常原文、类型、URL 和响应不进入公开诊断。
- HTTP 同时限制接收字节与解压输出，支持 gzip/x-gzip、gzip 魔数和两种 deflate；截断、额外压缩流、未知编码与超限会停止。不是先完整解压后才做长度检查。
- 认证证明只在内存中使用，不落入账号库、SDK context、日志或作业 JSON；资源 URL、远端错误原文和子进程 stderr 不公开。

## 已知限制

- 已保存的实际 TDC 能在本地执行并产生字段，不代表 jsdom 的指纹/事件数据已被服务器接受；输出长度也不能用填充方式伪造。
- 只支持本次观测到的题面/提交形态。帧/TDC/题型或环境策略变化可能需要重新审计；不是通用验证码求解服务。
- 遇到验证码服务拒绝时，不根据位置识别结果断言是账号数、IP、设备、轨迹或频率中的哪一项原因。
- 即使本地灰度/梯度在同一点有高分，也不能单独证明服务器认定该答案正确，或将 `code=12` 唯一定性为 TDC/IP/设备风控。仍按验证拒绝停止并执行本地保守保护，不更换账号或出口做归因探测。
- 2026-10-19 指定账号的单次在线验证没有触发验证码：渠道与游戏 HTTP 成功，验证码请求为零。WSS 验收脚本遇到本机旧库参数兼容问题，未取得认证回包；验收器已修正但未追加密码登录。因而本轮**没有线上纯协议验证码成功证据，也没有这次 WSS 完整成功证据**。
- 上一项描述的是第一轮历史验收，不应覆盖后续 `_2` 记录。后续 `full_login_acceptance_run7_success.json` 标注为控制台输出重建；共享汇总后来被失败运行覆盖。因此保留记录来源，不把重建汇总与累计日志拼成一条新的连续成功轨迹。

## 离线复核

```powershell
Push-Location 'D:\桌面\xddqchaxun\runtime\scripts'
try {
    python -B run_login_tests_offline.py
} finally { Pop-Location }

node --test 'D:\桌面\xddqchaxun\runtime\scripts\tdc_protocol_runner.test.cjs'
```

Python 回归默认阻断外网、子进程及真实私密运行文件，测试使用生成的图片、fake HTTP/TDC、临时 gate 和合成证明。Node 测试只执行本仓库 fixture。旧抓包的图像/TDC 对照在研究目录单独执行，不混成在线成功率。
