# 小程序游客登录与网站绑定设计

## 目标

在当前问鼎台 Git 仓库中新增独立的微信小程序前端 `miniapp/`，复用现有 Node/SQLite 后端，为小程序提供微信游客登录、基础公开数据读取、网站绑定码绑定、网站解绑和 7 天换绑冷却，同时保持网站现有 React/Vite 构建与 Cookie 登录不变。

## 范围

首版包含：

- 小程序微信登录后创建游客身份；
- 小程序首页、游客排行榜和允许的妖盟基础详情；
- 网站个人中心生成一次性绑定码；
- 小程序提交绑定码完成绑定；
- 网站查看绑定状态并主动解绑；
- 同一网站账号最多绑定一个小程序身份；
- 同一小程序身份最多绑定一个网站账号；
- 解绑后 7 天内禁止再次绑定；
- Token、绑定码、过期、冲突、冷却和撤销错误态；
- 网站与小程序沿用现有深色/浅色主题、颜色变量、圆角、卡片和移动端间距。

首版不包含：小程序管理员功能、会员搜索、成员导出、九幽互动、微信支付和消息推送。

## 仓库边界

```text
D:\桌面\xddqchaxun
  src/                 # 现有网站 React/Vite 前端
  server/              # 网站和小程序共用 Node 后端
  miniapp/             # 独立微信小程序前端与微信项目配置
  shared/              # 纯 TypeScript API 契约（只放可公开类型）
```

网站的 `npm run build` 不构建 `miniapp/`。小程序由微信开发者工具打开 `miniapp/project.config.json` 并独立上传。服务器发布包不包含微信 AppSecret 和任何小程序运行态。

## 身份与数据模型

微信身份不创建 `site_users` 账号。服务端维护独立的小程序身份表和绑定码表：

```sql
create table if not exists mini_identities (
  id integer primary key autoincrement,
  provider text not null default 'wechat',
  openid_hash text not null unique,
  session_token_hash text,
  session_expires_at text,
  site_user_id integer references site_users(id) on delete set null,
  bound_at text,
  unbound_at text,
  rebind_available_at text,
  created_at text not null,
  updated_at text not null
);

create index if not exists idx_mini_identities_site_user
  on mini_identities(site_user_id);

create table if not exists mini_binding_codes (
  id integer primary key autoincrement,
  site_user_id integer not null references site_users(id) on delete cascade,
  code_hash text not null unique,
  expires_at text not null,
  consumed_at text,
  created_at text not null
);

create index if not exists idx_mini_binding_codes_user
  on mini_binding_codes(site_user_id, created_at desc);
```

`openid_hash` 使用服务端密钥做 HMAC，不能把原始 openid 写入日志或返回给前端。小程序访问 Token 只返回一次，数据库只保存哈希。绑定码为短期一次性凭证，默认有效 10 分钟，成功绑定后立即标记 `consumed_at`。

绑定事务必须在一个 SQLite 写事务内完成，并同时检查：

1. 绑定码存在、未过期、未消费；
2. 网站账号未处于 7 天换绑冷却；
3. 网站账号当前没有其他小程序绑定；
4. 当前小程序身份没有绑定其他网站账号；
5. 更新身份关系并消费绑定码。

解绑事务清除 `site_user_id` 和 `bound_at`，写入 `unbound_at` 与 `rebind_available_at = unbound_at + 7 days`，并删除该小程序身份的当前 Token 哈希，立即使旧会话失效。

## API 契约

新增专用前缀 `/api/mini/*`，不改变网站 `/api/user/*` Cookie 登录。

```text
POST /api/mini/auth/login
body: { code: string }
response: {
  ok: true,
  token: string,
  expiresAt: string,
  identity: { bound: boolean, siteUsername: string | null }
}

GET /api/mini/me
header: Authorization: Bearer <mini token>
response: {
  ok: true,
  identity: { bound: boolean, siteUsername: string | null },
  rebindAvailableAt: string | null
}

POST /api/mini/binding/claim
header: Authorization: Bearer <mini token>
body: { code: string }
response: { ok: true, boundAt: string }

GET /api/mini/rankings?board=union_power
header: Authorization: Bearer <mini token>
response: existing public ranking projection
```

