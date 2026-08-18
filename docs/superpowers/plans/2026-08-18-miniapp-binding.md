# 小程序游客绑定 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在同一 Git 仓库的顶层 `miniapp/` 中建立独立微信小程序前端，并为网站账号提供游客登录、一次性绑定码、单绑定、解绑和 7 天换绑冷却。

**Architecture:** `server/` 继续提供网站和小程序共用的 Node API，`site_auth.sqlite3` 增加小程序身份、Token 和绑定码表。网站 `/me` 增加绑定管理面板；小程序使用独立 WXML/WXSS/TypeScript 工程和 Bearer Token，不使用网站 Cookie。小程序接口只读取现有公开排行榜/基础详情，后续会员功能不在首版范围。

**Tech Stack:** Node 22 `node:sqlite`、现有 `SiteAuthService`/Connect middleware、TypeScript/Vitest、React 19/Vite 网站、微信原生小程序 TypeScript/WXML/WXSS。

---

### Task 1: 建立纯绑定领域服务的失败测试

**Files:**
- Create: `server/miniBinding.test.ts`
- Modify: `server/siteAuth.ts:431-569` only after the tests fail

- [ ] **Step 1: Write the failing tests**

Add an isolated fixture using a temporary SQLite database and an existing registered site user. Cover these exact behaviors:

```ts
it('creates a one-time binding code and consumes it exactly once', () => {
  const service = fixture()
  const user = registerUser(service)
  const issued = service.createMiniBindingCode(user)
  expect(issued.code).toMatch(/^[A-Z2-9]{8}$/)
  expect(service.claimMiniBindingCode(issued.code, 'openid-a').bound).toBe(true)
  expect(() => service.claimMiniBindingCode(issued.code, 'openid-b'))
    .toThrowError(expect.objectContaining({ code: 'binding_code_used', status: 409 }))
})

it('allows only one mini identity per site user and one site user per mini identity', () => {
  const service = fixture()
  const first = registerUser(service, 'first')
  const second = registerUser(service, 'second')
  const firstCode = service.createMiniBindingCode(first)
  service.claimMiniBindingCode(firstCode.code, 'openid-a')
  expect(() => service.createMiniBindingCode(first)).toThrowError(
    expect.objectContaining({ code: 'site_user_already_bound', status: 409 }),
  )
  const secondCode = service.createMiniBindingCode(second)
  expect(() => service.claimMiniBindingCode(secondCode.code, 'openid-a')).toThrowError(
    expect.objectContaining({ code: 'mini_identity_bound', status: 409 }),
  )
})
```

- [ ] **Step 2: Run the focused test to verify it fails**

Run: `npm test -- --run server/miniBinding.test.ts`

Expected: FAIL because `createMiniBindingCode` and `claimMiniBindingCode` do not exist.

### Task 2: Implement SQLite binding state and token helpers

**Files:**
- Modify: `server/siteAuth.ts`
- Test: `server/miniBinding.test.ts`

- [ ] **Step 1: Add schema and domain types**

Add `mini_identities` and `mini_binding_codes` to `initSchema()`. Add normalized validation for an openid surrogate, HMAC-based identity key, generated code, and 10-minute expiry. Keep raw openid, raw Token, and raw binding code out of SQLite.

- [ ] **Step 2: Implement the minimum domain methods**

Implement methods with `BEGIN IMMEDIATE` transactions:

```ts
createMiniBindingCode(user: SiteUser): { code: string; expiresAt: string }
claimMiniBindingCode(code: unknown, openid: unknown): { bound: true; boundAt: string }
getMiniBindingStatus(user: SiteUser): MiniBindingStatus
unbindMiniIdentity(user: SiteUser): { rebindAvailableAt: string }
issueMiniToken(openid: unknown): { token: string; expiresAt: string; identity: MiniIdentityProjection }
authenticateMiniToken(token: unknown): MiniIdentityProjection | null
```

Use a server-only `WENDINGTAI_MINI_IDENTITY_SECRET` HMAC key with a process-start failure when missing in production. Store only `sha256(token)` for the session token and revoke it on unbind. Enforce `rebind_available_at > now` before code creation or claim.

- [ ] **Step 3: Run the focused tests**

Run: `npm test -- --run server/miniBinding.test.ts`

Expected: PASS for one-time use, uniqueness, and transaction errors.

- [ ] **Step 4: Add expiry, cooldown, revocation, and concurrency tests**

Add tests for expired codes, 7-day cooldown, revoked tokens, and two service calls racing for the same code. Run the same focused test and then `npm test -- --run server/siteAuth.test.ts`.

### Task 3: Add protected `/api/mini/*` routes and website binding endpoints

**Files:**
- Modify: `server/application.ts`
- Modify: `server/http/securityPlugin.ts`
- Modify: `server/http/rateLimit.ts`
- Create: `server/miniRoutes.test.ts`

- [ ] **Step 1: Write failing route tests**

Test that:

```ts
it('rejects missing mini bearer tokens without requiring browser Origin', async () => {
  const response = await request('/api/mini/me', { method: 'GET' })
  expect(response.status).toBe(401)
  expect(await response.json()).toMatchObject({ error: 'mini_auth_required' })
})

it('creates a website binding code only for the current site session', async () => {
  const response = await request('/api/mini/binding/code', {
    method: 'POST',
    headers: { Origin: 'http://127.0.0.1' },
  })
  expect(response.status).toBe(401)
})
```

- [ ] **Step 2: Add a dedicated mini request boundary**

