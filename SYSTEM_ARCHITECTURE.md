# 问鼎台系统架构

## 部署拓扑

```text
浏览器
  |
  | HTTPS :443
  v
Nginx 或 Caddy
  |-- / 与静态资源 ----------> /srv/wendingtai/dist
  |-- /api/* -----------------+
  |-- /local-data/* ----------+--> 127.0.0.1:5199 独立 Node HTTP API 服务
  |-- /local-admin/* ---------+
  `-- /healthz ---------------+
                                  |-- SiteAuthService
                                  |-- 本地 JSON 读取/采集任务
                                  |-- 明确白名单的只读上游请求
                                  `-- 审计与告警

SQLite（独立挂载）
  |-- xddq_history.sqlite3：妖盟、成员、每日历史
  `-- site_auth.sqlite3：用户、会话、妖盟会员

Systemd timers
  |-- SQLite Backup API -> runtime/backups/backup-*/ + manifest.json
  `-- 02:00 Asia/Shanghai -> full alliance update -> full member update
```

应用进程不直接监听公网地址。Nginx/Caddy 负责 TLS、静态文件、安全头和第一层请求限制，应用层再次执行 Host、Origin、请求体、认证、权限和限流检查。

## 前端

- React 19 + TypeScript + Vite
- `wouter` 客户端路由
- Axios 同源 API 客户端，统一启用 `withCredentials`
- HttpOnly Cookie 会话，前端 JavaScript 无法读取 Token
- 主题偏好只在 localStorage 保存 `light/dark`，不保存身份凭据

主要路由：

- `/`：登录后的首页
- `/rankings`：游客前十，登录用户完整榜单
- `/cross-servers`：跨服与妖盟入口
- `/search`：妖盟、成员、跨服搜索
- `/guild/cross/:regionId/:unionId`：自有数据妖盟详情
- `/guild/:id`：白名单兼容妖盟详情
- `/login`、`/register`、`/me`：账号流程
- `/admin`：管理员工作台

## 服务端

当前服务端由 `server/application.ts` 创建的 Connect 兼容中间件链注册，按顺序处理：

1. `wendingtai-security`：安全头、Host、Origin/CORS、请求体声明和健康检查。
2. `xddq-local-data`：本地数据、采集任务和管理员接口。
3. `xddq-api-proxy`：登录注册、本地账号权限及固定上游白名单。

`server/siteAuth.ts` 使用 Node SQLite 驱动保存用户和会话：密码通过带随机盐的 scrypt 派生，会话使用 256 位随机 Token，数据库只存 SHA-256 Token 哈希。

`server/security.ts` 负责请求边界与限流，`server/auditLog.ts` 负责脱敏审计和 Webhook 告警。
`server/http/` 负责可独立测试的 HTTP 响应、安全中间件和 middleware 装配；装配顺序固定为安全边界、业务本地数据、账号 API，避免路由拆分时绕过安全检查。

`server/index.ts` 是生产入口，只使用 Node 的 `http` 模块监听回环地址；构建阶段由 esbuild 打包为 `dist-server/index.mjs`。Vite 仅用于本地开发和前端构建，开发服务器复用 `server/application.ts`，生产进程不加载 Vite、PostCSS 或 Vite 开发依赖。

## 权限模型

| 角色 | 权限 |
|---|---|
| 游客 | 仅查看排行榜前十和登录注册页 |
| 普通用户 | 妖盟总战力榜前十、个人中心及按服务端裁剪的基础信息 |
| 妖盟会员 | 完整排行榜、联盟筛选、搜索、跨服、成员明细、趋势、对比与导出 |
| 管理员 | 全部会员权限，加采集任务、账号维护、会员续费和安全状态 |

会员有效期以妖盟为单位。绑定到同一 `region_id + union_id` 的有效成员账号共享该妖盟会员状态。

## 数据流

```text
runtime/scripts/*.py
  |-- 渠道登录与游戏会话
  |-- 妖盟/成员采集
  |-- 每日去重与最新快照
  v
runtime/outputs/*.json + xddq_history.sqlite3
  v
/local-data/* API
  v
React 页面
```

账号、密码、登录材料和管理员种子位于 `runtime/secrets/` 或服务器指定的绝对路径，不进入前端包、审计日志或上游请求。

## 外部依赖边界

主榜单、跨服、自有妖盟和成员数据读取本机采集结果。旧数字妖盟详情仍可通过固定的只读白名单访问配置中的上游站点；不存在任意路径、任意方法或任意域名的通用代理。

## 运维

- `deploy/systemd/wendingtai.service`：以非 root 用户运行 `dist-server/index.mjs`、只写 `runtime/`、启用 systemd 沙箱。
- `deploy/systemd/wendingtai-backup.timer`：每日数据库一致性备份。
- `deploy/systemd/wendingtai-daily-collection.timer`：按 `Asia/Shanghai` 每日 02:00 串行启动全量妖盟战力和成员采集。该任务使用持久 `runtime/`、保留成员采集的跨北京时间日期停止条件，并与管理员手动全量入口共享 `runtime/locks/daily-collection.lock`，避免并发重叠。
- `deploy/scripts/check_health.mjs`：检查 `/healthz`。
- `deploy/scripts/release.mjs`：从已推送的干净 Git 提交创建候选版本，在备份后以 `/srv/wendingtai/current` 原子切换；健康检查失败时恢复上一版本。运行数据始终保留在 `/srv/wendingtai/runtime`，不随候选包替换。
- `deploy/cloudflare/cache-rules.json`：只缓存 HTML 导航外壳 60 秒，明确排除 API、本地数据、管理接口和健康检查。
- 管理员页 `/local-admin/security/status`：查看数据库、输出、运行任务、审计、备份和告警状态。
- Nginx/Caddy 只能选一个作为公网入口；应用端口不得在防火墙中对公网开放。
