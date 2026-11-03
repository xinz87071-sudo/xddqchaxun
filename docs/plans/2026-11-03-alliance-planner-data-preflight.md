# 问鼎台合盟规划 · 本站数据预检 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付不联网、不改库的本站数据预检 CLI 和受保护的 readiness 接口，能正确解释所选妖盟为何可准备数据或必须停算。

**Architecture:** 服务端沿用当前实际合区解析，构建可信范围与已知妖盟目录；通过有界 stdin JSON 子进程读取一致的只读 SQLite 视图及本站采集证据。数据准备与模型可用性分开报告；本阶段没有已启用本地模型，因此整体规划状态保持 blocked，不启动搜索或采集。

**Tech Stack:** TypeScript、Node.js（现有生产构建 target=node22）、Python 3.12+ 标准库 sqlite3/unittest、Vitest。当前本机核验版本为 Node v24.14.1、Python 3.12.10；不安装额外依赖。

**Spec:** `D:/桌面/xddqchaxun/docs/local-alliance-planner-design-20261103.md`（2026-11-03 已获用户批准）。

## Global Constraints

- 唯一代码源为 `D:/桌面/xddqchaxun`；测试通过后，再检查差异并同步到 `D:/桌面/问鼎台5199`。
- 只使用问鼎台自有采集数据、有效游戏评级和本站建立的模型。
- 不调用外站接口，不复制外站成长样本、至尊比例或其他经验参数，不以外站结果兜底。
- 按“数据预检 → 本地模型校验 → 页面接入”推进；首版只对检查通过的范围开放。
- 缺数据或缺合格模型时明确停算；不填造评级、不将缺失评级解释为云游。
- 不自动启动全站采集，不登录游戏，不执行游戏内接人、踢人或资源操作。
- 本阶段不训练/启用模型、不复制计算核、不新增规划表单、不提供 POST 搜索任务、不同步运行副本。
- SQLite 必须 `mode=ro` + `PRAGMA query_only=ON`，禁止连接时建库、建表、迁移或调用 `history_db.connect_db()`。
- 禁止读取账号凭据；规划配置路径只来自服务端运行配置，浏览器不能提交路径或原始数据池。
- Python/TS 测试仅写临时夹具和隔离 runtime；真实库核查只读，运行产物不提交 Git。
- 战力仅为十进制整数字符串；评级 `rate` 为 0 云游至 4 至尊；未知值保留 null。
- `docs/superpowers/` 被仓库忽略，本计划放在现有受版本管理的 `docs/plans/`，不改忽略规则。

## 0. 里程碑、文件图与执行纪律

完整路线：`D:/桌面/xddqchaxun/docs/plans/2026-11-03-alliance-planner-roadmap.md`。本计划仅执行阶段 A；模型及页面详细计划以本阶段稳定合同和报告为输入，不在此冒充已细化。

所有下列代码路径均相对于绝对代码根 `D:/桌面/xddqchaxun`。执行命令在该代码根运行，不能在 5199 副本直接改代码。

| 文件 | 单一职责 | 任务 |
| --- | --- | --- |
| `shared/alliancePlanner.ts` | 脱敏 public readiness 类型、阻塞码 | 1 |
| `runtime/scripts/planner_test_support.py` | 只供测试的临时库/采集证据工厂 | 1 |
| `runtime/scripts/planner_local_data.py` | 只读快照、评级、来源分类、CLI | 2、3 |
| `runtime/scripts/test_planner_local_data.py` | Python 只读及来源回归 | 1、2、3 |
| `server/alliancePlannerScope.ts` | 当前合区、目录分母与可信证据封装 | 4 |
| `server/plannerJsonProcess.ts` | 有界 JSON stdin/stdout 协议和进程清理 | 5 |
| `server/alliancePlannerDataRunner.ts` | 固定 Python 预检命令和运行配置 | 5 |
| `server/alliancePlannerReadiness.ts` | 数据/模型门槛、版本、脱敏结果 | 6 |
| `server/alliancePlannerRoutes.ts` | 本盟/管理员权限与 GET 路由 | 7 |
| 对应 `server/*.test.ts` | 各模块单元回归 | 各任务 |
| `server/alliancePlannerHttp.test.ts` | 隔离应用端到端 HTTP 验收 | 7 |
| `server/application.ts` | 挂载新 handler，复用现有运行配置 | 7 |
| `server/http/rateLimit.ts` | 独立 readiness 读取 bucket | 7 |
| `docs/ALLIANCE_PLANNER_DATA_READINESS.md` | 工具用法、阻塞含义和运维边界 | 8 |

执行前使用 `superpowers:using-git-worktrees` 检查或建立隔离 worktree；不把未提交改动清空。执行时按以下顺序逐项审查，而不是同时写全部文件。

每个任务遵循：失败测试 → 确认 RED 原因正确 → 最小实现 → GREEN → 审查差异 → 仅提交该任务文件。每个任务的提交命令均省略无关文件，禁止 `git add .`。

Sol 负责本计划的合同与整合。独立 worker 必须遵守用户指定的 GPT-6 Luna 路由，明确任务名、文件所有权、输入输出、验收标准，禁止派生子代理；写入 worker 使用独立 worktree 或不重叠文件。该模型此前返回不支持错误，恢复前不能静默替换模型；选择主线程执行时按任务顺序操作。此计划的自检由主线程完成，不假称存在 worker 审阅。

---

## 1. 任务间接口合同

### 1.1 Public contract（Task 1 负责定义）

```ts
export type PlannerIssueCode =
  | 'stale_snapshot' | 'scope_unresolved' | 'pool_incomplete'
  | 'roster_mismatch' | 'rating_missing' | 'rating_invalidated'
  | 'quota_unknown' | 'growth_unavailable' | 'rating_model_unavailable'
  | 'rule_profile_unverified' | 'snapshot_changed'

export interface PlannerTarget { regionId: number; unionId: string }
export interface PlannerIssue { code: PlannerIssueCode; message: string; count?: number }
export interface PlannerReadiness {
  status: 'ready' | 'blocked'
  dataState: 'ready' | 'blocked'
  asOfDay: string
  dataDay: string | null
  ratingMonth: string
  target: PlannerTarget
  snapshotVersion: string | null
  counts: {
    expectedGuilds: number | null
    completeGuilds: number
    activeMembers: number
    ratedMembers: number
    ownMembers: number
    backfillPoints: number
    projectedPoints: number
    unprovenPoints: number
  }
  populationEvidence: 'known-catalog-only' | 'game-total-confirmed' | 'unresolved'
  models: { growth: 'unavailable'; rating: 'unavailable'; rules: 'unverified' }
  issues: PlannerIssue[]
}
```

本阶段 models 的字面量刻意只允许不可用状态：没有阶段 B 的模型注册/验证合同，不解析任何文件里的 `validated: true`。这不是成功分支占位，而是当前证据下正确的拒绝合同。阶段 B 通过审查后才扩展类型。

### 1.2 Internal scope（Task 4 在 `server/alliancePlannerScope.ts` 定义）

```ts
export interface PlannerScopeEnvelope {
  target: PlannerTarget
  asOfDay: string
  ratingMonth: string
  catalogVersion: string
  scopeKey: string
  physicalBounds: { sequenceKey: string; bid: number; eid: number } | null
  sourceRegionIds: number[]
  guilds: Array<{
    unionId: string
    sourceRegionIds: number[]
    homeServerId: number | null
    expectedMembers: number | null
    disposition: 'active' | 'failed' | 'unavailable'
    queriedAt: string | null
  }>
  currentQuota: [number, number, number, number] | null
  populationEvidence: PlannerReadiness['populationEvidence']
  issues: PlannerIssue[]
}
```

