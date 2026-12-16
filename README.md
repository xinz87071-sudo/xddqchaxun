# 问鼎台 · 网站、后端与微信小程序

**仙途漫漫 · 战力问鼎** — 合区版图、妖盟排行、本盟驾驶舱。

## 版本与目录

- `main` 对应网站生产基线；日常开发使用 `dev`。先用 `git status -sb` 核对分支，旧日期工作目录不作为开发入口。
- 统一源码目录为 `D:\桌面\xddqchaxun`。网站在 `src/`，后端在 `server/`，共享代码在 `shared/`。
- 微信开发者工具导入此仓库的 [miniapp](miniapp/README.md) 目录，不要导入旧工作树或 5199 副本。小程序需单独构建、审核和发布。
- `D:\桌面\问鼎台5199` 仅用于本地运行与验收，不直接在副本上开发。同步使用已确认提交的源码，不覆盖数据库、运行配置、密钥或采集结果。这些运行资料不随 Git 仓库分发。

> 自建前端客户端；请仅使用你有权使用的旗舰成员账号。

## 功能

| MVP | 能力 |
|-----|------|
| **1** | 登录 / 会话 · 本盟详情 · 成员战力表（排序/筛选）· 离盟列表 |
| **2** | 妖盟战力历史曲线 · 至尊线预测 · 成员个人历史 · xlsx 导出（本盟 / 32 / 64 合区） |
| **3** | 五类排行榜 · 综合搜索 · 首页 Top10 + 全站统计 |

## 启动

```powershell
cd 'D:\桌面\问鼎台5199'
npm install
npm run dev
```

默认 **http://127.0.0.1:5199**（`vite.config.ts` 固定 IPv4，避免只监听 `[::1]`）。
**不要用 5173**（本机常被其它服务占用）。

`/api/*` 由自定义中间件转发到 `https://xddq.lwwusgnn.cn`。运行资料默认均从本目录读取：

```text
runtime/outputs/  跨服快照和采集任务状态
runtime/scripts/  采集、登录材料刷新和历史库脚本
runtime/secrets/  私密账号资料与本地管理员资料
runtime/data/     SQLite 历史数据库
samples/          山头范围配置
```

## 独立导出跨服妖盟总战力

该脚本不经过网页，也不采集成员数据，只使用已有登录 JSON 获取每个跨服常规妖盟榜前三名：

```powershell
cd 'D:\桌面\问鼎台5199\runtime\scripts'
python collect_cross_union_power.py
```

结果写入 `runtime/outputs/cross_union_power_latest.xlsx` 和 `cross_union_power_latest.csv`，同时保留带时间戳的文件。只处理指定跨服时可追加：

```powershell
python collect_cross_union_power.py --account-id cross-371
```

表格包含每条数据的采集时间；妖盟总战力在 XLSX 中按文本保存，避免超大整数被 Excel 改写。若登录 JSON 失效，脚本会调用现有登录材料刷新流程后重试该跨服。

```bash
npm run build    # 类型检查 + 生产构建
npm run preview  # 预览 dist
```

## 登录

使用旗舰成员站内账号。整合后的交接说明和接口清单位于 `docs/source/`。
登录会话使用 `HttpOnly; Secure; SameSite=Lax` Cookie，前端不会读取或持久化 Token。

## 目录结构

```
src/
  api/          # axios 客户端、类型、接口封装
  auth/         # AuthContext
  components/   # Layout、成员表、战力展示
  pages/        # 首页 / 登录 / 妖盟 / 排行榜 / 搜索
  utils/        # 大数战力、日期等
```

## 相关文档

- [`docs/source/API清单.md`](docs/source/API清单.md) — 接口与字段
- [`samples/`](samples/) — 真实响应样例
- [`docs/source/交接.md`](docs/source/交接.md) — 项目交接资料

## 说明 / 限制

- 战力为大数字符串，展示用万/亿/兆，排序用 `BigInt`
- 成员历史用 **站内 member.id**，不是游戏 `role_id`
- **未做**：激活码、游戏号绑定、考核编辑、admin