网站端新增：

```text
POST /api/mini/binding/code
cookie: wendingtai_session=...
response: { ok: true, code: string, expiresAt: string }

GET /api/mini/binding/status
cookie: wendingtai_session=...
response: {
  ok: true,
  bound: boolean,
  miniBoundAt: string | null,
  unboundAt: string | null,
  rebindAvailableAt: string | null
}

POST /api/mini/binding/unbind
cookie: wendingtai_session=...
response: { ok: true, rebindAvailableAt: string }
```

小程序写请求使用 Bearer Token，因此不依赖网页浏览器 `Origin` 和 HttpOnly Cookie。`/api/mini/*` 仍必须通过 HTTPS、Host 检查、请求体限制、Token 验证、独立限流和脱敏审计；不能通过关闭全局 `requireOrigin` 来兼容小程序。

错误码固定为：

```text
mini_auth_required       401
mini_token_expired       401
invalid_wechat_code      401
binding_code_invalid     400
binding_code_expired     410
binding_code_used        409
site_user_already_bound  409
mini_identity_bound      409
binding_cooldown         409
```

## 网站页面

在现有 `src/pages/AccountPage.tsx` 的个人中心增加“微信小程序绑定”面板，沿用现有 `.card`、`.account-panel`、`.btn`、`.error`、`.hint` 和 CSS 变量，不新增独立视觉体系。

页面状态：

- 加载：显示与账户卡片一致的空态；
- 未绑定：显示“生成绑定码”按钮、一次性代码和过期时间；
- 已绑定：显示已绑定状态和“解绑小程序”按钮；
- 冷却中：隐藏生成按钮，显示准确的可换绑时间；
- 失败：显示服务端脱敏消息，并保留可重试状态；
- 解绑：使用确认对话框，明确说明解绑后 7 天内不能换绑。

网站绑定码只在成功生成后显示一次；刷新或离开页面后不从服务端恢复明文绑定码。

## 小程序页面与视觉

`miniapp/` 独立使用 WXML/WXSS/TypeScript，但颜色和尺寸映射现有网站 CSS 变量：

```text
--bg          #0c0e14
--bg-s1       #131722
--bg-s2       #1a2030
--border      #2a3348
--fg          #e8ecf4
--fg-secondary #a8b0c4
--primary     #6c8cff
--accent      #f0b429
--success     #3dd68c
--danger      #f07178
```

页面使用深色默认主题、窄屏优先布局、固定控件高度、清晰加载/空态/错误态；不在小程序中复刻浏览器导航或桌面侧栏。首页优先展示问鼎台品牌、游客状态、绑定状态和排行榜入口，确保首屏可操作。

## 测试与验收

服务端先用 Vitest 写失败测试，覆盖：

- 绑定码只能使用一次并在过期后拒绝；
- 网站账号和小程序身份的双向唯一约束；
- 解绑设置 7 天冷却并撤销 Token；
- 冷却期内生成/领取绑定码均返回 `binding_cooldown`；
- 跨账号并发绑定时只有一个事务成功；
- Token 只保存哈希，不进入响应日志。

网站端覆盖：

- 个人中心未绑定、已绑定、冷却中、失败和重试状态；
- 1440x1100 与 390x844 下无溢出和遮挡；
- 现有网站登录、退出和会员状态不回归。

小程序端验收：

- 微信开发者工具中可打开 `miniapp/`；
- 无 AppSecret、Token 或绑定码写入源码；
- 游客登录、排行榜、绑定、重复绑定、解绑和冷却提示完整；
- 生产合法域名使用 `https://xddqone.xyz`；
- 网站构建和小程序上传配置互不影响。

部署前必须先备份线上两个 SQLite 数据库，完成本地迁移测试、网站构建、服务端定向测试、Git 推送和用户确认，不能直接覆盖线上 runtime。