范围内失败目标不能从 guilds/分母中删除。`unavailable` 只有同批次游戏不可用证据才能从活跃目标分母排除，否则按 failed/未知处理。目录未知或分母未知用 null，不用 0。显示补齐边界不能作为实际物理范围证明。

### 1.3 Internal reader protocol（Task 2 定义 Python 运行时校验，Task 5 定义 TS 类型）

请求由固定命令行配置传入 DB 与证据根；stdin 只含 `schemaVersion: 1`、`operation: 'scope-audit'` 和 scope。独立 CLI 的 `summary` 子命令无需 scope，但只能生成库存诊断，不返回 ready。

```ts
export interface PlannerDataAudit {
  schemaVersion: 1
  dataDay: string | null
  snapshotVersion: string
  dataState: 'ready' | 'blocked'
  counts: PlannerReadiness['counts']
  issues: PlannerIssue[]
}
```

一次性协议响应只有一行 JSON：`{type:'result', value:PlannerDataAudit}` 或 `{type:'error', code:string}`。错误不得回传异常全文、路径、SQL、凭据、成员原始 ID 或个人明细。正常 blocked 报告退出码 0；参数错误退出码 2；库/查询错误退出码 1，后端依协议码映射，不能只根据退出码当作空数据。

### 1.4 固定函数与资源策略

- Python：`open_readonly(db_path: Path) -> sqlite3.Connection`；`audit_scope(db_path: Path, scope: dict, evidence_root: Path, *, timeout_seconds: float = 28.0) -> dict`；`classify_point(*, backfilled: bool, projected: bool, observed: bool) -> str`；`eligible_growth_intervals(points: list[dict]) -> list[dict]`；`summary_inventory(db_path: Path) -> dict`；`main(argv: list[str] | None = None) -> int`。
- Task 4：`buildPlannerScope(input: { target: PlannerTarget; asOfDay: string; catalog: CurrentRegionCatalog; catalogVersion: string; fullUnionPool: FullUnionPoolArtifact }) -> PlannerScopeEnvelope`。当前类型从 `src/localData/types.ts` 导入。
- Task 5：`runPlannerJsonProcess(command: string, args: string[], input: unknown, options: { cwd: string; signal?: AbortSignal; timeoutMs: number; maxInputBytes: number; maxOutputBytes: number }) -> Promise<unknown>`；`createPlannerDataRunner(config: { python: string; scriptPath: string; dbPath: string; evidenceRoot: string; cwd: string }) -> { audit(scope: PlannerScopeEnvelope, signal?: AbortSignal): Promise<PlannerDataAudit> }`。
- Task 6：`createPlannerReadinessService(deps: { resolveScope(target: PlannerTarget, asOfDay: string): Promise<PlannerScopeEnvelope>; audit(scope: PlannerScopeEnvelope, signal?: AbortSignal): Promise<PlannerDataAudit>; currentDay(): string; readSourceVersion(): Promise<string> }) -> PlannerReadinessService`。该模块同时导出以下服务类型：

```ts
export interface PlannerReadinessService {
  inspect(target: PlannerTarget, signal?: AbortSignal): Promise<PlannerReadiness>
  close(): Promise<void>
}
```

`close()` 幂等：先拒绝新 inspect，再取消本服务活动 AbortController，并等待当前 inspect/子进程清理完成；没有活动任务时立即完成。不得把已发送终止信号当作进程已回收。

- Task 7：`createAlliancePlannerRouteHandler(options: { inspect: service.inspect; resolveTarget: (user, url) => Promise<PlannerTarget>; sendJson; allowRead; audit }) -> async ({req,res,url,user}): Promise<boolean>`。req/res 为 Node HTTP 类型，user 使用本站角色及本盟标识；具体参数类型在该模块完整声明，不扩散 any。
- I/O 上限：stdin 64 KiB、stdout 累计 2 MiB、单行 512 KiB；单任务外层 30 秒，Python 查询 28 秒。全局同时一个预检 worker，忙时 409；取消必须终止并回收子进程。
- HTTP 限流：独立 bucket `alliance-planner-readiness`，每分钟 40 次，与现有 ownGuildTrendRead 的运维量级一致，不共享桶。该数字是资源配置，不是模型门槛。

---

### Task 1: 冻结 public 合同与临时夹具

**Files:**
- Create: `shared/alliancePlanner.ts`
- Create: `runtime/scripts/planner_test_support.py`
- Create: `runtime/scripts/test_planner_local_data.py`
- Create: `server/alliancePlannerContract.test.ts`

**Interfaces:**
- Consumes：第 1 节已冻结合同及现有 `history_db.init_db(conn)`（仅测试创建库）。
- Produces：public 类型；测试上下文管理器 `planner_fixture() -> Iterator[PlannerFixture]`，其中 fixture 有 `db_path: Path`、`evidence_root: Path`、`scope: dict`；fixture 只位于 TemporaryDirectory。

- [x] **Step 1: 写失败的合同测试。**

```ts
import { describe, expect, it } from 'vitest'
import type { PlannerReadiness } from '../shared/alliancePlanner.ts'
describe('planner public contract', () => {
  it('distinguishes data readiness from a publishable model', () => {
    const value = {
      status: 'blocked', dataState: 'ready', asOfDay: '2026-11-03',
      dataDay: '2026-11-03', ratingMonth: '2026-11',
      target: { regionId: 101, unionId: 'test-a' }, snapshotVersion: 'fixture',
      counts: { expectedGuilds: 2, completeGuilds: 2, activeMembers: 3,
        ratedMembers: 3, ownMembers: 2, backfillPoints: 0,
        projectedPoints: 0, unprovenPoints: 0 },
      populationEvidence: 'known-catalog-only',
      models: { growth: 'unavailable', rating: 'unavailable', rules: 'unverified' },
      issues: [{ code: 'growth_unavailable', message: '暂无已校验的本站成长模型' }],
    } satisfies PlannerReadiness
    expect(value.status).toBe('blocked')
    expect(value.dataState).toBe('ready')
  })
})
```

- [x] **Step 2: 运行 RED。**

Run：`node node_modules/vitest/vitest.mjs run server/alliancePlannerContract.test.ts`，随后 `node node_modules/typescript/bin/tsc -b --pretty false`。

Expected：缺少 shared 模块/类型导致失败；若仅类型导入被 Vitest 擦除，tsc 必须确认 RED，不把运行时通过误作类型已验证。

- [x] **Step 3: 写入第 1.1 节完整类型，建立小型 fixture。**

```python
from contextlib import closing, contextmanager
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory
import sqlite3
from history_db import init_db

@dataclass
class PlannerFixture:
    db_path: Path
    evidence_root: Path
    scope: dict

@contextmanager
def planner_fixture():
    with TemporaryDirectory(prefix='planner-fixture-') as directory:
        root = Path(directory)
        db_path = root / 'history.sqlite3'
        with closing(sqlite3.connect(db_path)) as connection:
            with connection:
                init_db(connection)
        evidence = root / 'evidence'
        evidence.mkdir()
        scope = {
            'target': {'regionId': 101, 'unionId': 'test-a'},
            'asOfDay': '2026-11-03', 'ratingMonth': '2026-11',
            'catalogVersion': 'synthetic-catalog-v1', 'scopeKey': 'synthetic-scope',
            'physicalBounds': {'sequenceKey': 'fixture', 'bid': 310001, 'eid': 310016},
            'sourceRegionIds': [101], 'guilds': [], 'currentQuota': None,
            'populationEvidence': 'known-catalog-only', 'issues': [],
        }
        yield PlannerFixture(db_path, evidence, scope)
```

