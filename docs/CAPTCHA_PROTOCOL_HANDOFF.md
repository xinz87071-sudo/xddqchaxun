# 登录验证码纯协议分支交接

最后更新：2026-10-19（Asia/Shanghai）

> **网站人工续交新增（2026-10-22，源码/离线范围）：** 仅用户在网页手动启动、带显式标记的游戏凭据登录任务使用独立人工验证码会话，明确 `110403` 时等待网页操作并续交原请求一次，详见 [MANUAL_CAPTCHA_WEBSITE.md](./MANUAL_CAPTCHA_WEBSITE.md)。自动任务、注册补录、无标记旧 API 和独立 CLI/调度仍保持本文下方的原有 `off/protocol` 开关；真实域名/渠道/WSS 接受尚需另行验收。

代码源：`D:\桌面\xddqchaxun`

专项研究产物：`D:\桌面\xddq妖盟网页\outputs\captcha_protocol_impl_20261019_1`

本文用于接手账号登录验证码分支的审计、修复和受控验收。本文不保存账号、密码、Cookie、Token、`app_pst`、验证码票据、`sess`、完整抓包或服务器凭据。接手者必须先阅读本文，再阅读 [captcha-protocol.md](./captcha-protocol.md) 和专项目录中的 [接入与验收结果.md](D:/桌面/xddq妖盟网页/outputs/captcha_protocol_impl_20261019_1/接入与验收结果.md)。

> **最新功能整合（2026-10-19）：** 经用户确认，源码已加入同题面 v2 后备识别和角色区服判断。已知区服只尝试一次；未知才请求一次 JSON 列表；零/多候选停止并返回固定错误/候选。研究脚本中的换题、清 gate、多形态请求和逐服登录均未带入。最新证据目录为 `D:\桌面\xddq妖盟网页\outputs\captcha_feature_integration_20261019_4`，Python 482 项、TS 35 项、Node 3 项及 build 已通过。本轮无在线登录、5199 同步、提交或部署。

> **前一轮基础修复（历史）：** `_3` 已应用 gzip、substage 和路径补丁，并补齐有界解压/诊断透传。第二轮既有记录中的验证码通过与正常 WSS 认证仍是分轮证据。下文第一轮受控尝试和 435 项测试数量保留为历史，不应覆盖本节最新状态。

## 1. 当前结论

- 正常登录**不会预先请求验证码**。
- 渠道返回 `code=1` 时直接进入后续游戏 HTTP/WSS 登录；不会初始化腾讯验证码。
- 只有渠道明确返回 `110403` 且实验开关开启时，才进入一次验证码协议分支。
- `110403` 只能说明当前渠道要求进一步验证，不能单独证明是永久封禁、IP 风控、设备风控或“操作频繁”。
- 纯协议分支已接入源码并通过离线测试；第二轮专项目录记录了验证码服务端接受/渠道续登，但**同一轮验证码到最终游戏 WSS 的连续闭环仍未完成**。源码整合后的版本未追加在线复验。
- 默认 `XDDQ_CAPTCHA_MODE=off`。当前不应对账号池批量打开。
- 最近一次真实受控尝试中，第一条测试账号先返回 `110403`；随后在显式 `protocol` 模式下仅尝试一次验证码处理，结果为 `phase=captcha/status=failed`，没有续登、游戏请求或后续账号尝试。
- 未同步 `D:\桌面\问鼎台5199`，未提交 Git，未部署生产，未重启服务。

## 2. 目录和边界

| 目录 | 用途 | 交接要求 |
|---|---|---|
| `D:\桌面\xddqchaxun` | Git 代码源 | 唯一允许修改、测试、提交的位置 |
| `D:\桌面\问鼎台5199` | 本地运行副本 | 本轮未同步；不得覆盖其中的 `runtime/data`、`runtime/secrets`、`runtime/outputs` |
| `D:\桌面\xddq妖盟网页` | 协议分析与私密研究资料 | 原始验证码脚本、图片和抓包仅在专项私密目录，不进入 Git |
| `runtime/secrets` | 账号、设备和登录上下文 | 不读出、不打印、不复制到文档 |
| `runtime/cache/captcha-protocol` | 验证码本地保护状态 | 只存版本和 `nextAllowedAt`，不是服务器解限时间 |

## 3. 代码入口

### 3.1 登录入口

- `runtime/scripts/channel_login.py`
  - `channel_login()`：先发送普通渠道表单。
  - `code=1`：返回渠道材料，不触发验证码。
  - `301`、密码错误、HTTP 429 或明确频繁提示：停止。
  - `110403`：在默认模式下返回 `captcha_required`；在 `protocol` 模式下调用 `ProtocolSolver`。
  - 验证成功后只对原表单增加 `img_appid/img_ticket/img_randstr`，最多续登一次。
  - 不重建密码密文、`LAUNCH_TIME`、设备画像、CookieJar 或网络上下文。

