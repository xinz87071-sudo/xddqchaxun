# 问鼎台服务器部署包

本目录包含问鼎台前端、同源 API 服务、运行脚本、部署配置和当前 JSON 业务数据。数据库与依赖缓存不属于部署包，生产环境通过绝对路径挂载数据库和私密配置。

## 目录

- `src/`：React 前端与同源 API 客户端
- `server/`：账号、会话、安全中间件、审计与告警
- `public/`：字体、背景和品牌素材
- `runtime/scripts/`：采集、更新、导出、备份脚本
- `runtime/outputs/`：网站读取的最新 JSON 数据
- `runtime/secrets/`：服务器私密配置位置，不得公开或由 Nginx/Caddy 提供
- `runtime/data/`：数据库挂载位置，本部署包不包含数据库
- `deploy/nginx/`：Nginx HTTPS 反向代理配置
- `deploy/caddy/`：Caddy 自动 HTTPS 配置
- `deploy/systemd/`：应用服务和每日备份单元
- `samples/regions.json`：山头与跨服顺序配置

详细说明见 [SYSTEM_ARCHITECTURE.md](./SYSTEM_ARCHITECTURE.md) 和 [SECURITY.md](./SECURITY.md)。

## 本机验证

```powershell
npm ci
python -m pip install -r requirements.txt
npm audit
npm test -- --run
npm run lint
npm run build
npm run dev -- --host 127.0.0.1 --port 5199
```

本机开发环境需要设置允许的 Host 和 Origin，并将安全 Cookie 关闭：

```powershell
$env:NODE_ENV='development'
$env:WENDINGTAI_ALLOWED_HOSTS='127.0.0.1,localhost'
$env:WENDINGTAI_ALLOWED_ORIGINS='http://127.0.0.1:5199'
$env:WENDINGTAI_REQUIRE_ORIGIN='true'
$env:WENDINGTAI_COOKIE_SECURE='false'
```

## 生产部署

1. 安装 Node.js 24、Python 3.11 或更高版本、Nginx 或 Caddy。
2. 使用专用的 `wendingtai` 系统用户运行服务。
3. 执行 `npm ci`、`npm run build` 和 `python3 -m pip install -r requirements.txt`。
4. 将两个数据库放在 `/srv/wendingtai/data/`，私密文件放在 `/srv/wendingtai/secrets/`。
5. 从 `.env.example` 生成 `/etc/wendingtai/wendingtai.env`，替换正式域名。
6. 安装 `deploy/systemd/wendingtai.service`，应用只监听 `127.0.0.1:5199`。
7. 二选一安装 `deploy/nginx/` 或 `deploy/caddy/Caddyfile`，不要同时启用两个入口。
8. 启用 `wendingtai-backup.timer`，再运行 `node deploy/scripts/check_health.mjs` 验证健康状态。

Nginx 配置中的证书路径和 `server_name` 必须换成正式值。Caddy 只需替换站点域名即可自动申请 HTTPS 证书。

## 数据路径

- `XDDQ_HISTORY_DB`：妖盟、成员和历史数据库
- `WENDINGTAI_AUTH_DB`：用户、会话和会员数据库
- `WENDINGTAI_ADMIN_SEED`：管理员初始化文件
- `XDDQ_PRIVATE_WORKBOOK_FILE`：私密账号工作簿
- `WENDINGTAI_AUDIT_ROOT`：安全审计 JSONL 目录
- `WENDINGTAI_BACKUP_ROOT`：SQLite 一致性备份目录

`runtime/secrets/`、数据库、审计日志和备份目录权限建议为目录 `0700`、文件 `0600`，且不得提交到公开仓库。

## 部署包排除项

- `node_modules/`
- 所有 `.db`、`.sqlite`、`.sqlite3` 及 WAL/SHM 文件
- 测试日志、临时备份、调试缓存和 Python `__pycache__`
- 抓包、截图、旧脚本备份和重复历史快照
