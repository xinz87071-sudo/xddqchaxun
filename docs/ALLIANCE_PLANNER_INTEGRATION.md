# 合盟规划：接入与验收说明

更新日期：2026-11-04（Asia/Shanghai）。本说明记录工程集成，不代替真实数据和模型的业务验收。

## 1. 页面与权限

- 入口：会员导航“合盟规划”、本盟详情按钮及 `/alliance-planner`。
- 普通会员仅能规划当前绑定本盟；管理员可明确选择试点妖盟。所有权限在后端复核，不依赖前端隐藏。
- 页面先显示本站数据日期、当月评级、范围完整性、模型/规则状态和具体阻塞原因；数据检查未通过，不展示部分名册。
- 人数模式生成同评级平均战力的虚拟目标，仅供情景测算；点名模式使用所选本站成员。结果与JSON都标注模式及名额来源。
- 卡增长默认**每30天1.5%**，按实际天数线性折算，可调整。这是用户控制情景，不是全体自然成长率；少涨战力不自动视为储备。
- 保护成员的含义是“不退盟、不安排卡增长”。不会在页面暗中改变核心语义。

## 2. 计算与安全边界

链路：登录/会员和来源校验 → 只读可信范围快照 → 已批准的本站策略 → 有界Python worker → fresh快照的独立回放 → 白名单结果。

- 纯计算内核位于 `runtime/scripts/alliance_planner/xddq_planner/`，来源及原始/本地哈希见同级 `SOURCE.json`。原项目保留未修改。
- 不复制原项目的 `data.py`、联网CLI、外站参数或缓存；数据适配及worker不出站联网。
- 已修复快速路径绕过准备检查、越界评级/负索引、未知回放事件和默认模型静默回退；容量、名额、唯一ID和完整评级均严格检查。
- 本站成长、五档评级和名额/结算规则显式注入搜索及独立回放；生产不沿用原包经验常量。
- 成功主方案和备选方案均独立回放。输出是预算内已找到的可行方案，不宣称全局最优；预算耗尽不等于数学无解。
- 战力按整数字符串及Python大整数处理，不经过JS浮点数；禁止客户端提交原始成员池、模型或脚本路径。
- 数据库只读事务构建完整快照，版本绑定数据/范围/模型哈希；启动任务时重新核验。原始角色ID仅留服务端，页面与worker使用HMAC public ID。
- 任务归属以登录用户ID绑定；管理员可查看必要诊断，但不能取消他人任务。普通会员绑定变更后不能继续读取旧盟任务。
- 全局一个活动任务，准备阶段也占用；默认搜索5秒、最多10秒、外层30秒。取消和关闭须等实际子进程退出才释放占用。
- POST请求体64KiB；worker输入4MiB、输出2MiB，快照输出2MiB；单行上限显式匹配。任务内存最多64条/1小时，重启清空。

## 3. 接口