Classify `/api/mini/*` as token-authenticated. Preserve Host, HTTPS, body-size, audit and rate checks. Do not globally set `requireOrigin=false`; only skip the browser Origin requirement for this token boundary because CSRF protection is replaced by a bearer token.

- [ ] **Step 3: Add route handlers**

Add handlers for `POST /api/mini/auth/login`, `GET /api/mini/me`, `GET /api/mini/rankings`, `POST /api/mini/binding/claim`, `POST /api/mini/binding/code`, `GET /api/mini/binding/status`, and `POST /api/mini/binding/unbind`. The WeChat exchange is isolated behind `exchangeMiniCode()` and fails with `invalid_wechat_code` when production credentials are absent; tests inject a deterministic exchange function and never use a real AppSecret.

- [ ] **Step 4: Run route tests and existing server tests**

Run: `npm test -- --run server/miniRoutes.test.ts server/security.test.ts server/http/securityPlugin.test.ts`

Expected: PASS with existing security behavior unchanged for website routes.

### Task 4: Add website personal-center binding UI

**Files:**
- Modify: `src/api/types.ts`
- Modify: `src/api/endpoints.ts`
- Modify: `src/pages/AccountPage.tsx`
- Modify: `src/index.css`
- Create: `src/pages/AccountPage.test.ts`

- [ ] **Step 1: Write failing source/behavior tests**

Test that the account page requests status, renders the unbound state, displays a generated code once, renders cooldown text, and asks for confirmation before unbind. Keep tests deterministic by mocking only the API module.

- [ ] **Step 2: Add website endpoint functions and types**

Add `fetchMiniBindingStatus`, `createMiniBindingCode`, and `unbindMiniIdentity` to the existing Axios client. Return only public status and the one-time code response.

- [ ] **Step 3: Implement the panel using existing visual tokens**

Add a `.card.account-panel` titled `微信小程序` inside `AccountPage`. Reuse `.btn`, `.btn-danger`, `.hint`, `.error`, `--bg-s2`, `--border`, `--primary`, `--success`, and the existing responsive grid. Show code in a fixed-width monospace block with copy action, expiry, bound state, cooldown, loading and retry states.

- [ ] **Step 4: Run focused frontend tests and build**

Run: `npm test -- --run src/pages/AccountPage.test.ts src/App.test.ts`; then `npm run build`.

Expected: PASS and `dist/` builds without including `miniapp/`.

### Task 5: Create independent `miniapp/` project skeleton

**Files:**
- Create: `miniapp/project.config.json`
- Create: `miniapp/project.private.config.json.example`
- Create: `miniapp/app.json`
- Create: `miniapp/app.ts`
- Create: `miniapp/app.wxss`
- Create: `miniapp/services/api.ts`
- Create: `miniapp/services/auth.ts`
- Create: `miniapp/pages/index/index.{ts,wxml,wxss}`
- Create: `miniapp/pages/rankings/rankings.{ts,wxml,wxss}`
- Create: `miniapp/pages/binding/binding.{ts,wxml,wxss}`
- Create: `miniapp/assets/README.md`
- Create: `miniapp/README.md`

- [ ] **Step 1: Add configuration and safety tests**

Add a source test that scans `miniapp/` for `appsecret`, raw tokens, cookies, or binding-code fixtures and fails if found. Keep `project.private.config.json` ignored and provide only a non-secret example.

- [ ] **Step 2: Add visitor auth service**

Implement `wx.login()` -> `/api/mini/auth/login`, store the short-lived token only in `wx.setStorageSync`, attach `Authorization: Bearer`, clear and re-login on 401. No website password or Cookie storage.

- [ ] **Step 3: Add pages and unified style**

Implement the home page with brand, visitor/binding status and rankings entry; rankings with loading/empty/error states; binding page with code input, success and cooldown states. Map website CSS variables to WXSS variables and use stable controls on 375-430px screens.

- [ ] **Step 4: Run static checks**

Run: `npm test -- --run miniapp`; validate JSON with `node -e "for (const f of ['miniapp/app.json','miniapp/project.config.json']) JSON.parse(require('fs').readFileSync(f))"` and inspect the project with the WeChat developer tool when available.

### Task 6: Integration verification and documentation

**Files:**
- Modify: `docs/MAINTENANCE_HANDOFF.md`
- Modify: `docs/PROJECT_HANDOFF.md`
- Modify: `.gitignore`
- Modify: `.env.example`
- Create: `miniapp/README.md`

- [ ] **Step 1: Document environment and domain setup**

Document `WENDINGTAI_MINI_APP_ID`, `WENDINGTAI_MINI_APP_SECRET`, and `WENDINGTAI_MINI_IDENTITY_SECRET` as server-only environment names, plus `https://xddqone.xyz` as the legal request domain. Do not add values.

- [ ] **Step 2: Protect project-private files**

Ignore `miniapp/project.private.config.json`, local developer logs, and generated WeChat output. Do not ignore source code or public configuration.

- [ ] **Step 3: Run the complete local gate**

Run:

```powershell
npm test -- --run
npm run lint
npm run build
git diff --check
git status --short
```

Expected: all tests pass, build succeeds, only intended source/docs/config files are modified, and no runtime/private files appear in Git.

- [ ] **Step 4: Browser and miniapp acceptance**

Use the existing website at 1440x1100 and 390x844 to verify AccountPage binding states. In the WeChat developer tool verify guest login, rankings, binding, duplicate binding, unbind, and 7-day cooldown using an isolated test database or test account. Do not deploy until the user confirms the candidate commit.