- `runtime/scripts/refresh_login_material_from_credentials.py`
  - 账号池刷新入口，复用同一个 HTTP opener/CookieJar。
  - 负责把渠道、验证码和游戏 HTTP 阶段写入脱敏诊断。
  - 不将验证码成功当作 WSS 游戏认证成功。

### 3.2 验证码协议实现

- `runtime/scripts/tencent_captcha.py`
  - 解析 JSON/JSONP、当前帧脚本和已观察到的动态拼图题面。
  - 仅支持当前观测到的单块、水平、`DynAnswerType_POS` 题型。
  - NumPy/Pillow 做受限图像定位；低置信度、歧义、资源异常直接失败。
  - 默认 `locate_piece_v2`：先保留 v1，仅低分时对同一图片做双指标后备，不换题、不重试。
  - 计算有限预算 PoW，执行当前挑战下发的 TDC，提交一次 verify。
  - `ticket/randstr` 绑定当前 attempt、AppId、短时有效期和单次消费。
  - 资源域名、HTTPS、重定向、响应大小、总耗时和取消信号均有限制。

- `runtime/scripts/tdc_protocol_runner.cjs`
  - 独立 Node/jsdom 子进程执行当前挑战的真实 TDC。
  - 阻断常见网络 API，不传账号密码、Cookie、渠道 Token 或代理认证变量。
  - 这不是面向恶意脚本的完整安全沙箱，只能执行受约束的当前腾讯 TDC。

### 3.3 批处理和诊断

- `runtime/scripts/game_server_discovery.py`
  - 使用当前渠道 uid、相同 opener/UA 发一次 JSON 列表请求；只解析候选，不做密码登录。
  - 唯一候选可继续；空/多候选或范围不匹配停止，返回固定错误及合法候选供明确选择。
  - 所有模式均不再展开服段；已知目标失败也不转试下一服。可用 `--no-server-discovery` 禁止未知区服查询。

- `runtime/scripts/collect_jiuyou_admin_groups.py`
  - 任意验证码阶段失败会停止当前批次，不继续用其他账号触发登录。
- `runtime/scripts/login_diagnostics.py`
- `src/localData/loginDiagnostics.ts`
  - 保留独立的 `captcha` 阶段；诊断只允许阶段、状态、数字码、HTTP 状态和时间等脱敏字段。

## 4. 实际状态机

```text
一次渠道登录
  |
  +-- code=1 ------------------> 既定目标/一次区服判断 -> player/login -> WSS -> 业务验收
  |
  +-- 301/密码错误 -------------> 停止，不接验证码
  |
  +-- HTTP 429/明确频繁 --------> 停止，不接验证码
  |
  +-- 110403 ------------------->
           |
           +-- mode=off --------> captcha_required，停止
           |
           +-- mode=protocol --->
                  本地依赖检查
                  -> 当前帧和题面一次
                  -> 图片定位/PoW/TDC
                  -> verify 一次
                  -> 原表单续登一次
                  -> 再检查游戏 HTTP/WSS
```

任何验证码异常、题型不支持、TDC 输出无效、服务器拒绝、再次返回 `110403` 或网络异常，都必须停止；不能刷新题面、重放旧票据、切换账号、切换出口或自动循环。

## 5. 第一轮历史受控尝试

本次只针对用户指定的第一条测试账号执行，文档不记录完整账号标识。

### 第一次：默认模式

- `XDDQ_CAPTCHA_MODE=off`
- 渠道返回 `110403`
- 分类：`phase=channel/status=captcha_required`
- 验证码请求数：0
- 没有续登、游戏 HTTP、WSS 或活动操作

### 第二次：显式协议模式

- `XDDQ_CAPTCHA_MODE=protocol`
- 仅再次尝试一次同一账号的验证码分支
- 结果：`phase=captcha/status=failed`
- 没有提交成功证明、没有渠道续登、没有游戏请求
- 没有处理剩余账号
- 本地 `runtime/cache/captcha-protocol/gate.json` 已记录保护间隔；该间隔是本地防重复策略，不代表服务器会在相同时间自动解除限制

这次结果证明“`110403` 能路由到协议分支”，但没有证明验证码服务端接受，也没有证明游戏会话建立成功。

## 6. 第一轮已完成验证

- Python 登录离线回归：435 项通过。
- Node TDC 运行器 fixture：3 项通过。
- 相关 TypeScript 测试：33 项通过。
- 前后端完整构建：通过。
- 修改范围 lint：通过。
- 排除用户原有 `miniapp/app.js` 空白改动后的 diff 检查：通过。

日志位于：

