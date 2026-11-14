# 网站统一自动验证码

更新：2026-11-14（Asia/Shanghai）

本次规则变更：页面、验证码框及 SDK 描述性文字不再作为提前停止依据；渠道描述文字也不覆盖明确成功码或精确的验证码挑战码。SDK 返回码、有效票据、账号绑定、HTTP 失败、超时和取消检查保留。历史失败记录及其诊断字段不清空，也不能凭历史 `auto_sdk_frequency` 认定账号受限。

2026-11-13 已增加管理页面显式“手动验证后获取 JSON”入口；下方自动链路说明针对默认自动模式。自动失败不会自行切换人工模式。

### 刷新等待与九幽并发

- 一次拖动后，不再将背景 URL 变化、背景暂时清空或 Frame 替换当作 SDK 拒绝；这些显示变化不能截断稍后到达的合法回调。拖动前的题图/几何绑定检查仍保留。
- 仅对本次手势之后、来自本次受信 Frame 的匹配验证请求读取结构化结果。可信验证响应的非零 `errorCode` 以 `auto_sdk_rejected` 和受限数值 `code` 返回，不再空等成功回调；它不被自动解释为账号风控。响应成功码本身不能生成 proof，仍须收到并校验原 SDK 回调。未知、非匹配或不可解析的响应仍受原 180 秒总预算约束，不增加拖动、重试或文字匹配。
- “当前 JSON 采集九幽分组”在前端按账号维护独立任务与轮询，允许不同账号同时启动；同账号防重复，并与本账号 JSON 刷新互斥。后端原有账号/会话 lease 保留；不宣称存在按游戏分组的采集前锁。
- 登录与九幽的进度 GET 设 10 秒查询期限，查询失败继续跟踪原任务，不等同于后台任务失败，也不自动重复 POST。
- 刷新子进程确认结束后，若对应任务仍为 running 或缺失，补写安全失败终态；不覆盖已有成功/失败结果或其他任务的账号占用。

## 状态与边界

网站源码的账号密码登录已统一走自动验证码策略。所有网站任务在需要渠道认证时使用同一入口，不再根据手动请求标记选择人工弹窗或旧 ProtocolSolver。有效登录材料的直接读取/采集不因此强制重新登录。

本次仅改 D:\桌面\xddqchaxun 源码和独立 worker 环境；发布及同步状态以本次验收记录为准。
D:\桌面\xddq妖盟网页\scripts 中的独立采集器原件未覆盖修改，网站内拷贝属于经过验证的衍生版本。

“统一路由”不表示真实验证码已经验收成功，也不表示每种网络 profile 均可用。真实 SDK、渠道、player/login、WSS、业务采集需要分层验收，不能用离线 fixture 成功代替。

## 统一链路

~~~text
任意交互/后台/定时任务
 -> 已有 login_gateway / 账号刷新入口
 -> 原渠道 POST
    -> 普通成功：原流程继续，不创建浏览器/验证码门禁
    -> 精确整数 code=110403（不按描述文字否决）：
         自动适配器 -> 本地准入/有界等待 -> 独立 Python worker
         -> Chromium + 固定 hash 模型 -> 一次拖动 -> 本次 proof
         -> 原登录进程校验 attempt/appid/ret/ticket/randstr
         -> 原表单/加密密码/CookieJar/opener 续交一次
         -> 严格数字 code=1 + 实际返回账号精确匹配
 -> 原 server/list、player/login、登录材料写入、WSS 与采集流程
~~~

精确的 110403 以外不会为了尝试自动验证而强制开题；HTTP 429、明确失败码、无效票据或不完整登录材料仍然停止。110403 只启动一次验证码处理，续交仍返回 110403 时停止，不循环开题。任何失败都没有自动转人工、转旧协议、换账号、换出口或验证码循环。

## 实现位置