均位于现有同源鉴权、安全和限流链路内，不绕过mini-token访问限制。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/local-data/alliance-planner/readiness` | 只读准备报告 |
| GET | `/local-data/alliance-planner/members` | 完整且数据合格的public-ID名册；可显式确认四档quota |
| POST | `/local-data/alliance-planner/jobs` | 严格参数、重新预检后计算；未就绪返回blocked任务 |
| GET | `/local-data/alliance-planner/jobs/:id` | 有权限的任务状态与结果 |
| DELETE | `/local-data/alliance-planner/jobs/:id` | 取消自己的任务 |

名额未知不会填经验值。手动确认仅替代当前quota，不绕过成员来源、日期、评级、总体覆盖或模型检查；修改名额后页面要求重新预检。

## 4. 模型状态：已经训练不等于已经启用

2026-11-04定向核读既有离线报告：

`D:/桌面/xddq妖盟网页/outputs/alliance_server_model_20261103/daily_growth_20261104/reports/TRAINING.md`

- 来自已下载服务器只读快照，接受11,326,435条每日观测；本轮没有重新下载或训练该批数据。
- 1/7/14/28天最终留出MAPE为0.578% / 2.023% / 3.428% / 6.377%，同覆盖不增长基线为0.609% / 2.565% / 4.655% / 9.065%。这不是与参考站的准确率比较。
- 四份仍是 `enabled=false`、`eligible_for_planner=false` 的候选。28天留出只有六个起点，不等于自然月或多月安排已验证；历史观测增长也不是已识别的无控制因果潜能。
- 当前策略合同为显式战力区间及精确日跨度因子、四个评级排名前缀及规则版本；超支持范围/未知跨度停算，不外推填空。核心不支持真实下降，因此拒绝下降因子，而非篡改真实训练标签。
- 模型还须具备训练/留出时间顺序、范围、验证报告哈希和管理员明确确认；不得把上述四候选自动换格式后启用，也不得将1.5%当作自然成长模型。

模型读取路径为 `runtime/config/alliance_planner_models.json` 和 `runtime/outputs/alliance_planner/models/`。本次**不创建真实启用配置、不放入合成批准模型**。未就绪是正常保护结果，不是用默认值绕过的程序故障。

## 5. 验证证据

证据根（Git忽略）：

`D:/桌面/xddqchaxun/.worktrees/alliance-preflight-20261103/artifacts/alliance-planner-integration-20261104/`

- Python：移植纯核61项，数据/策略38项，worker11项，原项目离线回归62项通过。包含真实日历推进、大整数、禁网、非零控增长、独立回放及非法输入。
- HTTP：真实application、临时SQLite与真实Python worker，验证无模型blocked、仅临时合成批准模型ready→成功→回放、撤销恢复blocked，以及断连/关闭回收；未改真实runtime。
- 页面：blocked/default1.5、人数/点名/保护、手动quota、轮询/取消/导出及100人分批展示。
- 浏览器：独立headless Edge，1440桌面/390手机、明暗主题，结果来自真实worker的合成输入；报告 `fixtureOnly=true`、`realDatabase=false`，无横向溢出或pageerror。不是对真实用户数据的规划效果验收。
- 主线程审查新增文件及全量差异。指定GPT-6 Luna审查启动返回模型不受支持（404），没有独立审查结果，不静默替换模型。
- 最终固定代码单worker全仓：**306文件通过、2170项通过、7项跳过**，636.45秒，见 `full-vitest-acceptance-serial.log`。构建/类型检查通过，lint退出0（仍有仓库既存warnings），差异空白检查通过。
- 前序失败日志保留：修复3项接线/换行静态测试不一致、请求mode数组类型宽松，以及HTTP夹具过快轮询触发真实40次/分钟限流；没有提高生产限流。重型评级HTTP原main单worker基线2项通过；最终使用单worker、60秒测试级上限避免并发干扰，不改变生产30秒硬上限或业务断言。
- 同步工具已用一次性Git/文件夹具验证覆盖前备份、新文件清单、hash校验、保护目录、已知上次同步及拒绝无关副本改动；不操作真实数据库。源码合回与实际副本收据在第6节追加。
- 随后main出现fc2bb39管理员端更新；保留并合入隔离分支，审查application/rateLimit重叠段后再次全仓通过：**306文件、2175项通过、7项跳过**，629.31秒，见 `full-vitest-combined-main.log`；组合版本构建和lint通过。上述2170项是合入前的历史验收计数。

复验（PowerShell，代码源或隔离worktree）：

```powershell
$env:PYTHONIOENCODING='utf-8'
$env:PYTHONPATH='runtime/scripts/alliance_planner'
python -B -m unittest discover -s runtime/scripts/alliance_planner/tests -p 'test_*.py'
Remove-Item Env:PYTHONPATH
python -B -m unittest discover -s runtime/scripts -p 'test_planner_*.py'
python -B -m unittest discover -s runtime/scripts -p 'test_local_alliance_planner.py'
npx vitest run --maxWorkers=1 --testTimeout=60000 --hookTimeout=30000 --reporter=dot
npm run build
npm run lint
git diff --check
```

## 6. 集成与运行副本边界

- 唯一代码源：`D:/桌面/xddqchaxun`；运行副本：`D:/桌面/问鼎台5199`。
- 仅按本功能提交清单定向同步，先备份已存在文件、记录新增文件及SHA-256，再核验副本一致；不使用可能覆盖无关差异的全量同步。
- 保护 `runtime/data`、`config`、`outputs`、`secrets`、`cache`、`logs`、`backups`，不拷贝候选私有缓存，不运行迁移或采集。
- 不发布线上，不自动启动/重启5199；文件同步、构建通过、进程加载、真实业务就绪分别报告。未启动不能称为真实服务已加载。

实际交付记录（2026-11-04）：

- 功能提交4e3d195，保留并行main更新后，源码main已整合到ba58f4a；交付记录追加提交不改变已验证功能代码。
- 70个本功能文件已定向同步：59个新增、11个覆盖前备份，所有目标文件及11份原文件备份SHA-256逐一核对通过。
- 主备份：`D:/桌面/问鼎台5199/.local-code-backups/20261104-140940-alliance-planner/`，含 `manifest-before.json`、`manifest-after.json`。交付记录的后续同步仍先备份，独立收据保留在同一备份根。
- 保护目录首轮元数据检查因Windows目录大小在0/4096间不稳定而未通过。只读差分确认653处全为目录size，文件大小/模式/mtime无变化；修正口径后29,374项复核前后哈希一致，零文件重拷贝，见 `20261104-141228-alliance-planner/manifest-after.json`。未将原失败隐去，且从未复制保护目录。
- 5199没有启动，线上没有发布；本轮真实模型启用数为0。真实数据与模型不合格时仍blocked。

## 7. 采集评级准入补强（2026-11-05）

- 合盟规划仅允许使用当月有效游戏采集评级；人工评级、上月评级、未证明来源及合区失效评级不能替代。游戏评级0是合法云游，不当作缺失。
- 详情页没有任何显示评级时不提供规划按钮。按钮只作入口提示，不作为准入授权；即使显示了人工评级，直接进入规划页、手动确认名额或管理员访问也不能绕过后端真实评级和完整性检查。
- 页面明确展示上述规则。缺评级时禁用开始规划，不提交任务；服务层在数据检查失败时不释放部分名单或可执行输入，即使模型已经批准、底层读者错误地返回了部分快照也一样。
- 已有完整范围、当天快照、参考池和模型门槛继续保留，不通过缩小参考池让有评级的单个妖盟冒充总体完整；没有自动启用真实模型、采集或发布线上。
- 新增回归先红后绿；最终全仓306个文件、2178项通过、7项跳过，耗时480.04秒；Python数据/策略39项通过，构建及lint退出0（保留原有warnings）。真实HTTP夹具验证先成功计算，再移除采集评级后名单被阻塞，旧快照加手动名额的直接POST不能再次计算。
- 本轮测试及同步操作证据目录：`D:/桌面/xddq妖盟网页/outputs/server_to_5199_20261104/`。服务器数据同步独立以该目录的`FINAL_DATA_VERIFICATION.json`为验收，不以代码回归或文件下载进度代替已安装验证。

## 8. 服务器业务数据同步验收（2026-11-05）

- 2026-11-05 00:36:56（Asia/Shanghai）在5199实际数据上完成验收。历史库为2026-11-04 15:02:09创建的SQLite online backup，最新日记录为2026-11-04，不标成11月5日数据。
- 历史库3,748,139,008字节，11,697,094条每日历史；11月70,949条有效采集评级。源快照及安装副本`quick_check`通过，原始库SHA-256为`f0eca6a29f2a48b6ec9d051de6f191c1a2a9349f42aae8a08c0cc7df253f9dea`。
- 当前网站所需513个业务文件逐一验证：360个安装、153个内容相同保留，包含当前成员/妖盟采集、参考池、合区及发现目录、公共samples、九幽和概览业务数据。附属SQLite库也使用online backup，不直接复制活动WAL库。
- 完整持久化历史库已复制；服务器上重复的旧采集中间文件未全部搬运，也未清除本地独有历史档案。最新数据文件及当天采集证据一起同步，不以旧目录替代新库的范围证据。
- 旧历史主库、WAL及SHM三份原件在`D:/桌面/问鼎台5199/.local-data-backups/20261105-003055-server-history/`；其余17份覆盖前原件在`D:/桌面/问鼎台5199/.local-data-backups/20261105-003324-server-business/`，均有逐文件清单及hash。替换主库前已隔离旧sidecars。
- 本地账号库、登录材料、secrets和config哈希前后一致，5199未启动，未启用真实模型，也未发布服务器代码；本轮拥有的两个远端临时目录均已删除。
- 原始数据库按`region_id + union_id`统计的评级覆盖不是当前合区投影后的实际可规划数量；有评级仍须通过成员、当天快照、参考池和模型检查。详见`FINAL_DATA_VERIFICATION.json`和两份`*-install-receipt.json`。