```text
D:\桌面\xddq妖盟网页\outputs\captcha_protocol_impl_20261019_1\python-offline-tests.log
D:\桌面\xddq妖盟网页\outputs\captcha_protocol_impl_20261019_1\node-tests.log
D:\桌面\xddq妖盟网页\outputs\captcha_protocol_impl_20261019_1\ts-tests.log
D:\桌面\xddq妖盟网页\outputs\captcha_protocol_impl_20261019_1\build.log
D:\桌面\xddq妖盟网页\outputs\captcha_protocol_impl_20261019_1\lint.log
```

离线测试使用 fixture、合成图片、fake HTTP 和 fake TDC，不能被解释为在线验证码成功率。

## 7. 如何运行离线检查

在代码源执行：

```powershell
Set-Location 'D:\桌面\xddqchaxun'
python -B runtime/scripts/run_login_tests_offline.py
node --test runtime/scripts/tdc_protocol_runner.test.cjs
npx vitest run src/localData/loginDiagnostics.test.ts src/localData/crossAccountState.test.ts server/sessionDiagnosticsProjection.test.ts
npm run build
```

默认模式保持关闭。只有经过单账号、单次、受控授权后，才可对新启动进程临时设置：

```powershell
$env:XDDQ_CAPTCHA_MODE = 'protocol'
```

不要把该变量写入账号库、长期服务环境或 5199 运行副本。

## 8. 接手后的正确验收顺序

1. 先执行 `git status --short`，保留当前所有既有改动，不使用 `git reset --hard` 或 `git checkout --`。
2. 阅读 `docs/captcha-protocol.md` 和本交接文档，确认代码源/运行副本/私密目录边界。
3. 先跑完整离线测试和构建，确认依赖版本、Node 版本和 Python 环境。
4. 只对一个已授权账号做一次普通模式登录，验证没有验证码时不会产生验证码请求。
5. 只有自然出现 `110403` 且得到明确授权，才临时打开 `protocol`，做一次验证码尝试。
6. 保存脱敏阶段结果：`channel`、`captcha`、`player_http`、`wss`，不要保存密码、Cookie、票据或完整 URL。
7. 只有同时看到渠道成功、游戏 HTTP 成功和同一次 WSS 登录响应 `ret=0`，才算游戏会话验收成功。
8. 真实验证码服务端未接受前，不得批量打开，不得同步 5199，不得部署生产。

## 9. 当前未完成事项

- 第二轮专项目录已有验证码 verify/渠道续登成功记录，不再把它写成“没有样本”；但本次源码整合不重复该线上测试。
- 仍没有同一轮“验证码 → 渠道续登 → 游戏 HTTP → WSS `ret=0`”连续样本。
- 尚未证明失败来自图片定位、PoW、TDC 指纹、请求参数、会话绑定还是服务端风控。
- 尚未确认当前题型/帧脚本变化后的兼容性。
- 没有为剩余测试账号进行批量尝试；这不是漏测，而是当前保护策略和验收边界。

## 10. 禁止事项

- 不得把本地生成的 `collect/eks/tkid` 非空当成验证码通过。
- 不得把图片位置吻合、TDC 输出长度或本地脚本执行成功当成服务端接受。
- 不得循环请求验证码、重放旧 `ticket/randstr`、自动刷新题面或切换账号规避限制。
- 不得在日志、Markdown、Git、前端诊断或聊天消息中写入密码、Cookie、Token、`app_pst`、完整账号、`sess` 或原始抓包。
- 不得把 `110403` 统一解释成永久封禁或统一解释成频繁限制；必须保留实际阶段和返回语义。
- 不得在未完成验证码和 WSS 连续验收前宣称“自动过验证码”“游戏已登录”或“可批量运行”。

## 11. 交付物索引

- 2026-10-19 后续第一阶段登录整合：`D:\桌面\xddqchaxun\docs\login-gateway-contract.md`。网站刷新启动统一网关；旧 pool/capture 公共函数保留兼容适配；总览和归墟入口已调整；管理页已有绑定账号/任务的候选选服。持久化队列、所有采集器纯材料化以及 ADB UI 登录全程迁移尚未完成，不能把互斥锁称为队列。

- 协议说明：`D:\桌面\xddqchaxun\docs\captcha-protocol.md`
- 源码验收报告：`D:\桌面\xddq妖盟网页\outputs\captcha_protocol_impl_20261019_1\接入与验收结果.md`
- 机器可读状态：`D:\桌面\xddq妖盟网页\outputs\captcha_protocol_impl_20261019_1\acceptance.json`
- 源码变更清单：`D:\桌面\xddq妖盟网页\outputs\captcha_protocol_impl_20261019_1\source-manifest.json`
- 可审阅差异：`D:\桌面\xddq妖盟网页\outputs\captcha_protocol_impl_20261019_1\source-changes.diff`

最终交接判断：**实验性验证码协议分支已条件接入并整合修复；分轮既有记录显示验证码/渠道通过与正常 WSS 通过；仍需区分记录来源、版本和轮次，不能宣称同一轮连续闭环或批量稳定可用。**