该基础工厂故意是空库/未知目录；Task 2 在同一测试支持文件增加 `seed_current_scope(fixture) -> None`，生成 2 个已知妖盟、3 个角色、同日成功采集证据、3 条有效月评级及完整名额。所有名字使用“合成测试”，战力包含 `9007199254740993123`，任何报告不得称其为真实数据。

- [x] **Step 4: 运行 GREEN 与类型检查。**

在 `test_planner_local_data.py` 中加入夹具本身的测试，使本任务独立可验收：

```python
import unittest
from planner_test_support import planner_fixture

class PlannerFixtureTests(unittest.TestCase):
    def test_fixture_is_disposable_and_not_a_real_runtime(self):
        with planner_fixture() as fixture:
            root = fixture.db_path.parent
            self.assertTrue(fixture.db_path.is_file())
            self.assertEqual(fixture.scope['catalogVersion'], 'synthetic-catalog-v1')
            self.assertNotIn('问鼎台5199', str(root))
        self.assertFalse(root.exists())
```

Run：上述 Vitest + tsc，以及 `python -B -m unittest discover -s runtime/scripts -p test_planner_local_data.py -v`。确认 fixture 构造没有访问真实 runtime；新增类型无 Number 战力字段。

- [x] **Step 5: 审查并提交。**

Run：`git diff --check`；仅 stage 本任务 4 个文件，commit `test: define local planner readiness contracts`。

### Task 2: 只读 SQL、当前名册与有效月评级

**Files:**
- Create: `runtime/scripts/planner_local_data.py`
- Modify: `runtime/scripts/planner_test_support.py`
- Modify: `runtime/scripts/test_planner_local_data.py`

**Interfaces:**
- Consumes：scope JSON、已存在的历史库、本站证据根；真实评级复用 `history_db.query_monthly_rated_members(conn, month)`，仅传入只读连接，不调用写库入口。
- Produces：`open_readonly`、`audit_scope`、`summary_inventory`；返回 1.3 节 PlannerDataAudit，不输出个人明细。

- [x] **Step 1: 写失败测试，包含不存在数据库及真实只读限制。**

```python
import sqlite3
import unittest
from contextlib import closing
from pathlib import Path
from planner_test_support import planner_fixture
from planner_local_data import open_readonly, audit_scope

class PlannerReadonlyTests(unittest.TestCase):
    def test_missing_database_is_not_created(self):
        with planner_fixture() as fixture:
            missing = fixture.db_path.parent / 'missing.sqlite3'
            with self.assertRaises(FileNotFoundError):
                open_readonly(missing)
            self.assertFalse(missing.exists())

    def test_connection_rejects_writes(self):
        with planner_fixture() as fixture:
            with closing(open_readonly(fixture.db_path)) as connection:
                with self.assertRaises(sqlite3.OperationalError):
                    connection.execute('create table forbidden(value text)')

    def test_unknown_catalog_is_not_an_empty_ready_guild(self):
        with planner_fixture() as fixture:
            result = audit_scope(fixture.db_path, fixture.scope, fixture.evidence_root)
            self.assertEqual(result['dataState'], 'blocked')
            self.assertIn('pool_incomplete', {x['code'] for x in result['issues']})
```

再增加参数化夹具用例：同日完整数据可使 dataState ready；旧日期 stale；成员缺失/重复/同人战力不一致 roster_mismatch；月评级缺失 rating_missing；合区失效 rating_invalidated；原始 status.rate=4 但当月无真实证据仍视为缺失；真实 rate=0 正确保留；未知名额 quota_unknown。

- [x] **Step 2: 运行 RED。**

Run：`python -B -m unittest discover -s runtime/scripts -p test_planner_local_data.py -v`。

Expected：首次因缺少 planner_local_data 模块失败；不得用真实库去造失败。

- [x] **Step 3: 实现只读连接和单事务核查。**

```python
def open_readonly(db_path: Path) -> sqlite3.Connection:
    resolved = db_path.resolve()
    if not resolved.is_file():
        raise FileNotFoundError('planner_database_unavailable')
    connection = sqlite3.connect(resolved.as_uri() + '?mode=ro', uri=True, timeout=3)
    connection.row_factory = sqlite3.Row
    connection.execute('PRAGMA query_only=ON')
    connection.execute('BEGIN')
    return connection
```

audit_scope 的操作顺序固定为：校验 scope/日期/字段类型 → 只读打开 → 检查所需表/列 → 安装 monotonic 查询期限 → 同事务读取 → 回滚/关闭只读连接 → 形成去敏报告。缺库、缺核心表、损坏库、查询超时抛安全错误；不能伪造成 blocked 空盟。

查询以 sourceRegionIds/unionId 的参数化条件及实际物理范围约束为基础：

```python
def active_members(connection, region_ids, union_id):
    ids = sorted(set(region_ids))
    if not ids:
        return []
    placeholders = ','.join('?' for _ in ids)
    return connection.execute(
        f'''SELECT player_id, server_id, region_id, union_id, last_power, last_seen_at
            FROM member_union_status
            WHERE region_id IN ({placeholders})
              AND union_id = ? AND departed_at IS NULL''',
        [*ids, union_id],
    ).fetchall()
```

同日来源核查分别读取 `member_daily_history` 和 `member_union_collection_runs`；月评级调用只读的 `query_monthly_rated_members`，按角色和冻结归属关联，不能使用 daily.rate/status.rate 补评级。检查当月失效截点时复用 `rating_merge_epochs.get_rating_cutoff` / `rating_validity_sql` 的既有规则，不另写较松规则。

`seed_current_scope` 使用临时库中的真实 schema，参数化插入 3 个角色及匹配采集证据。无完整分母/expectedMembers 时不能把匹配到的数量当作目标总数。已知游戏空盟只有 expectedMembers=0 且有同批次成功空列表证据才成立。

snapshotVersion 为查询所用数据、目录版本及必要元信息的 canonical JSON SHA-256；不能使用单独的文件 mtime 作为内容身份。summary_inventory 只返回范围/计数/月份，完全不列成员。

- [x] **Step 4: 运行 GREEN 与相关评级回归。**

Run：预检 unittest，以及 `python -B -m unittest discover -s runtime/scripts -p test_history_db_rating_merge.py -v`。

Expected：全部通过；用 fixture 库的 SHA-256、表清单、行数前后对比证明未改库。生产并发库不使用易受并发影响的全文件 hash 作为唯一写入证明。

- [x] **Step 5: 审查并提交。**

仅提交本任务 3 个文件，commit `feat: audit planner data with read-only snapshots`。

### Task 3: 来源过滤与成长区间诊断

**Files:**
- Modify: `runtime/scripts/planner_local_data.py`
- Modify: `runtime/scripts/planner_test_support.py`
- Modify: `runtime/scripts/test_planner_local_data.py`

**Interfaces:**
- Consumes：成员日记录、backfill/projection 审计键，以及本站原始成功采集产物的正面来源证据。
- Produces：`classify_point`、`eligible_growth_intervals`；audit_scope 的去敏来源计数。不产生拟合参数或已验证模型。

- [x] **Step 1: 写失败测试，防止“没有审计行即实测”。**