- runtime/scripts/channel_login.py：统一选择自动 handler，保留一次续交与账号绑定，不再导入旧人工默认处理器或 ProtocolSolver。
- runtime/scripts/automatic_captcha.py：网站适配器、网络 profile 映射、准入门禁、proof 二次校验与固定诊断投影。
- runtime/scripts/auto_captcha_process.py：单次隔离 worker、版本化管道协议、取消/超时/本进程树清理。
- runtime/scripts/auto_captcha_worker.py：有界请求、无凭据输入、固定失败结果、模型与 Chromium 执行。
- runtime/scripts/auto_captcha/：模型、几何与浏览器引擎。SOURCE_HASHES.txt 记录拷贝来源 hash；网站 browser.py 的顶层坐标修复另见验收 manifest/补丁。
- server/manualCaptchaRuntime.ts：原导出名兼容保留，实际对所有 child 强制自动模式，剥除旧人工 broker URL/token，不再创建人工 challenge；通用别名为 spawnWithAutomaticCaptcha / automaticCaptchaWaitBudgetMs。
- src/localData/loginDiagnostics.ts：仅补自动验证码诊断白名单/中文标签，没有改个人属性对比。
- requirements-auto-captcha.txt：独立 worker 的选定依赖版本，不代替主采集器 requirements.txt，也不是全部传递依赖的 hash lock。

旧 X-Game-Login-Mode: manual 请求头只作兼容输入，不决定验证码处理器；旧 XDDQ_CAPTCHA_MODE=off/manual/protocol 不会使生产账号密码登录回到旧链路。
captcha_handler 仍是单元测试/依赖注入接缝；当前生产消费者没有传入人工 handler。旧 captcha_solver 非空时会失败关闭，不继续执行旧协议。

## 入口覆盖

| 入口 | 认证时使用 |
| --- | --- |
| 刷新 JSON、直接渠道 CLI、login_gateway pool | channel_login -> automatic_captcha |
| 每日跨服、月度/手动评级、评级账号采集 | 原刷新 facade -> 同一入口 |
| 全妖盟/全成员账号池、注册后台发现 | 原刷新协调器 -> 同一入口 |
| 九幽单组/批量/定时、existing_json 明确失效后的刷新 | 原网关 -> 同一入口 |
| 归墟直连/管理任务、仙岛直连 | 原网关 -> 同一入口，浏览器不在当前 asyncio loop 中启动 |
| 妖盟活动查询临时凭据 | credentials_material -> 同一入口，明确 direct profile |
| login-collect 旧兼容接口 | 精确 accountId 刷新 -> 已有 JSON 采集，不再 ADB 填密码 |
| 有效 JSON / 当前 MuMu 已登录材料捕获 | 不做账号密码认证；不强制开题或重登 |

runtime/scripts/script_registry.json 与 test_login_architecture.py 检查全部入口、脚本依赖闭包、无 ADB 登录例外和无旧验证码求解器依赖。区服列表使用独立的有界 HTTP 解压，不再为了通用解码导入旧验证码模块。

## 独立环境

隔离 worker 使用 Python 3.12 或更新的兼容版本（选定的 NumPy 版本要求至少 3.12）。Windows 本轮已新建：
D:\桌面\xddqchaxun\.venv-auto-captcha\Scripts\python.exe

没有安装或改动主采集器 Python、REA 模型环境或 5199 的 Python。Chromium 安装在 Playwright 自己的版本化缓存；未删除既有浏览器。

解释器选择顺序：
1. 显式 XDDQ_AUTO_CAPTCHA_PYTHON（建议绝对路径）。
2. 当前代码项目下 .venv-auto-captcha 的 Windows Scripts/python.exe 或 POSIX bin/python；不从私密 runtime 的位置推导，以支持代码与运行数据分离。
3. 未准备独立环境时用主进程 sys.executable；缺依赖即固定失败，不运行时自动安装。

Windows 准备/检查命令：

~~~powershell
python -m venv 'D:\桌面\xddqchaxun\.venv-auto-captcha'
& 'D:\桌面\xddqchaxun\.venv-auto-captcha\Scripts\python.exe' -m pip install -r 'D:\桌面\xddqchaxun\requirements-auto-captcha.txt'
& 'D:\桌面\xddqchaxun\.venv-auto-captcha\Scripts\python.exe' -m playwright install chromium
& 'D:\桌面\xddqchaxun\.venv-auto-captcha\Scripts\python.exe' -B 'D:\桌面\xddqchaxun\runtime\scripts\check_automatic_captcha.py'
~~~

