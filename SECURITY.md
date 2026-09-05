# 问鼎台安全说明

## 当前状态

本部署包已完成公网入口所需的基础安全加固。应用仍应只监听回环地址，并由 Nginx 或 Caddy 提供唯一公网入口。

| 项目 | 当前实现 |
|---|---|
| HTTPS | Nginx TLS 配置与 Caddy 自动 HTTPS 配置 |
| 登录限流 | 应用层按 IP 8 次/15 分钟，按 IP+用户名 10 次/15 分钟；Nginx 再限速 |
| 注册限流 | 应用层按 IP 5 次/小时；Nginx 再限速 |
| 角色验证限流 | 应用层按 IP 30 次/10 分钟；Nginx 再限速 |
| 高成本业务限流 | 排行榜按 IP 120 次/分钟；跨服全集 `all=1` 12 次/分钟；成员导出 4 次/10 分钟；Nginx 在跨服、导出和九幽写入前再限速 |
| 九幽互动限流 | 押胜负 15 次/10 分钟；发主题 4 次/10 分钟；回复 12 次/10 分钟；点赞 30 次/10 分钟；管理员本地采集包导入 12 次/10 分钟；本机导出 4 次/10 分钟 |
| 会话 | `HttpOnly; Secure; SameSite=Lax` Cookie，服务端只存 Token 哈希 |
| CSRF/CORS | 写请求强制校验 Origin，仅允许配置中的同源/白名单来源 |
| 安全头 | CSP、HSTS、DENY frame、nosniff、Referrer/Permissions/COOP/CORP |
| API 代理 | 仅允许明确列出的旧妖盟只读 GET 路由，未知 `/api/*` 默认拒绝 |
| 请求约束 | Host 白名单、64 KiB 请求体上限、上游响应上限和超时 |
| 审计 | 登录、注册、角色验证、密码修改、会员续费和管理员写操作写入 JSONL |
| 告警 | 重复登录失败、限流和 5xx 可发送 Webhook，5 分钟同类告警冷却 |
| 备份 | 每日 SQLite 在线一致性备份、完整性校验、SHA-256 清单和保留期清理 |
| 依赖审计 | Vite 仅作为开发/构建依赖；候选版本构建后执行 `npm prune --omit=dev`，生产服务只运行打包的 Node API；完整 `npm audit` 为 0 |

本地九幽采集包导入只接受管理员会话和严格 JSON 白名单字段。账号、密码、账号标识、Token、登录材料、设备字段、审核状态、阵营与发布状态均不属于导入格式；重复导入只允许补充游戏累计积分和结算结果。本机采集包导出仅在非生产环境的 `127.0.0.1` 或 `localhost` Host 开放，下载前再次校验包结构和大小。

## 会话与请求边界

- 浏览器不再把会话 Token 写入 localStorage，也不发送 Authorization Header。
- 登录和注册响应不包含 Token，只通过 `Set-Cookie` 建立会话。
- 服务端只接受 `wendingtai_session` Cookie；登出会删除服务端会话并立即过期 Cookie。
- 生产环境必须设置 `WENDINGTAI_COOKIE_SECURE=true` 和 `WENDINGTAI_REQUIRE_ORIGIN=true`。
- `WENDINGTAI_TRUST_PROXY=true` 只适用于应用前方确有本机反向代理的部署。
- Nginx 会覆盖客户端传入的 `X-Forwarded-For`，应用读取代理写入的最右侧地址，防止伪造 IP 绕过限流。

## API 白名单

保留的固定上游兼容路由全部为只读 GET：

- `/api/guild/:id`
- `/api/guild/:id/members`
- `/api/guild/:id/departed-members`
- `/api/guild/:id/member-changes`
- `/api/guild/:id/power-history`
- `/api/guild/:id/supreme-prediction`
- `/api/guild/:id/export`
- `/api/guild/member/:id/history`

代理不会转发本站 Cookie、Authorization 或其他登录材料，重定向被拒绝，响应限制为 20 MiB。其他 `/api/*` 必须由本地明确处理，否则返回 `api_endpoint_not_allowed`。

## 审计与告警

审计文件位于 `WENDINGTAI_AUDIT_ROOT`，按 UTC 日期生成 `security-audit-YYYY-MM-DD.jsonl`。密码、Token、Cookie、Authorization、Secret 和 Credential 字段会被过滤，字符串和嵌套深度受限。

将 `WENDINGTAI_ALERT_WEBHOOK` 设置为内部告警接收地址后，以下事件会触发通知：

- 10 分钟内累计 5 次登录失败
- 请求被应用层限流
- 应用返回 5xx
- 数据库备份失败

Webhook 不应指向公网不可信地址，接收端应再次限制来源并设置独立密钥。

## 只读压测

`deploy/scripts/loadtest.mjs` 只允许匿名 `GET` 首页或游客妖盟战力榜，连接数最多 20、单轮最长 30 秒，不携带会话或身份信息：

```bash
node deploy/scripts/loadtest.mjs --url 'https://xddqhub.xyz/' --connections 10 --seconds 15
node deploy/scripts/loadtest.mjs --url 'http://127.0.0.1:5199/local-data/rankings?board=union_power' --host-header 'xddqhub.xyz' --connections 4 --seconds 10
```

它输出请求数、状态码分布、失败数和延迟 p50/p95；仅用于读取链路的受控基准。跨服全集、成员导出和管理员接口需要有效会员或管理员身份，不得为压测读取私密会话、登录材料或账号凭据。

## 备份与恢复

`wendingtai-backup.timer` 默认每天 03:20 执行 `runtime/scripts/backup_databases.py`。脚本通过 SQLite Backup API 创建一致性副本，执行 `PRAGMA integrity_check`，并生成包含文件大小和 SHA-256 的 `manifest.json`。

恢复演练步骤：

1. 停止应用服务。
2. 校验备份文件 SHA-256 与清单一致。
3. 在临时目录执行 `PRAGMA integrity_check`。
4. 备份当前损坏文件后，将两个数据库一并恢复。
5. 启动服务并验证 `/healthz`、登录、排行榜和管理员安全状态。

备份目录在同一台服务器上只能防止逻辑损坏。生产环境仍需通过受控同步建立异机或对象存储副本，并定期实际恢复。

## 上线检查

```bash
npm ci
npm audit
npm test -- --run
npm run lint
npm run build
npm prune --omit=dev
node deploy/scripts/check_health.mjs
systemctl status wendingtai
systemctl status wendingtai-backup.timer
```

还应人工确认：

- HTTP 自动跳转 HTTPS，TLS 证书链正常。
- 非法 Host 返回 421 或无法命中站点。
- 非法 Origin 的写请求返回 403。
- 超过 64 KiB 的请求返回 413。
- 未登录受限接口返回 401，普通用户访问管理员接口返回 403。
- 登录响应没有 Token，Cookie 含 HttpOnly、Secure、SameSite。
- 连续错误登录最终返回 429 和 Retry-After。
- 未列入白名单的 `/api/*` 返回 404。
- CSP/HSTS/X-Frame-Options 等响应头在错误响应上同样存在。

## 后续扩展

单实例部署使用进程内限流器。扩展到多个应用实例时，应改用 Redis 等共享限流存储，并将审计日志集中采集。生产监控还应覆盖 CPU、内存、磁盘空间、备份失败、采集任务失败和证书到期。