```python
from planner_local_data import classify_point, eligible_growth_intervals

def test_point_requires_positive_observation_proof(self):
    self.assertEqual(classify_point(backfilled=False, projected=False, observed=False), 'unproven')
    self.assertEqual(classify_point(backfilled=True, projected=False, observed=True), 'backfill')
    self.assertEqual(classify_point(backfilled=False, projected=True, observed=True), 'projection')
    self.assertEqual(classify_point(backfilled=False, projected=False, observed=True), 'observed')

def test_neither_side_of_a_derived_endpoint_is_a_growth_sample(self):
    points = [
        {'playerId': 'synthetic', 'at': '2026-08-15T12:00:00+08:00', 'power': '100', 'source': 'observed', 'scopeKey': 'one'},
        {'playerId': 'synthetic', 'at': '2026-08-16T12:00:00+08:00', 'power': '110', 'source': 'projection', 'scopeKey': 'one'},
        {'playerId': 'synthetic', 'at': '2026-08-17T12:00:00+08:00', 'power': '125', 'source': 'observed', 'scopeKey': 'one'},
    ]
    self.assertEqual(eligible_growth_intervals(points), [])
```

这些函数测试放入 unittest.TestCase 方法中。另测负增长、同一时间、逆序时间、角色不同、scopeKey 不同、超大整数；负增长只列诊断，不置零变成有效样本。

- [x] **Step 2: 运行 RED。**

Run：`python -B -m unittest discover -s runtime/scripts -p test_planner_local_data.py -v`。Expected：缺少函数或错误纳入派生端点导致失败。

- [x] **Step 3: 实现确定性分类和相邻区间。**

```python
def classify_point(*, backfilled: bool, projected: bool, observed: bool) -> str:
    if backfilled:
        return 'backfill'
    if projected:
        return 'projection'
    return 'observed' if observed else 'unproven'
```

eligible_growth_intervals 按 playerId 和带时区时间排序，只检查原始相邻记录，不先过滤派生记录再跨过它连接两点；任一端不是 observed、范围不一致、间隔非正或增量为负均排除。有效区间返回字符串 `deltaPower`、整数 `elapsedSeconds`、训练可用的开始战力及两端时间，不在本阶段四舍五入成增长率。

正面实测证据必须和 `(player_id, recorded_at, fight_power, scope)` 精确匹配，并来自本站受信任根下的成功采集内容；只有 summary 数量、last_seen_at 或不存在 provenance 都不够。JSON/gzip 只读取服务端固定证据目录中的目标文件，拒绝路径越界、符号链接越界及过大解压内容；不能递归扫描 secrets 或任意本机目录。

旧版本产物无法证明来源时计入 unprovenPoints。审计表存在但字段不兼容时返回 schema 不支持；不存在来源审计表时不能假定全库干净。补齐/外推重叠键计数先去重，避免重复膨胀。当日规划基准本身是派生值或无法获得实测证明时，返回 roster_mismatch，不让 dataState ready；仅旧历史来源未知时报告成长样本缺口，不把它伪装成当前名册缺失。

- [x] **Step 4: 运行 GREEN，验证不联网。**

在测试中 patch `socket.create_connection`、`urllib.request.urlopen` 为抛 AssertionError；运行上述 unittest，所有正例/阻塞例仍通过。fixture 中派生审计记录及真实日历史内容前后保持相同。

- [x] **Step 5: 审查并提交。**

仅提交本任务 3 个文件，commit `feat: exclude derived planner history intervals`。

### Task 4: 实际合区与完整性分母适配

**Files:**
- Create: `server/alliancePlannerScope.ts`
- Create: `server/alliancePlannerScope.test.ts`

**Interfaces:**
- Consumes：`CurrentRegionCatalog`、`FullUnionPoolArtifact` 和安全目标；复用 `createCurrentRegionGuildResolver`，不改既有合区归属规则。
- Produces：`buildPlannerScope` 与第 1.2 节内部类型。

- [x] **Step 1: 写失败测试锁定失败目标仍在分母内。**

```ts
import { describe, expect, it } from 'vitest'
import type { FullUnionPoolArtifact, CurrentRegionCatalog } from '../src/localData/types.ts'
import { buildPlannerScope } from './alliancePlannerScope.ts'
describe('planner scoped inventory', () => {
  it('preserves failed guilds instead of shrinking the pool', () => {
    const region = { id: 101, sourceRegionIds: [101], unionIds: ['test-a', 'test-b'],
      name: '合成测试', displayName: '合成测试', sortOrder: 1, bid: 310001, eid: 310016,
      minSid: 1, maxSid: 16, size: 16, bandLabel: '16合', sequenceKey: 'fixture' }
    const catalog = { regions: [region], currentBySourceId: new Map([[101, region]]) } as CurrentRegionCatalog
    const fullUnionPool: FullUnionPoolArtifact = { status: 'partial', results: [
      { status: 'success', union_id: 'test-a', source_region_id: 101, server_id: 310001, member_count: 2 },
      { status: 'failed', union_id: 'test-b', source_region_id: 101, server_id: 310002 },
    ] }
    const scope = buildPlannerScope({ target: { regionId: 101, unionId: 'test-a' },
      asOfDay: '2026-11-03', catalog, catalogVersion: 'synthetic', fullUnionPool })
    expect(scope.guilds.map(x => x.unionId)).toEqual(['test-a', 'test-b'])
    expect(scope.guilds.find(x => x.unionId === 'test-b')?.disposition).toBe('failed')
    expect(scope.populationEvidence).toBe('known-catalog-only')
  })
})
```

fixture 的 CurrentRegionCatalog 省略字段仅限该单元测试，不让生产代码接收不完整 catalog。追加共享源 region 对应两个实际范围、重复归属、无 bid/eid、只有 exportBoundarySource、旧 unavailable/缺 queried_at、缺 member_count、原始字符串名额和 rate 顺序的测试。

- [x] **Step 2: 运行 RED。**

Run：`node node_modules/vitest/vitest.mjs run server/alliancePlannerScope.test.ts`。Expected：缺模块/函数。

- [x] **Step 3: 实现范围与清单转换。**

```ts
const resolver = createCurrentRegionGuildResolver(input.catalog)
const region = resolver(input.target.regionId, input.target.unionId)
if (!region || region.bid == null || region.eid == null || !region.sequenceKey) {
  return {
    target: input.target, asOfDay: input.asOfDay,
    ratingMonth: input.asOfDay.slice(0, 7), catalogVersion: input.catalogVersion,
    scopeKey: createHash('sha256').update(JSON.stringify([
      input.catalogVersion, input.target.regionId, input.target.unionId,
    ])).digest('hex'),
    physicalBounds: null, sourceRegionIds: region?.sourceRegionIds.slice() ?? [],
    guilds: [], currentQuota: null, populationEvidence: 'unresolved',
    issues: [{ code: 'scope_unresolved', message: '实际服范围尚无法唯一确认' }],
  }
}
```

本片段位于 buildPlannerScope 函数体；createHash 从 `node:crypto` 导入，resolver 从既有 regionMergeProjection 导入。不按 minSid/maxSid、显示编号或唯一成功妖盟猜实际范围。

完整实现使用同一 resolver 确定各目录行的归属；范围内 success/failed/未证实 unavailable 全部保留。来源别名去重但不把同名妖盟合并。公开完整目录和全量游戏总体分别标记，不将 fullUnionPool.status='ok' 自动解释为总体已证明。

当前名额从目标的 `grade_list` 按 rate 4、3、2、1 提取 `limit`：四档必须都有合法非负整数；任一缺失则 null，不取 current/成员计数，不补默认 `[2,3,5,5]`。本阶段不声称已验证名额转移规则。

- [x] **Step 4: 运行 GREEN 和合区相关回归。**

Run：新增 scope 测试，以及 `node node_modules/vitest/vitest.mjs run server/regionMergeProjection.test.ts server/currentRegionBoundaryHttp.test.ts`；若某文件在执行时被重命名，先定位同职责测试并记录实际命令，不静默跳过。

