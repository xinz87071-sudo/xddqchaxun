# 登录整合：第一阶段契约与维护入口

更新时间：2026-10-19。代码源 `D:\桌面\xddqchaxun`；本阶段没有同步 `D:\桌面\问鼎台5199`，没有提交、部署、启动服务或真实账号登录。

## 目标与实现

不把全部活动、数据库、维护脚本拼成一个大文件，而是让登录公共策略只有一个入口，保留职责独立的采集器。旧入口作为兼容适配，避免一次删除 CLI 破坏定时任务。

```text
管理页 / 管理 API / 现有 CLI
    ↓
login_gateway.py（统一入口、串行互斥、job v2）
    ├─ pool → 原刷新模块的私有实现
    ├─ 临时内存凭据 → 总览适配，不写账号库/会话文件
    └─ 当前 MuMu → 原捕获实现，保持独立材料来源
    ↓
channel_login / game_server_discovery / game_session
    ↓
登录材料 + 分阶段诊断 → 各采集器 WSS 认证及业务请求
```

网关复用已有刷新和验证码实现，不复制求解器。允许刷新实现、网关、MuMu 捕获和底层传输模块调用底层认证函数；采集器不得新增独立渠道/HTTP 登录实现。

## 覆盖矩阵与迁移例外

| 原入口 | 本阶段状态 | 限制 |
|---|---|---|
| `refresh_login_material_from_credentials.py` | 公共函数成为网关适配；网站刷新直接启动网关 | 保留原账号池读写、profile、验证码/发现策略 |
| `collect_guild_overview.py` | 移除自己的渠道/HTTP 登录实现，调用网关内存凭据分支 | 当前总览请求仍要求已知服，不声称总览页面已支持未知服选择；成功/业务失败保留分阶段诊断，TS 服务清洗后公开 |
| `capture_mumu_login_material.py` | 公共 capture 进入同一锁，原捕获实现保留 | 不把 MuMu 来源换成账号池密码登录 |
| `login_and_collect_cross_region.py` | 捕获阶段经兼容函数进入网关 | **捕获前的 ADB UI 登录仍是迁移例外**，全流程尚未统一互斥 |
| `direct_guixu_ws.resolve_login_material` | 删除未知服直接拒绝和候选函数猴子补丁，经刷新适配进入网关 | 未知服可走公共发现；归墟业务页尚无候选选择器，多角色仍停止 |
| `direct_holyland_union_list_ws.resolve_login_json` | 原调用的刷新公共函数自动进入网关 | 已有材料/WSS 分支保持不变 |
| 其他旧调用者 | pool/capture 公共函数签名兼容，经适配进入网关 | 不需逐个复制验证码更新；仍有采集器内部申请刷新 |

“采集器零登录”尚未全部实现。本阶段去掉的是独立认证实现和公共入口旁路，不是所有 collector 里的刷新调用。

## 互斥不等于持久化队列

- 同进程可重入锁使多线程登录串行，退出登录阶段释放。账号库同步/材料落盘可能仍在锁内，不把整个采集业务锁住。
- 跨进程使用 `XDDQ_RUNTIME_ROOT/locks/login-gateway/.collection-pool.lock`；未配置根时使用脚本运行根。竞争失败返回 `login_gateway_busy`，不等待、不重试、不自动接验证码。
- 不同运行根目录锁相互独立，不能声称代码源、5199、生产已经跨目录全局互斥。
- 没有 SQLite 队列、任务租约、重启恢复或 pending 重放。是否已发送密码不确定的任务不得自动重做。
- 验证码默认仍为 off；挑战锁、本地 gate 与登录锁独立，未清理/重置。

## Job v2 与公开投影

新增 `schemaVersion=2`、`type=login-gateway`、`source`，以及 `login/server/material` 三段。保留 `status=running/success/failed` 兼容旧消费者；新增 `state=running/succeeded/failed/needs_selection`。`login` 为简要证据，完整白名单阶段在 `loginDiagnostics`。

```json
{
  "schemaVersion": 2,
  "type": "login-gateway",
  "source": "pool",
  "status": "failed",
  "state": "needs_selection",
  "login": { "phase": "server_list", "status": "failed" },
  "server": { "selection": "required", "serverId": null, "candidates": [311183, 3105596] },
  "material": { "materialPathPresent": false, "playerIdMasked": null }
}
```