本轮环境已经存在，不要为复验再次覆盖它。check_automatic_captcha.py 检查包、模型 hash，并启动仅本地 Playwright driver 来确认确切 Chromium 文件存在；它不打开 Chromium、不读取账号、不登录。ready=true 不是实网验收。

服务器需在服务器自己的系统/路径准备依赖，Windows 环境不能直接复制到 Linux。无显示服务器默认 headless；系统动态库、平台 wheel 和服务用户的浏览器缓存仍要在目标环境验证。

## 一次性位移观测（默认关闭）

- 仅网站显式“刷新 JSON”的 worker 具有领取权限（`XDDQ_AUTO_CAPTCHA_OBSERVE_ALLOWED=1`）；后台采集不领取。权限本身不会开启观测，还必须由运维在固定目录 `runtime/outputs/automatic_captcha/observe-next.json` 放置短期 marker：`{"version":1,"expiresAtUnix":<Unix 秒数>}`，有效期最多一小时。marker 被原子领取后删除，最多观察一个验证码 worker；普通刷新若不需要验证码，不会消费它。
- 仅在原本的一次自动手势中读取拖前、抬起前和抬起后矩形；若已收到成功回调，不再追加抬起后 DOM 读取。不开新题、不增加拖动或重试，不改变模型、手势和真实验证结果检查。
- 固定输出 `runtime/outputs/automatic_captcha/observe-last.json` 采用私有权限（Linux `0600`）和原子替换；只保存有限数值坐标/置信度、命中布尔、固定结果类别、数字拒绝码和回调/proof 是否存在的布尔。不会保存账号、票据、题图、URL、页面文字或原始 SDK 对象；观测故障不覆盖真实结果。
- 无 marker 时不创建观测目录、不写输出，也不增加观测 DOM 读取。上线后需由用户只点一次普通“刷新 JSON”，不是人工验证入口；部署和离线测试不等于自动验证码已通过，须结合该次脱敏观测及同一任务的阶段结果再定位。

## 运行约束

- XDDQ_AUTO_CAPTCHA_HEADLESS 只能为 0/1，网站默认 1。显式 0 才显示 worker 的独立 Chromium；不复用用户浏览器资料。
- 自动求解时限最多 180 秒；并发执行锁等待最多 60 秒（不是风控冷却）；Node 查询预算统一追加 240 秒，不再只给带人工标记的任务追加。
- direct、HTTP、HTTPS profile 可转给浏览器；代理凭据只经 stdin 传入 worker，不进入 argv、状态或日志。
- vpn_chained_socks5 目前不能等价转给 Chromium。需要验证码时返回 auto_network_profile_unsupported，不静默改成直连或另一出口。配置该 profile 的账号不能被算作已完成自动验证码验收。
- 账号、密码、原始登录表单和 CookieJar 留在原登录进程；worker 只收 attempt/appid/时限、浏览器 proxy 配置和 headless 标志。
- worker 输入最多 16 KiB，单条响应最多 8 KiB，固定 version=1。票据只在内存管道内传递；生产路径不写题图、HAR、trace、storage_state 或原始 SDK 回包。
- 截图只用于本地识别与题目绑定；DPR、iframe 变换/边框/缩放合同不满足时失败，不猜测坐标。
- iframe 不一定有独立 CDP target。网站衍生驱动将已校验的子帧 CSS 点转换为主视口点，统一从顶层 page session 输入一次；不因帧 CDP 错误再尝试第二套手势。

## 门禁与结果分层

门禁仅在新的验证码分支启用；既有 login_gateway 继续负责原始登录串行化。因此无验证码的正常账号登录不依赖验证码模型或浏览器，也不会额外创建验证码门禁。

2026-10-29 源码策略：已删除正常账号 60 秒/全局 8 秒、风险账号 1200 秒/全局 60 秒等本地冷却。
仅使用 runtime/outputs/automatic_captcha/admission.lock 做跨进程互斥；正常结束、异常清理或进程退出后释放，不留下风控预约。
旧 admission.json 的冷却、风险、reservation、损坏或未来日期均不再参与准入，也不读取、改写或删除。无需清空生产旧状态文件。
保留单次任务超时、取消、并发锁不可用的明确失败；这些只描述本次执行资源，不创建后续账号或全池封锁。