- [x] **Step 5: 审查并提交。**

仅提交本任务 2 个文件，commit `feat: resolve planner scopes without shrinking coverage`。

### Task 5: 有界 JSON 进程与预检 runner

**Files:**
- Create: `server/plannerJsonProcess.ts`
- Create: `server/plannerJsonProcess.test.ts`
- Create: `server/alliancePlannerDataRunner.ts`
- Create: `server/alliancePlannerDataRunner.test.ts`
- Modify: `runtime/scripts/planner_local_data.py`（仅 CLI/协议）
- Modify: `runtime/scripts/test_planner_local_data.py`（协议测试）

**Interfaces:**
- Consumes：第 1.4 节固定函数签名；Python 路径、脚本路径、库及证据根由服务端配置注入。
- Produces：stdin JSON 适配、单结果 schema 校验、超时/取消/输出限额和安全错误；不修改现有 jsonLineProcess，避免影响搜索等旧消费者。

- [x] **Step 1: 写失败测试，先证明 stdin 通道有效。**

```ts
import { expect, it } from 'vitest'
import { runPlannerJsonProcess } from './plannerJsonProcess.ts'
it('writes one strict JSON input and parses one bounded result', async () => {
  const script = `let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>{const x=JSON.parse(s);console.log(JSON.stringify({type:'result',value:x}));});`
  const result = await runPlannerJsonProcess(process.execPath, ['-e', script],
    { power: '9007199254740993123' }, { cwd: process.cwd(), timeoutMs: 1000,
      maxInputBytes: 65536, maxOutputBytes: 2097152 })
  expect(result).toEqual({ type: 'result', value: { power: '9007199254740993123' } })
})
```

再以 Node 子进程夹具测试：stderr 私密文本不出现在 Error.message；超时后进程不存活；AbortSignal 已取消不 spawn；stdin 超限不 spawn；一条无换行大输出被终止；两条 result/非法 JSON/非零退出/错误 schema 拒绝。

- [x] **Step 2: 运行 RED。**

Run：`node node_modules/vitest/vitest.mjs run server/plannerJsonProcess.test.ts server/alliancePlannerDataRunner.test.ts`。

- [x] **Step 3: 实现新 helper，接入固定 Python 命令。**

```ts
const child = spawn(command, args, {
  cwd: options.cwd, windowsHide: true, shell: false,
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' },
})
child.stdin.end(JSON.stringify(input) + '\n', 'utf8')
```

spawn 前检查 UTF-8 字节上限和预取消；监听 spawn/error/close/stdin error/stdout/abort，所有终止路径等待 close，清除计时器/监听器并在有需要时强制终止。stderr 只作有界、脱敏服务端诊断，不原样拼入响应。读取窗口按总字节与单行双限额，不能只按字符串长度。

createPlannerDataRunner 固定执行 `python -B <script> scope-audit --db <config.dbPath> --evidence-root <config.evidenceRoot>`；用户输入不得控制 argv 路径。Python 主入口读取一次 stdin，拒绝多余字段、多个 JSON 值、NaN/Infinity、日期不匹配、布尔伪整数和超大内容。成功 value 经 TS 结构校验后才返回，不使用 unchecked `as PlannerDataAudit`。

CLI `summary --db ...` 返回 `reportKind:'inventory-audit'`、数据日期/数量/月份/派生来源计数；不带 ready 声明、不输出角色。任何未知 operation 禁止尝试外部数据层。

- [x] **Step 4: 运行 GREEN 与旧 helper 回归。**

Run：新增 TS/Python 测试及 `node node_modules/vitest/vitest.mjs run server/jsonLineProcess.test.ts`。确认 worker 没有留后台进程。

- [x] **Step 5: 审查并提交。**

仅提交本任务 6 个文件，commit `feat: bound planner preflight process IO`。

### Task 6: 预检服务、版本检查与明确模型阻塞

**Files:**
- Create: `server/alliancePlannerReadiness.ts`
- Create: `server/alliancePlannerReadiness.test.ts`

**Interfaces:**
- Consumes：scope builder、data runner、注入的 Asia/Shanghai 当前日与来源版本函数。
- Produces：`createPlannerReadinessService` 和第 1.4 节 `PlannerReadinessService`；公开响应不包含 raw IDs、路径、SQL 或模型参数。

- [x] **Step 1: 写失败测试，数据 ready 不能绕过模型门槛。**

测试内先构造完整依赖，导入 `vi`、`expect` 和 `createPlannerReadinessService`，不用真实库：

```ts
const counts = { expectedGuilds: 1, completeGuilds: 1, activeMembers: 2,
  ratedMembers: 2, ownMembers: 2, backfillPoints: 0, projectedPoints: 0, unprovenPoints: 0 }
const scope: PlannerScopeEnvelope = {
  target: { regionId: 101, unionId: 'test-a' }, asOfDay: '2026-11-03', ratingMonth: '2026-11',
  catalogVersion: 'synthetic-v1', scopeKey: 'synthetic-scope',
  physicalBounds: { sequenceKey: 'fixture', bid: 310001, eid: 310016 }, sourceRegionIds: [101],
  guilds: [{ unionId: 'test-a', sourceRegionIds: [101], homeServerId: 310001,
    expectedMembers: 2, disposition: 'active', queriedAt: '2026-11-03T10:00:00+08:00' }],
  currentQuota: [2, 3, 5, 5], populationEvidence: 'known-catalog-only', issues: [],
}
const data: PlannerDataAudit = { schemaVersion: 1, dataDay: '2026-11-03',
  snapshotVersion: 'synthetic-data-v1', dataState: 'ready', counts, issues: [] }
const deps = {
  resolveScope: vi.fn(async () => scope), audit: vi.fn(async () => data),
  currentDay: () => '2026-11-03', readSourceVersion: vi.fn(async () => 'v1'),
}
```

类型 PlannerScopeEnvelope 从 Task 4 模块导入，PlannerDataAudit 从 Task 5 模块导入。合成名额不构成真实规则证明，整体 status 仍须 blocked。

```ts
const service = createPlannerReadinessService(deps)
const result = await service.inspect({ regionId: 101, unionId: 'test-a' })
expect(result.dataState).toBe('ready')
expect(result.status).toBe('blocked')
expect(result.issues.map(x => x.code)).toEqual(expect.arrayContaining([
  'growth_unavailable', 'rating_model_unavailable', 'rule_profile_unverified',
]))
expect(result.models).toEqual({ growth: 'unavailable', rating: 'unavailable', rules: 'unverified' })
```

另测版本 v1→v2 返回 snapshot_changed；未知目录仍保留 pool_incomplete；并发第二个 inspect 返回 `planner_busy`；取消释放全局占位；内部异常去敏；UTC 日期跨北京午夜仍使用北京时间。关闭生命周期用以下独立测试，模拟 audit 直到取消才退出：

```ts
it('waits for active cancellation and rejects reads after close', async () => {
  let markStarted!: () => void
  let aborted = false
  const started = new Promise<void>(resolve => { markStarted = resolve })
  const audit = vi.fn((_scope: PlannerScopeEnvelope, signal?: AbortSignal) =>
    new Promise<PlannerDataAudit>((_resolve, reject) => {
      if (!signal) { reject(new Error('missing_abort_signal')); return }
      const stop = () => {
        aborted = true
        reject(Object.assign(new Error('cancelled'), { code: 'planner_cancelled' }))
      }
      signal.addEventListener('abort', stop, { once: true })
      markStarted()
      if (signal.aborted) stop()
    }))
  const service = createPlannerReadinessService({ ...deps, audit })
  const result = service.inspect({ regionId: 101, unionId: 'test-a' })
    .catch(error => error)
  await started
  await service.close()
  await result
  expect(aborted).toBe(true)
  await expect(service.inspect({ regionId: 101, unionId: 'test-a' }))
    .rejects.toMatchObject({ code: 'planner_closed' })
  await service.close()
  expect(audit).toHaveBeenCalledTimes(1)
})
```

