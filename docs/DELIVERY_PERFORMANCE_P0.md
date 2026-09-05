# P0 页面交付性能操作

本文件记录首屏交付优化上线时需要执行的边缘缓存和原子发布操作。它不改变应用鉴权，也不缓存任何 API 或运行数据。

## Cloudflare HTML 外壳缓存

在 Cloudflare 创建一个 Cache Rule，匹配站点的 SPA 页面路由。规则应只处理会回退到同一份 `index.html` 的 `GET`/`HEAD` 页面请求。

- Cache eligibility：Eligible for cache。
- Edge Cache TTL：Respect origin，源站 HTML 已返回 `s-maxage=60`；也可在规则中固定覆盖为 60 秒。
- Browser Cache TTL：Respect origin，源站 HTML 的 `max-age=0` 保证浏览器不长期缓存。
- Cache key 不包含 Cookie，也不按登录态区分；HTML 不嵌入用户数据。
- 排除 `/api/*`、`/local-data/*`、`/local-admin/*`、`/healthz`、`/assets/*`、`/fonts/*`、`/images/*`、`/media/*`。
- 排除非 `GET`/`HEAD` 请求。

可用的起始表达式（仅列入当前会回退到 HTML 壳的页面路由）：

```text
(http.request.method in {"GET" "HEAD"})
and (
  http.request.uri.path eq "/"
  or http.request.uri.path in {"/login" "/register" "/rankings" "/search" "/cross-servers" "/jiuyou" "/admin" "/me"}
  or starts_with(http.request.uri.path, "/cross-servers/")
  or starts_with(http.request.uri.path, "/guild/")
)
```

在 Cloudflare 界面确认该规则优先级低于 API 的 bypass 规则，高于默认缓存规则。规则发布后访问 `/`、`/rankings` 和一个不存在的页面路由，确认响应仍是同一 HTML 壳且 API 响应没有 `cf-cache-status: HIT`。

仅部署 Nginx/Caddy 配置不会让 Cloudflare 自动缓存 HTML。必须同时发布上述 Cache Rule；发布后 Purge Cache，再连续请求页面路由，第二次响应应出现 `cf-cache-status: HIT`，API 和健康检查必须保持 `DYNAMIC`。

## 原子发布与回滚

服务器更新只能在代码已推送、用户确认后进行。不要覆盖 `/srv/wendingtai/runtime`。

1. 在服务器构建候选目录，例如 `/srv/wendingtai/releases/<commit>`，并运行 `npm ci`、`npm run build`。
2. 保存当前 `dist` 链接目标和 `systemctl status wendingtai.service` 输出；运行数据保持原位。
3. 校验候选的 `/healthz`、首页、登录、排行榜和一个妖盟路由。
4. 将 `dist` 软链接原子切换到候选构建，重载静态服务配置后再次执行健康检查。
5. 在 Cloudflare 对 `https://xddqhub.xyz/*` 执行一次 Purge Cache，确保新 HTML 立即生效。
6. 保留上一个可用构建目录；若健康检查失败，将软链接切回旧目录，Purge Cache 后复测。

旧 `dist` 产物和未引用媒体只能在至少一个稳定发布周期后清理。清理前先列出引用关系和目录大小，保留当前构建与上一可回滚构建，不删除 `runtime`、数据库、输出或私密目录。