auto_gate_blocked 表示执行锁不可用或等待超时。auto_sdk_frequency / auto_risk_control 的诊断契约保留以兼容既有记录和失败结果，但不能据标签推断账号受限；当前浏览器驱动不再根据页面、验证码框或 SDK 描述性文字生成 sdk_frequency。实际 SDK 非成功返回码、错误字段、无效或缺失票据仍失败，不伪造成功。
当前账号失败不会给其他账号设置冷却、每日熔断或九幽整批停止。每日恢复与调度边界见 DAILY_COLLECTION_SESSION_RECOVERY.md；发布状态需单独核验。
worker 返回 ret=0 仅代表 SDK proof；只有本次续交渠道严格数字成功且账号匹配，captcha 才标为 passed/code=0。之后 player/login、WSS、业务成功各有独立证据。
结构化拒绝码的贯通和误停修复只改善失败处理，不证明自动验证码通过。2026-11-13 的无账号单次观察收到验证接口 `errorCode=12` 且无成功票据；该证据不解释此错误码的具体策略，也不构成真实账号自动刷新成功验收。
状态回调的存储故障映射 account_storage/storage_error；取消保持 auto_cancelled，不伪装成浏览器或腾讯错误。

## login-collect 兼容接口

接口路径仍为 POST /local-admin/cross-regions/:regionId/login-collect，仍返回 jobId 供原轮询接口使用。
服段必须是相互一致的六位或七位数字范围及 serverStart/serverEnd；可选 serverId 必须位于该范围。
多角色不猜服；候选需要用户明确选择，可在后续明确请求提供 serverId，不能自动循环认证。

Node 在启动 child 前写 running job；child 异常退出后补 failed 终态，不覆盖已成功/失败的结果。登录子 job 与父采集 job 分开，防止登录刚成功就把整个采集报告成功。
该兼容任务原本没有 stop API，本次未新增停止接口。若磁盘已不可写，退出时也无法可靠补写终态；不能用捕获异常假装落盘成功。

## 取消与清理

有取消能力的任务向父处理器传递取消状态，worker 最多启动一次。超时/取消只清理本次仍活着的 worker 进程树；已退出 PID 不再 taskkill，避免 PID 复用风险。
worker 监控原父进程存活；父进程消失时在下一检查点取消并关闭浏览器。它不是 OS 级 Job Object 托管：若 worker 本身被外部强杀，无法承诺所有 Chromium 孙进程必定立刻回收；某个同步操作阻塞时也可能延迟到该操作的有限超时。

## 验证与证据

D:\桌面\xddqchaxun\artifacts\automatic-captcha-site-20261024

包含基线、红绿测试、完整受保护 Python 回归、Node 回归、构建、安装/依赖检查、入口覆盖、源文件 hash 和实际离线 Chromium smoke。
完整 Python 回归可在原采集器环境加齐测试依赖后运行：

~~~powershell
python -B 'D:\桌面\xddqchaxun\runtime\scripts\run_login_tests_offline.py'
~~~

缺图像依赖时会明确跳过模型测试，不能把跳过算通过。使用本次 worker 环境跑整套采集器测试时，仅在该测试进程 sys.path 追加原主环境的 openpyxl/websockets 等依赖；没有因此改变环境配置。

真实 Chromium smoke 的 shell/SDK/跨域 iframe 全由本地合成 fixture 提供，context offline 且其它请求全部 abort。它验证了真实截图、几何、模型规划绑定、一次 CDP 手势和主帧合成回调，但 detector 是固定合成输出，不是腾讯实网过题或真实模型识别验收。
另在新隔离环境中对既有公开题图的派生、缩放离线 fixture 运行了真实固定模型，gap/piece 置信度分别约 0.938/0.944；原始尺寸不匹配仍被拒绝。该结果证明模型加载/API/离线推理，不证明当前 Chromium 截图或真实服务接受。
最初发现的子帧 CDP 失败及修复后成功材料分开保存，未覆盖原失败证据。

下一步真实验收必须选定单账号、完整明确区服和网络 profile。只认同一 job 的阶段结果，不自动批量尝试、不把旧 CUA 成功当作新驱动成功。