- [x] **Step 2: 运行 RED。**

Run：`node node_modules/vitest/vitest.mjs run server/alliancePlannerReadiness.test.ts`。

- [x] **Step 3: 实现有界服务和 public 映射。**

```ts
const modelIssues: PlannerIssue[] = [
  { code: 'growth_unavailable', message: '暂无已校验的本站成长模型' },
  { code: 'rating_model_unavailable', message: '暂无已校验的本站评级模型' },
  { code: 'rule_profile_unverified', message: '规划规则版本尚未核验' },
]
```

inspect 的顺序为：校验目标 → 获取全局占位 → 读取 sourceVersion → 构建 scope → 调 audit → 重读 sourceVersion → 合并与按 code 去重 issues → 从白名单字段构建 public response → finally 释放占位。sourceVersion 应包含 DB/WAL、目录及所用证据文件版本；复用 `readCrossProjectionVersion` 思路，不将其内部路径/parts 对外返回。

服务保存 closed 标记、活动 AbortController 和活动清理 Promise；inspect 在开始及异步边界检查 closed/取消，将调用方 signal 接到该 controller，finally 移除监听。并发占位未释放前拒绝后续请求；close 等待清理 Promise 落定后才返回，不终止其他业务进程。安全错误码至少固定为 `planner_busy`、`planner_closed`、`planner_cancelled`、`planner_unavailable`；handler 只按白名单映射，不公开底层 Error.message。

当前 date 用 `Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date())` 拼为 YYYY-MM-DD，不用机器默认时区。`dataDay` 来自真实数据，不重贴今天日期。modelIssues 在本阶段始终存在，不读取任意 JSON 的 validated 标记，也不触发模型构建。

- [x] **Step 4: 运行 GREEN 与类型检查。**

Run：新增 readiness 测试、scope/runner 测试、`node node_modules/typescript/bin/tsc -b --pretty false`。

- [x] **Step 5: 审查并提交。**

仅提交本任务 2 个文件，commit `feat: expose fail-closed planner readiness`。

### Task 7: 受保护的 GET 路由与应用接线

**Files:**
- Create: `server/alliancePlannerRoutes.ts`
- Create: `server/alliancePlannerRoutes.test.ts`
- Create: `server/alliancePlannerHttp.test.ts`
- Modify: `server/application.ts`（imports、service 构建、已有鉴权后的 handler 挂载、close）
- Modify: `server/http/rateLimit.ts`

**Interfaces:**
- Consumes：readiness service；已有 cookie user、会员校验、实际合区解析和本盟权限；沿用 `resolveGuildTrendTarget` 的目标选择限制并复核解析后的候选 source IDs。
- Produces：`GET /local-data/alliance-planner/readiness`；本功能 URL namespace 内的方法不匹配/未知路径在本地返回，不落入其他代理。

- [x] **Step 1: 写失败的授权测试。**

以现有 `guildOverviewRoutes.test.ts` 的依赖注入/假 req/res 方式建立 fixture。以下为该测试文件的 helper；完整 readiness 合成响应按 Task 1 contract 构造，授权拒绝测试不能调用 inspect：

```ts
type TestUser = { role: 'admin' | 'member' | 'user'; region_id: number; union_id: string } | null
function fixture() {
  const inspect = vi.fn(async () => { throw new Error('inspect_should_not_run') })
  const sendJson = vi.fn()
  const audit = vi.fn()
  const allowRead = vi.fn(() => true)
  const resolveTarget = vi.fn(async (user: Exclude<TestUser, null>, url: URL) => {
    const requested = { regionId: url.searchParams.get('regionId') ?? undefined,
      unionId: url.searchParams.get('unionId') ?? undefined }
    const target = resolveGuildTrendTarget(user, requested)
    if (!target.ok) throw Object.assign(new Error(target.message), {
      status: target.status, code: target.error,
    })
    return { regionId: target.regionId, unionId: target.unionId }
  })
  const handler = createAlliancePlannerRouteHandler({ inspect, sendJson, audit, allowRead, resolveTarget })
  const request = async (method: string, user: TestUser, search = '') => {
    await handler({ req: { method } as IncomingMessage, res: {} as ServerResponse,
      url: new URL('http://127.0.0.1/local-data/alliance-planner/readiness' + search), user })
    const call = sendJson.mock.calls.at(-1)
    return { status: call?.[1], body: call?.[2] }
  }
  return { request, inspect, resolveTarget, allowRead, audit }
}
```

导入 Node HTTP 类型、Vitest vi/it/expect、现有 `resolveGuildTrendTarget` 和新 handler。handler 必须把 resolver 的安全 status/code 异常转换为安全响应，不能把 Error.message 当作未审查的公开错误。完整应用归属核对还在 resolveTarget 的生产适配中执行。

```ts
it('does not read data before authorization', async () => {
  const f = fixture()
  expect((await f.request('GET', null)).status).toBe(401)
  expect((await f.request('GET', { role: 'user', region_id: 101, union_id: 'test-a' })).status).toBe(403)
  expect(f.inspect).not.toHaveBeenCalled()
})
it('does not allow a member to select another guild', async () => {
  const f = fixture()
  const result = await f.request('GET', { role: 'member', region_id: 101, union_id: 'test-a' },
    '?regionId=102&unionId=foreign')
  expect(result.status).toBe(403)
  expect(f.inspect).not.toHaveBeenCalled()
})
```

再测试 admin 显式选择、会员绑定本盟经实际合区重投影仍可访问、共享旧 region 的外盟仍拒绝、缺目标参数、mini token 不能突破既有白名单、限流、库不可用 503、业务 blocked 200、忙 409、非 GET 405、namespace 未知子路由 404。401/403/405/429 都不得调用 SQL worker。

- [x] **Step 2: 运行 RED。**

Run：`node node_modules/vitest/vitest.mjs run server/alliancePlannerRoutes.test.ts server/alliancePlannerHttp.test.ts`。

- [x] **Step 3: 实现 handler 并最小挂载。**

```ts
if (!url.pathname.startsWith('/local-data/alliance-planner/')) return false
if (!user) { sendJson(res, 401, { error: 'authentication_required' }); return true }
if (user.role !== 'member' && user.role !== 'admin') {
  sendJson(res, 403, { error: 'membership_required' }); return true
}
```

先拒绝无权访问，再判断 namespace 内精确路径/方法；精确 readiness 只接受 GET，405 设置 Allow: GET。用 allowRead 处理专用限流，然后 resolveTarget 完成绑定/管理员目标及实际归属检查，最后调用 inspect。不得让 handler 接受 browser 的 dbPath/catalogVersion/asOfDay/ready/model 字段。

挂载在现有 local-data user/premium/miniprogram 安全门之后。scope 的 catalog/full pool 从服务端现有 projection 和配置路径获得，不从另一个站点抓取。Python 配置沿用本站实际解释器解析；配置缺失或 Python<3.12 返回安全的服务不可用，不自动安装。

