<p align="center">
  <img src="public/images/wendingtai-avatar-256.webp" width="88" height="88" alt="问鼎台">
</p>

<h1 align="center">问鼎台 · 寻道大千</h1>

<p align="center">妖盟数据分析与合区推演平台，支持 Web 和微信小程序。</p>

<p align="center">
  <a href="https://xddqhub.xyz/">访问网站</a> ·
  <a href="#系统架构">系统架构</a> ·
  <a href="#本地开发">本地开发</a> ·
  <a href="miniapp/README.md">微信小程序</a> ·
  <a href="docs/README.md">开发文档</a>
</p>

问鼎台将分散的妖盟名册、成员属性和赛季记录整理为可查询的历史数据。Web 与小程序共用查询和计算服务，提供[排行榜](https://xddqhub.xyz/rankings)、[属性对比](https://xddqhub.xyz/player-compare)、[九幽战场](https://xddqhub.xyz/jiuyou)、[跨服预览](https://xddqhub.xyz/cross-servers)与[合盟规划](https://xddqhub.xyz/alliance-planner)。

## 系统架构

Node.js 处理 HTTP 请求、权限和任务调度。常规查询直接读取 SQLite，跨服目录由 Worker 线程构建，规划求解在独立的 Python 进程中执行。

```mermaid
flowchart TB
    Web["React Web"] -->|"/local-data/*"| API["Node.js HTTP"]
    Mini["微信小程序"] -->|"/api/mini/data/*"| API
    API --> Query["数据查询"]
    API --> Worker["跨服目录 Worker"]
    API --> Queue["规划任务队列"]
    Query --> DB[("SQLite")]
    Worker --> DB
    Worker --> Index["山头与区服索引"]
    Queue -->|JSON| Solver["Python 求解器"]
```

| 模块 | 技术与职责 | 源码入口 |
| --- | --- | --- |
| [Web](src/) | React 19、TypeScript、Vite。wouter 管理路由，页面按需加载，Recharts 绘制趋势图。 | [路由](src/App.tsx) · [数据客户端](src/localData/client.ts) |
| [微信小程序](miniapp/) | 原生 JS、WXML、WXSS。独立渲染页面，服务端将允许的小程序请求映射到共用业务路由。 | [页面配置](miniapp/app.json) · [请求层](miniapp/services/api.js) · [接口映射](server/miniDataPaths.ts) |
| [服务端](server/) | Node.js 原生 HTTP 与 Connect 风格中间件。开发环境由 Vite 挂载，生产环境独立运行，两者复用 `createWendingtaiApplication`。 | [开发入口](vite.config.ts) · [生产入口](server/index.ts) · [应用装配](server/application.ts) |
| [共享模块](shared/) | Web 和服务端共用 TypeScript 类型与计算函数；小程序通过契约测试校验关键行为。 | [规划契约](shared/alliancePlanner.ts) · [统计函数](shared/mergeSimulation.ts) · [双端测试](miniapp/planningParity.test.ts) |
| [数据与计算](runtime/scripts/) | Python 负责历史入库、数据准备与规划求解。Node 通过 `node:sqlite` 查询持久化记录。 | [历史库](runtime/scripts/history_db.py) · [数据准备](runtime/scripts/planner_local_data.py) · [规划引擎](runtime/scripts/alliance_planner/xddq_planner/) |

## 关键设计

### 流式搜索

[服务端](server/http/jsonLineStream.ts)通过 NDJSON 逐行发送搜索结果。写入缓冲区满时等待 `drain`，连接断开时通过 `AbortSignal` 取消后续工作。[Web 客户端](src/localData/searchProgress.ts)用 `TextDecoder` 增量解码 UTF-8，保留尚未收齐的行，因此中文字符和 JSON 记录可以跨多个网络分块传输。

### 跨服目录缓存

[目录构建器](server/crossProjectionEngine.ts)将区服索引、成员归属和历史记录合并成可直接查询的目录。[缓存层](server/crossProjectionCache.ts)合并并发重算请求，并把工作交给 [Worker 线程](server/crossProjectionRunner.ts)。[版本标识](server/crossProjectionVersion.ts)区分数据变化和区服拓扑变化：前者允许后台刷新，后者使旧目录失效。构建完成后再次核对拓扑版本，避免过期任务覆盖新结果。

### 精确数值计算

[合区模拟](server/crossMergeSimulation.ts)用十进制字符串传输战力，排序时用 `BigInt` 比较，避免超出 JavaScript 安全整数范围后丢失精度。[属性榜单](server/localRankings.ts)将十进制数拆为整数系数和小数位数，[比较均值](server/combatRankingDecimals.ts)时统一精度并交叉相乘，排序不受展示舍入影响。

### 异步规划

同一用户重复提交相同请求时，[任务管理器](server/alliancePlannerJobs.ts)返回仍在处理的任务 ID。[有界队列](server/alliancePlannerQueue.ts)控制并发，任务取消后要等子进程退出才释放名额。

执行前，服务端核对输入版本。Node 与 Python 通过[标准输入输出](server/plannerJsonProcess.ts)交换 JSON，并限制处理时间和报文大小。[求解器](runtime/scripts/local_alliance_planner.py)对完整候选方案独立回放。服务端[校验结果](server/alliancePlannerRunner.ts)后才[保存方案](server/alliancePlannerSaved.ts)，未完成或取消的任务不会覆盖上一次成功结果。

## 本地开发

推荐 **Node.js 24 LTS**、npm 与 **Python 3.12+**。在仓库根目录执行以下命令。首组测试使用本地测试数据，无需业务数据库。

```sh
npm ci
npm test -- --run server/crossProjectionCache.test.ts src/localData/searchProgress.test.ts miniapp/planningParity.test.ts
```

Python 环境与规划测试（PowerShell）：

```powershell
python -m venv .venv
$env:XDDQ_PYTHON = (Resolve-Path .\.venv\Scripts\python.exe).Path
& $env:XDDQ_PYTHON -m pip install -r requirements.txt
& $env:XDDQ_PYTHON -m unittest discover -s runtime/scripts -p "test_local_alliance_planner.py"
```

> 仓库内的[基础索引](samples/)只提供山头与区服对照。业务数据库、模型配置和账号资料保留在独立运行环境。`XDDQ_RUNTIME_ROOT` 指定运行目录；若脚本与数据分开存放，另设 `XDDQ_SCRIPTS_ROOT` 指向 [runtime/scripts/](runtime/scripts/)。

### 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 在已配置数据的本地副本启动 Web 和 API，访问 [127.0.0.1:5199](http://127.0.0.1:5199/)。 |
| `npm test -- --run miniapp` | 运行小程序逻辑与接口契约测试。真机联调请用微信开发者工具导入 [miniapp/](miniapp/)。 |
| `npm run build` | `tsc -b` 检查类型，Vite 构建 `dist/`，esbuild 将 Node 服务与 Worker 打包到 `dist-server/`。 |
| `npm run preview` | 在 4199 端口预览静态构建，不启动业务 API。 |
| `npm run start:server` | 运行构建后的 Node API，默认监听 `127.0.0.1:5199`，与开发服务择一启动。 |

## 维护与发布

日常开发使用 [dev](https://github.com/xinz87071-sudo/xddqchaxun/tree/dev)，验收后合入 [main](https://github.com/xinz87071-sudo/xddqchaxun/tree/main)。网站由[发布工具](deploy/README.md)独立部署，微信小程序通过开发者工具单独上传。

[文档与测试索引](docs/README.md) · [架构详解](SYSTEM_ARCHITECTURE.md) · [安全说明](SECURITY.md) · [部署与恢复](docs/DEPLOYMENT_AND_RECOVERY_HANDOFF.md)
