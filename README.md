<p align="center">
  <img src="public/images/wendingtai-avatar-256.webp" width="96" height="96" alt="问鼎台">
</p>

<h1 align="center">问鼎台 · 寻道大千</h1>

<p align="center">查妖盟与成员数据，看九幽分组，推演合区后的阵容与入盟安排。</p>

<p align="center">
  <a href="https://xddqhub.xyz/">进入网站</a> ·
  <a href="https://xddqhub.xyz/cross-servers">跨服查询</a> ·
  <a href="https://xddqhub.xyz/jiuyou">九幽战场</a> ·
  <a href="miniapp/README.md">微信小程序</a> ·
  <a href="docs/README.md">开发文档</a>
</p>

## 从哪里开始

| 想解决的问题 | 入口 | 可以看到什么 |
| --- | --- | --- |
| 这周哪些妖盟进步最快？ | [排行榜](https://xddqhub.xyz/rankings) | 按山头和统计周期筛选，比较妖盟战力、平均属性和属性增幅 |
| 一名成员最近提升了多少？ | [搜索](https://xddqhub.xyz/search) → 妖盟详情 | 点击成员查看战力与属性历史；进入妖盟趋势，比较同一时段内各成员的提升 |
| 两名玩家的差距在哪里？ | [玩家属性对比](https://xddqhub.xyz/player-compare) | 跨妖盟选择 2–4 人，或对比同一玩家的两个日期；可对比 54 项属性，并导出数据或图片 |
| 下次合区可能遇到谁？ | [跨服](https://xddqhub.xyz/cross-servers) → 合区预览 | 对照两个位面的妖盟战力榜，自选成员组成模拟妖盟 |
| 新成员什么时候能入盟？ | [合盟规划](https://xddqhub.xyz/alliance-planner) | 按成员点名，设置本盟保护、容量与合区日期，查看分期安排、评级人数变化和预计总战力 |
| 九幽这周打谁？ | [九幽战场](https://xddqhub.xyz/jiuyou) | 查本周分组、月度积分、战区战力榜和已发布的下周分组预测 |

### 模拟妖盟和合盟规划有什么区别？

**模拟妖盟看阵容，合盟规划看入盟顺序和时间。** 例如，两个 16 合位面准备升到 32 合：

1. 在跨服页打开两边对应的「32 合预览」。模拟妖盟默认选择当前位面战力前 65 人，也可以切换到对面、双位面合榜，或按妖盟点名。
2. 比较几套阵容的总战力、人均战力、平均增减伤、强弱疗和评级分布。预估合区评级时，先对两个位面中有有效评级的成员统一排名，再看选中的 65 人分别落在哪一档。
3. 确定想招募的人后，在合盟规划里选定本盟和合区日期，点名外盟成员并保护本盟成员。规划会按各期名额安排腾位和入盟，对面成员最早在合区当日重新评级后入盟。

> 预估结果不会改写游戏数据。缺失的属性不按零计算，未确认的评级不当作云游。至尊线和九幽分组预测供参考，最终以游戏内结果为准。

## 网页与微信小程序

网站「问鼎台」和微信小程序「云数推演」共用后端。绑定同一网站账号后，个人积分、趋势显示偏好和已保存的合盟方案可以跨端使用。

- **跨服浏览**：微信登录后可免费浏览跨服列表。打开合区预览不扣分，查看模拟阵容分析沿用属性对比的积分规则。
- **积分访问**：同一账号对同一内容首次扣分后，5 分钟内重复查看免扣。完整合盟规划面向会员和管理员。
- **管理端**：网站管理员可维护妖盟目录、评级、九幽分组和公告，查看数据更新与任务进度。

## 仓库地图

| 目录 | 职责 | 从这里读起 |
| --- | --- | --- |
| [src/](src/) | React、TypeScript 网页端 | [页面路由](src/App.tsx) · [业务页面](src/pages/) · [属性对比](src/features/playerCompare/) |
| [miniapp/](miniapp/) | 原生微信小程序，独立上传和审核 | [页面清单](miniapp/app.json) · [导入与联调](miniapp/README.md) |
| [server/](server/) | Node.js API、权限、数据查询与任务调度 | [生产入口](server/index.ts) · [应用装配](server/application.ts) |
| [shared/](shared/) | 网页与服务端共用的类型和业务规则 | [合盟规划](shared/alliancePlanner.ts) · [合区预览](shared/mergePreview.ts) |
| [runtime/scripts/](runtime/scripts/) | Python 数据处理、历史入库与规划计算 | [历史库](runtime/scripts/history_db.py) · [规划计算](runtime/scripts/local_alliance_planner.py) |
| [samples/](samples/) | 维护中的山头与区服索引 | [山头](samples/mountains.json) · [区服](samples/regions.json) |
| [deploy/](deploy/) | 服务配置、代码同步与发布 | [部署与恢复](docs/DEPLOYMENT_AND_RECOVERY_HANDOFF.md) |

## 本地开发

建议使用 **Node.js 24 LTS**、npm 和 **Python 3.12+**。在仓库根目录打开 PowerShell，激活项目的 Python 虚拟环境后执行：

```powershell
git status -sb
npm ci
python -m pip install -r requirements.txt

# 快速检查合区预览、合盟规划和小程序，再构建网站与服务端
npm test -- --run server/alliancePlannerScope.test.ts server/crossMergeSimulation.test.ts miniapp/planningParity.test.ts
npm run build
```

**运行网站**：在已安装依赖并配置数据的本地运行副本中执行 `npm run dev`，打开 [127.0.0.1:5199](http://127.0.0.1:5199/)。开发服务器复用网站 API；`npm run preview` 只预览静态构建，不能代替后端联调。

**运行小程序**：用微信开发者工具导入仓库中的 [miniapp/](miniapp/) 目录，不要导入仓库根目录或 5199 副本。首页、原生页面和接口域名见[小程序说明](miniapp/README.md)。

> Git 只分发源码、测试和维护用索引。克隆仓库不会得到线上名册、数据库或账号配置。请勿把本地运行副本的 `runtime/` 整体复制到仓库，也不要用源码目录覆盖运行数据。

## 分支与发布

| 分支 | 用途 |
| --- | --- |
| [main](https://github.com/xinz87071-sudo/xddqchaxun/tree/main) | 默认分支，保存通过验收的发布基线 |
| [dev](https://github.com/xinz87071-sudo/xddqchaxun/tree/dev) | 网站、后端和小程序的日常开发分支 |
| [rollback-jiuyou-patches](https://github.com/xinz87071-sudo/xddqchaxun/tree/rollback-jiuyou-patches) | 保留九幽历史补丁，供追溯，不作为日常开发或发布入口 |

在 `dev` 修改并测试，按需同步到本地 5199 验收，再合入 `main`。**推送 GitHub、部署网站和上传微信小程序是三件独立的事。** 线上版本以运行中的发布记录为准，微信版本以公众平台发布记录为准。

[文档导航](docs/README.md) · [系统架构](SYSTEM_ARCHITECTURE.md) · [安全说明](SECURITY.md) · [部署与恢复](docs/DEPLOYMENT_AND_RECOVERY_HANDOFF.md)