handler 为 inspect 建立请求级 AbortController；在 `req.aborted` 或 `res.close` 且 `!res.writableEnded` 时取消，正常 GET 请求体读完产生的 req.close 不作取消依据；finally 移除监听。断连后不再 sendJson。`planner_busy` 映射 409，`planner_closed`/`planner_unavailable` 映射 503；仍连接的已取消请求返回 409 和固定 `planner_cancelled` 错误码，不回传异常详情。

应用 `close()` 的既有 Promise.all 接入 `plannerReadinessService.close()`，await 子进程回收；不要清理其他采集/搜索的任务。HTTP 集成用例增加“中途断连取消”和“应用 close 后无活动 worker”，服务单测不能替代真实子进程清理测试。审计只记录目标、状态、issue codes 和版本，不写成员列表、文件路径或 stderr。

HTTP 集成测试用临时 runtime、临时 auth 库和合成 evidence，并禁止出站网络；绝不能在真实 5199 auth 库创建测试账号。

- [x] **Step 4: 运行 GREEN、相邻安全回归及构建。**

Run：新增 routes/http 测试及 `node node_modules/vitest/vitest.mjs run server/guildAccess.test.ts server/currentRatingVisibility.test.ts server/security.test.ts`；再运行 `npm run build`。

Expected：新增接口在 dev 与生产 application 同一路径；未增加前端页面或更改旧采集行为。

- [x] **Step 5: 审查并提交。**

仅提交本任务 5 个文件，commit `feat: add authorized local planner readiness endpoint`。

### Task 8: 本地只读报告、回归与阶段交接

**Files:**
- Create: `docs/ALLIANCE_PLANNER_DATA_READINESS.md`
- Modify: `runtime/scripts/test_planner_local_data.py`（最终只读守卫测试）
- Modify: `server/alliancePlannerHttp.test.ts`（最终 fail-closed/无代理测试）
- Modify: `docs/plans/2026-11-03-alliance-planner-data-preflight.md`（实际执行时填写完成复选框与证据路径）
- Runtime only: 独立 worktree 的 `artifacts/alliance-planner-preflight/`（测试日志、去敏库存报告；不提交）

**Interfaces:**
- Consumes：阶段 A CLI、接口、fixture 回归和前 7 项已提交差异。
- Produces：可独立运行的预检工具、明确的数据缺口报告和进入阶段 B 的样本/字段合同；不是可用真实规划声明。

- [x] **Step 1: 先写验收回归，禁止写库/联网/冒充模型。**

在 Python 测试中给临时只读库设置 authorizer，拒绝写操作；给网络入口打断言。测试方法加入已有 unittest.TestCase，patch 从 unittest.mock 导入：

```python
def test_audit_never_attempts_database_mutation(self):
    with planner_fixture() as fixture:
        writes = []
        connection = open_readonly(fixture.db_path)
        forbidden = {sqlite3.SQLITE_INSERT, sqlite3.SQLITE_UPDATE, sqlite3.SQLITE_DELETE,
                     sqlite3.SQLITE_CREATE_TABLE, sqlite3.SQLITE_DROP_TABLE, sqlite3.SQLITE_ALTER_TABLE}
        def authorize(operation, first, second, database, trigger):
            if operation in forbidden:
                writes.append(operation)
                return sqlite3.SQLITE_DENY
            return sqlite3.SQLITE_OK
        connection.set_authorizer(authorize)
        with patch('planner_local_data.open_readonly', return_value=connection):
            audit_scope(fixture.db_path, fixture.scope, fixture.evidence_root)
        self.assertEqual(writes, [])
```

连接必须由 audit_scope 的 finally 关闭，即使报错也不能泄漏。给网络入口打断言；TS HTTP 测试证明 dataState ready 时整体 status 仍 blocked，未暴露 jobs POST。验证输出不含 `player_id`、`source_path`、`dbPath`、`token` 或成员名字字段。

- [x] **Step 2: 运行目标回归，确认旧行为未被破坏。**

```powershell
$env:PYTHONDONTWRITEBYTECODE='1'
$env:PYTHONIOENCODING='utf-8'
python -B -m unittest discover -s runtime/scripts -p test_planner_local_data.py -v
python -B -m unittest discover -s runtime/scripts -p test_history_db_rating_merge.py -v
node node_modules/vitest/vitest.mjs run server/alliancePlannerContract.test.ts server/alliancePlannerScope.test.ts server/plannerJsonProcess.test.ts server/alliancePlannerDataRunner.test.ts server/alliancePlannerReadiness.test.ts server/alliancePlannerRoutes.test.ts server/alliancePlannerHttp.test.ts
node node_modules/vitest/vitest.mjs run server/guildAccess.test.ts server/currentRatingVisibility.test.ts server/jsonLineProcess.test.ts server/currentRegionBoundaryHttp.test.ts
```

Expected：测试真实运行且全部通过；若有既有失败先归因并记录，不改无关逻辑来凑全绿。

- [x] **Step 3: 只读核查本机 5199 实际库存，不启动服务/采集。**

```powershell
python -B runtime/scripts/planner_local_data.py summary --db 'D:\桌面\问鼎台5199\runtime\data\xddq_history.sqlite3'
```

记录真实输出，而不是写死上轮 9 月统计。命令在明确配置路径上只读；找不到库则报告不可用，不改用源码小库。若需要按范围诊断，使用现有服务端解析器导出的可信 scope，经 stdin 传给 scope-audit；没有可信目录则只报告 scope_unresolved，不手工编造一个可通过的范围。

报告区分：本机副本状态、线上状态未核查、目录完整性、评级月份、实测来源可识别数量、派生/未知来源、未准备模型。若数据与上轮不同，写实际日期和原因，不将内存中的旧统计当作当前事实。

- [x] **Step 4: 最终检查构建与差异，编写运维文档。**

```powershell
npm run build
npm run lint
git diff --check
git status --short
```

文档必须包含：运行配置解析、不安装依赖的 CLI 示例、全部阻塞码、安全错误、只读/不联网约束、当月评级证据来源、派生样本排除规则、阶段 A 不生成模型的事实。用绝对路径指向设计与路线，不嵌入个人明细。

本阶段不运行 sync:local、不启动/重启 5199、不训练模型。构建和接口夹具通过只证明源代码工程链路；实际服务未加载不得称上线。

- [x] **Step 5: 提交阶段交接并复核工作区。**

仅提交本任务的运维文档、计划完成记录和最终守卫测试（不含 runtime 报告），commit `test: verify planner readiness acceptance boundaries`。最终列出：实际测试命令/通过数、提交范围、只读报告路径、仍存在的数据及模型阻塞；报告原始数据库未被本功能修改。

---

## 2. 需求覆盖与本阶段排除

| 已批准设计要求 | 本阶段任务或后续里程碑 |
| --- | --- |
| 本站独立数据、无外站回退 | Tasks 2、3、5、7、8；网络断言 |
| 同日快照、有效评级、合区范围、完整性分母 | Tasks 2、4、6 |
| 派生来源排除、未知来源不算实测 | Task 3 |
| 模型不足停算、数据/模型状态分离 | Tasks 1、6、7；阶段 B 建立真实候选与发布检查 |
| 受限 worker、取消、超时与不透明响应 | Tasks 5、6、7 |
| 本盟/管理员、miniapp 白名单和限流 | Task 7 |
| 本地成长/评级验证、规则/情景接口 | 阶段 B；不得在阶段 A 冒充完成 |
| 人数/点名、保护、搜索、回放、页面 | 阶段 C，依赖 A/B 的固定合同 |
| 定向同步和进程实际加载 | 阶段 D；本阶段不执行 |

## 3. 计划自检与执行选择

