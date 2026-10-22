# 网站游戏登录：人工验证码续交

## 当前交付边界

本功能迁移 `D:\桌面\xieyi` 已有的人工验证码交互模式，不复制其业务操作。代码与离线测试可以验证本机等待和续交流程，不能证明腾讯接受当前网站域名、用户浏览器与服务器公网出口一致，或真实游戏认证成功。发布和真实登录必须另行验收。

**2026-10-22 范围收口：只有用户在网页手动启动的任务才启用人工验证码。** 定时任务、注册补录、后台自动触发任务及未携带手动标记的旧 API 调用，全部保持原来的 `off/protocol` 链路，不创建人工等待项。网站登录身份本身不构成人工验证码开关。

站点会员账号的 `/login`、注册、密码认证不变；MuMu/ADB 的界面登录、当前 MuMu 已登录态捕获及已有 JSON 的直接使用也不被替换。

## 使用方式

1. 以网站管理员或相应妖盟会员身份，手动点击刷新 JSON、开始采集或活动查询按钮；这些明确的任务启动请求携带 `X-Game-Login-Mode: manual`。服务端还校验 POST 方法、任务启动路由白名单和原有身份/目标权限；其他请求即使碰巧带同名 header 也不启用。
2. 普通渠道登录成功时不加载验证码；只有明确的 `110403` 验证码响应才暂停原尝试。
3. 页面统一出现“游戏登录需要人工验证”面板，显示脱敏账号、任务来源和剩余时间。点击“打开验证码”，手动完成官方腾讯组件。
4. 浏览器结果自动交回，原 Python 进程在原 opener/CookieJar、设备上下文和原加密表单上仅追加验证码字段，续交一次；不重新生成密码密文或登录时间。
5. 关闭腾讯弹窗可以在同一未到期等待项上再次手动打开；取消等待、180 秒到期、明确频繁/HTTP 429、无效结果、再次 `110403` 或续交网络失败均不自动重试登录。

刷新页面可重新获取服务端仍在等待的任务，切换页面不丢失等待；服务器重启或原 child 退出则销毁会话，不能跨重启恢复原尝试。无人值守时不会自动弹窗或伪造验证结果，180 秒后结束该次等待。

## 覆盖边界

网站凭据渠道登录仍走 `channel_login.channel_login()`；只有明确手动启动上下文中的 child 才由共享 `spawnWithManualCaptcha` 注入独立人工会话。以下是手动模式可用的按钮入口：

- 跨服账号重新获取 JSON、评级刷新与手动补评级。
- 网站启动的跨服/评级更新、全服妖盟和全服成员账号池：仅原恢复策略允许发起登录的分支，不扩大登录次数或账号选择范围。
- 九幽单账号、批量、导出和结算中的凭据登录/有限续登。
- 归墟账号池登录。
- 会员手动点击妖盟活动查询时的临时凭据登录；此 runner 的严格环境 allowlist 也经过共享注入。手动模式总 child 上限为 330 秒（180 秒人工等待加原查询预算），非手动模式保留原来的 150 秒。

注册补录（包括管理员发起的补录流程）仍属于后台自动补录，不采用人工验证码。队列边界显式退出人工上下文，避免继承外层请求的标记；目录后台刷新和其他自动任务也不会因管理员在线而进入人工等待。

独立 systemd/CLI 调度、未标记的旧 API 调用和自动补录保留原有 `off/protocol` 配置：不会自动开启协议解题，也不会因为本功能改成等待人工。不要将旧/其他进程的 broker 地址或 token 写到持久配置。WSS `no_response`、`ret=30` 仍按原有分层诊断和受限恢复处理；它们本身不会触发验证码界面。

## 安全与状态

- 公共 API：`GET /api/game-login/captchas`；`POST /api/game-login/captchas/:id/proof`；`POST /api/game-login/captchas/:id/cancel`。只接受当前网站 cookie 会话；会员只看/处理自己发起的挑战，管理员可处理全部待验证项。写请求必须严格同源；不接收小程序/API bearer 身份。
- 列表只返回 challenge/attempt/AppId、脱敏账号、来源、任务编号与时间；proof 不进入 JSON job、账号库、日志、页面文本、URL 或浏览器存储。诊断和待验证会话相互独立。
- Node broker 仅监听随机 IPv4 loopback 端口；每个 child 使用独立 32-byte token。内部接口严格 Host、无 Origin、认证 token 与 session/挑战绑定，并限制容量和请求体大小。
- proof 绑定当前 challenge/attempt/AppId `190330050`，只能提交一次、交给原 child 一次。拒绝非零 `ret/errorCode`、容灾 `trerror_`、空白控制字符与超长字段；渠道最终确认之前不标记验证码阶段通过。
- SDK 为用户点击时动态加载的官方 `TCaptcha.js`，不预加载、不缓存私有脚本、不自动换账号/出口。CSP 仅加入当前 SDK 的明确资源域名，不加入通配符或 `unsafe-eval`。
- Python 延续原网络配置，浏览器运行自己的腾讯组件；不宣称共享浏览器 Cookie/TCP 连接或已保证同一公网出口，也不在收到挑战后切换网络。

## 离线回归与真实验收

### 反向代理 CSP 必须一起发布

生产首页由 Nginx/Caddy 静态托管，代理会隐藏 Node 返回的 CSP，使用自己配置中的策略。只更新 `server/security.ts` 不会更新公共页面的 CSP；旧的 `script-src 'self'` 会在 SDK 加载阶段直接拦截 `TCaptcha.js`，表现为“验证码未能打开”。

部署人工验证码功能时，必须核对实际代理配置中的 `script-src`、`frame-src`、`img-src`、`connect-src` 与应用层的明确验证码域名一致。Nginx 配置更新须先备份，执行 `nginx -t` 成功后再平滑 reload；不必为仅修改代理响应头重启 Node 或重跑采集。`release.mjs` 的常规应用发布不会自动安装 Nginx/Caddy 配置。

`deploy/scripts/captchaCsp.test.ts` 对比两个代理模板和生产应用策略，防止回退到仅同源的旧策略。上线验收须检查**公网首页**实际只有一条 CSP，且明确放行 SDK 与 frame 域名；不能仅检查 Node API 或 `healthz`。新增策略不允许通配域名、`https:` 全放行、`unsafe-eval` 或 inline script。

```powershell
cd D:\桌面\xddqchaxun
python -B runtime/scripts/run_login_tests_offline.py
npx vitest run server/manualCaptchaBroker.test.ts server/manualCaptchaRuntime.test.ts server/manualCaptchaE2e.test.ts src/localData/manualCaptcha.test.ts src/localData/tencentCaptcha.test.ts src/components/GameLoginCaptchaPanel.test.tsx
npm run build
```

Python runner 禁止外网、子进程与真实私密 runtime；Node/Python 端到端测试只允许本机 broker/fixture HTTP，并替换真实渠道提交。它证明等待、同源/身份隔离、一次性提交、原表单续交和取消边界，不证明供应方接受。

真实验收需要用户控制的一次登录：观察同轮浏览器人工结果、渠道成功、`player/login` 成功，以及需要游戏连接的任务中 WSS `ret=0`。不能仅凭弹窗成功、proof 接收 202、已生成 JSON 或站点 health 判断完成。