示例仅为结构，不是实际账号结果。材料就绪不等于 WSS 认证通过，更不等于持续在线。

- Python 内部结果/私有 job 可保留材料路径等旧字段供旧采集器使用，**不是公开 DTO**。
- 识别为网关 job 的 API 响应只经 `sanitizeLoginGatewayJob` 白名单投影；不透传路径、Token、密码、票据、任意异常文本。版本不支持时拒绝，不回退原始对象。
- 非网关旧类型 job 保持原处理，尚未完成全量契约迁移。
- 网关 CLI stdout 仅输出安全分段和清洗诊断；异常不打印原文、不重启登录。`--source mumu` 为独立 CLI 适配，尚未替换所有网站 MuMu 作业契约。
- job 默认写 `XDDQ_OUTPUTS_ROOT/collection_jobs`；未配置则写运行根 `outputs/collection_jobs`。显式 `jobs_dir` 优先。

## 候选区服选择

1. 未知服按当前 UID 请求一次固定 JSON `server/list`，不遍历数字服段。单候选继续，多候选返回 `server_selection_required` 并停止。
2. 管理页显示数字服号，不默认选择第一项；“用所选区服登录一次”有确认框。
3. 请求携带 `serverId` 和 `selectionJobId`。API 保留管理员认证和账号存在检查，并校验原任务同账号、失败且需要选服、数值服号属于候选、原任务不超过 30 分钟。
4. 这是一次**新的登录任务**，不持久化、重放原渠道 Token 或验证码证明；旧任务不改成成功。
5. 本阶段选择面板在内存中，刷新页面不自动恢复；原任务不是一次性消费令牌。重复人工提交仍受账号任务 guard/登录锁约束，持久化去重留待队列阶段。

## 脚本清单与防遗漏

`runtime/scripts/script_registry.json` 由 `build_script_registry.py` 只读生成，记录直接网站引用、间接依赖、CLI/维护、库/研究分类和 ADB 例外。当前为 **61 个非测试 Python 模块、19 个服务端脚本名引用**；引用数不等于运行态 spawn 次数。

`test_login_architecture.py` 检查：清单与源码一致、采集器不得新增底层认证调用/导入别名绕行、pool/capture 适配必须委托网关、归墟不得恢复候选猴子补丁。静态守卫不是动态 import 或自建 HTTP 的形式证明，新增入口仍需代码审查。

以后按职责维护：

| 改动 | 位置 |
|---|---|
| 统一入口/互斥/来源/job | `runtime/scripts/login_gateway.py` |
| 账号池读写/profile/材料持久化 | 刷新模块私有实现 |
| 渠道认证/验证码触发与续登 | `runtime/scripts/channel_login.py` / `runtime/scripts/tencent_captcha.py` |
| 区服发现/候选规则 | `runtime/scripts/game_server_discovery.py` |
| HTTP 会话/WSS 公共握手 | `runtime/scripts/game_session.py` / `runtime/scripts/game_ws_session.py` |
| 公开投影/候选校验 | `src/localData/loginGateway.ts` |
| 新脚本/网站入口 | 更新注册清单，运行架构守卫，不复制登录实现 |

## 验收与后续

```powershell
Set-Location 'D:\桌面\xddqchaxun'
python -B runtime/scripts/run_login_tests_offline.py
node --test runtime/scripts/tdc_protocol_runner.test.cjs
npx vitest run src/localData/loginGateway.test.ts src/localData/client.test.ts src/localData/loginDiagnostics.test.ts src/components/AdminGuildAccountPanel.test.ts server/loginGatewayRoutes.test.ts server/guildOverview.test.ts server/manualRatingBackfillRoutes.test.ts
npm run build
```

Python 护栏阻断外网、子进程和真实私密 runtime。日志中的通过/WSS `ret=0` 来自 fake 服务器，不是线上验收。API/页面接线包含静态断言和纯函数测试，未做真实浏览器点选或真实登录。

修改前备份、增量 diff、哈希、测试日志在 `D:\桌面\xddq妖盟网页\outputs\login_gateway_integration_20261019_5`。回退前核对哈希，不能直接覆盖后续修改；不要 `git reset --hard` 清理原有验证码改动。

后续尚未实施：SQLite 队列及不确定状态对账、采集器完全材料化、ADB UI 全流程迁移、其他业务页选服恢复、所有旧 job 安全投影。单账号受控在线验收之后，才决定 5199 同步、提交和部署。