- 本计划只产生阶段 A 工作软件；没有把其余里程碑伪装成已给出逐项实现。
- Task 1 的公共类型、Task 4 的内部 scope、Task 5 的 reader protocol 与 Task 6/7 的调用关系使用相同命名。
- 空库、不完整库、旧日库和不存在的库不是同一种结果；只有系统错误返回服务不可用，真实准备缺口通过 blocked 解释。
- 已知目录覆盖、游戏总体、真实评级证据和模型可用性四者不混为一谈。
- 所有代码步骤给出核心实现/测试片段，实际执行须补齐已明确的分支并完成列明回归，不得删用例或以 mock 成功替代真实只读验证。
- 本计划已由用户选择主线程分批执行；8 项任务的完成、例外和验证见第 4 节。复选框表示阶段 A 交付，不表示真实数据或模型已具备，也不是全仓测试/上线声明。

执行方式记录（用户已选择第 1 项，本阶段未使用第 2 项）：

1. 主线程分批执行：使用 executing-plans，严格按任务顺序 TDD，每个任务核对差异；当前不依赖不可用的 worker 模型。
2. 指定 GPT-6 Luna worker 执行：路由恢复可用后，使用 subagent-driven-development，按用户要求的命名/隔离/模型执行，Sol 两阶段审查与最终整合；不静默改用其他模型。

## 4. 阶段 A 执行记录（2026-11-03）

用户明确选择主线程按 8 项任务顺序执行。指定模型此前启动失败，本次没有另换 worker；以下审查均为主线程自审，不冒称独立审阅。

隔离源码：`D:/桌面/xddqchaxun/.worktrees/alliance-preflight-20261103`。
分支：`feat/alliance-preflight-20261103`，起点 `b073564`。
原生 worktree 创建因聊天注册的工作目录范围拒绝源码路径，改用仓库已忽略的 `.worktrees/` 创建 Git linked worktree；未覆盖主目录改动。
复用原源码的 node_modules junction，未安装依赖。下列命令均在该隔离源码目录执行，非运行副本。

### 4.1 任务与提交

| 任务 | 完成内容 | 提交 |
| --- | --- | --- |
| 1 | 冻结 public 合同、测试库与证据夹具 | `340f8c4` |
| 2 | 一致只读连接、同日成员/当月评级预检、严格 CLI | `5ccb044` |
| 3 | 补齐/外推优先分类、未知来源弃权、相邻实测成长区间 | `8c602f5` |
| 4 | union-aware 实际合区、保留失败分母、名额来源 | `f91dd49` |
| 5 | 有界 JSON stdin/stdout、固定命令、进程取消/回收 | `7765013` |
| 6 | 数据与模型门槛分离、版本变化阻塞、脱敏输出 | `2db3bbe` |
| 7 | 鉴权后的本地 GET、独立限流、HTTP/mini/归属保护 | `ca60740` |
| 8 | 最终只读/无网络守卫、真实 HTTP 生命周期验收、只读库存及文档 | 本次阶段交接提交 |

任务 1–7 均按 RED → 最小实现 → GREEN → 差异审查分项提交。任务 8 的验收还发现并修正了生产边界，不是只加测试：

- 同角色同时间多条记录不能任意选作成长端点；旧日期文件不耗尽当天证据读取预算。
- 读取中证据更换返回 snapshot_changed；非零退出仅接受指定退出码上的白名单协议错误。
- 只有真实旧游戏证据被合区 cutoff 排除时才报 rating_invalidated；可信 source aliases 内稳定角色可关联评级，范围外和冲突评级不借用。
- 派生来源查询限制当天、库存去重改用 SQL 聚合，避免全表集合载入；去掉本功能新增 lint warning。
- HTTP 验收使用真实临时 Python worker，覆盖客户端断连后 PID 消失及槽位释放、后续真实预检成功、应用 close 等待 PID 回收；dataState ready 时整体仍 blocked。

边界修复先有失败用例，再修正为通过；最终只补充已有行为的端到端验收不宣称新增生产逻辑。测试写入仅发生在临时目录，未改采集器补来源、历史评级逻辑或真实数据库。

### 4.2 最终验证与已知例外

证据根（Git 忽略）：`D:/桌面/xddqchaxun/.worktrees/alliance-preflight-20261103/artifacts/alliance-planner-preflight/`。

```powershell
$env:PYTHONIOENCODING='utf-8'
$env:PYTHONDONTWRITEBYTECODE='1'
python -B -m unittest discover -s runtime/scripts -p test_planner_local_data.py -v
# 26 项通过，python-preflight.log。

node node_modules/vitest/vitest.mjs run server/alliancePlannerContract.test.ts server/alliancePlannerScope.test.ts server/plannerJsonProcess.test.ts server/alliancePlannerDataRunner.test.ts server/alliancePlannerReadiness.test.ts server/alliancePlannerRoutes.test.ts server/alliancePlannerHttp.test.ts server/guildAccess.test.ts server/currentRatingVisibility.test.ts server/jsonLineProcess.test.ts server/regionMergeProjection.test.ts server/currentRegionBoundaryHttp.test.ts server/security.test.ts server/miniDataPaths.test.ts server/guildOverviewRoutes.test.ts
# 15 文件、100 项通过，typescript-regressions.log。

npm run build
# exit 0，build.log；包含 TypeScript 构建检查。
npm run lint
# exit 0，lint.log；其他文件仍有既存 warnings。
git diff --check
# exit 0。
```

既有 `test_history_db_rating_merge.py`：自然日期 9 通过、1 失败。原 main/b073564 同样复现 `test_partial_fresh_zero_archives_expired_snapshot_and_restores_only_collected_member` 第 139 行 `monthlyUpdated` 预期 1、实际 0；固定 2026-10 的夹具与当前 2026-11 的当月刷新限制冲突。本功能未修改该测试或业务模块。
仅在临时测试进程 mock `rating_merge_epochs._current_shanghai_month` 为 `2026-10` 时 10 项通过。证据分别为 `rating-natural-clock.log`、`rating-main-natural-clock.log`、`rating-fixture-clock.log`；不以固定钟结果替代自然日期失败。未运行全仓测试，不声称全仓全绿或可直接发布。

### 4.3 本机库存和阶段交接

以 `summary --db D:/桌面/问鼎台5199/runtime/data/xddq_history.sqlite3` 重新只读核查：

- 日记录 3,775,929、角色 134,385，日期 2026-08-01 至 2026-09-27。
- 月评级仅 2026-09，9,619 条；补齐键 121,422、外推键 121,511。
- 库查询前后大小 1,148,715,008 bytes，LastWriteTimeUtc 均为 `2026-10-27T02:47:20.1798587Z`；另有只读拒写、authorizer 零写尝试及临时库哈希回归，不以元数据未变作为唯一只读证据。
- 证据为 `local-inventory.json`、`db-file-metadata.json`，仅去敏汇总，不含个人明细。
- 没有可信真实 scope 导出，本次不手工编造参考池；库存不能证明任何实际范围 ready，也不能证明历史数据实测来源已识别。
- 现有 full-member 产物不保证逐条 recorded_at；缺少精确时间证据的点仍为 unproven，未将 mtime/completedAt 当实测。线上数据库状态未核查。

阶段 A 软件交付完成，真实规划仍停算。运维说明为 `D:/桌面/xddqchaxun/.worktrees/alliance-preflight-20261103/docs/ALLIANCE_PLANNER_DATA_READINESS.md`。
未合回 main、未推送、未同步 5199、未启动/重启实际服务、未发布；未训练/启用模型、未采集或登录游戏。隔离分支与证据目录保留供审查。阶段 B/C/D 未执行，不自动进入模型训练或采集。
