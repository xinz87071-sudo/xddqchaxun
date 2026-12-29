# 云数推演 · 问鼎台微信小程序

[仓库首页](../README.md) · [页面清单](app.json) · [接口配置](services/config.js) · [开发文档](../docs/README.md)

这里是问鼎台的**原生微信小程序**。它与网站共用服务端，但有自己的页面、组件、编译和发布流程。网站执行 `npm run build` 不会生成或上传微信版本。

## 导入微信开发者工具

1. 选择「导入项目」，目录指向当前仓库的 **`miniapp/`**，确认能在根层看到 [app.json](app.json) 和 [project.config.json](project.config.json)。不要选择整个仓库、旧发布目录或 5199 副本。
2. 核对项目 AppID 与目标小程序一致。本机专用设置放在 `project.private.config.json`，不提交 Git。
3. 检查 [services/config.js](services/config.js) 的接口地址。当前默认连接 `https://xddqhub.xyz`，启动本地 5199 不会自动切换小程序后端。
4. 在微信公众平台分别配置 **request 合法域名**和 **downloadFile 合法域名**。两项都要包含 `https://xddqhub.xyz`。内嵌网站的 `web-view` 还需要单独配置业务域名。
5. 编译后从首页进入，底栏依次为「首页、排行榜、跨服、九幽、我的」。如果仍看到旧界面，先核对开发者工具中的项目路径和当前分支，再重新编译。

## 页面导航

| 功能 | 页面入口 |
| --- | --- |
| 首页、排行榜、搜索 | [首页](pages/index/) · [排行榜](pages/rankings/) · [搜索](pages/search/) |
| 跨服与合区 | [妖盟分布](pages/cross/) · [合区预览与模拟妖盟](pages/merge-preview/) |
| 妖盟与成员 | [妖盟详情](pages/guild-detail/) · [成员详情](pages/member-detail/) · [成员弹窗](components/member-dialog/) · [妖盟趋势](pages/guild-trends/) |
| 对比与规划 | [玩家属性对比](pages/player-compare/) · [合盟规划](pages/alliance-planner/) · [评级人数折线图](components/planner-grade-trend/) |
| 九幽 | [本周分组、下周预测、月度积分榜和战区战力榜](pages/jiuyou/) |
| 个人中心 | [我的](pages/profile/) · [网站账号登录](pages/login/) · [注册](pages/register/) · [绑定](pages/binding/) · [内嵌网站](pages/website/) |

## 账号与数据

小程序通过 `/api/mini/data/*` 读取业务数据。微信登录后可浏览跨服列表；在「我的」中登录或注册网站账号，也可以使用网站个人中心生成的一次性绑定码。绑定后两端共用个人积分、属性显示偏好和本人已保存的规划。普通账号解绑后有 1 小时换绑冷却期。

- **积分**：未绑定用户每日 3 分，绑定妖盟的普通账号每日 5 分，北京时间零点重置。按积分访问时，同一内容首次扣分后 5 分钟内重看免扣，不延长窗口。会员在权限范围内免扣。
- **趋势与对比**：妖盟趋势的「属性提升」有 121 个可选列，默认显示 9 列；修改偏好本身不扣分。玩家属性对比支持 54 项属性，可比较多名成员或同一成员的不同日期。
- **模拟妖盟**：浏览合区预览、切换位面和选人不扣分。普通积分用户主动查看阵容分析时，按属性对比规则结算。
- **合盟规划**：绑定会员或管理员账号后可用。支持按成员点名、本盟保护、合区日期、排队与取消、评级趋势和上次成功方案。具体规则见[合盟规划说明](../docs/ALLIANCE_PLANNER_INTEGRATION.md)。
- **审核身份**：仅能使用获准的只读功能，不能代替普通账号进行写入、导出或积分验收。详见[审核说明](../docs/小程序审核共享绑定码.md)。

## 服务端与发布

微信登录由服务端完成换码。服务端配置项为 `WENDINGTAI_MINI_APP_ID`、`WENDINGTAI_MINI_APP_SECRET` 和 `WENDINGTAI_MINI_IDENTITY_SECRET`。不要把 AppSecret、服务端密钥、用户令牌或 Cookie 写入小程序代码、日志或 Git。

激励视频仅在小程序内提供。服务端用 `WENDINGTAI_MINI_REWARDED_AD_UNIT_ID` 配置广告位，显式设为空字符串可关闭。完整播放并通过服务端校验后，每次奖励 5 分，每天最多领取 5 次。

### 发布前检查

- 在**仓库根目录**执行 `npm test -- --run miniapp`，再用微信开发者工具编译。自动化测试不能代替真机验收。
- 有接口变更时先验证服务端，再用真机核对登录、账号切换、名册、积分、图片和文件导出。确认网页与小程序读取的是同一账号、同一日期的数据。
- 在微信开发者工具上传代码，再到公众平台提交审核并发布。已安装的客户端通过 [app.js](app.js) 中的更新管理器处理新包，只有下载完成后才能应用更新。

<details>
<summary>维护细节：趋势偏好、妖盟收录和渐进搜索</summary>

- 趋势偏好通过 `GET/POST /api/mini/preferences/attribute-trend` 读写。绑定前按微信身份保存，绑定后按网站账号保存。重试偏好读取不需要重跑趋势查询。
- 添加妖盟使用 `/api/mini/registration/discovery`，与网站共用收录开关、去重和队列。短期恢复记录只保存任务 ID 和妖盟 ID，关闭弹窗不等于取消任务。新增妖盟会进入网站目录，不会创建独立的评级账号或定时任务。
- 渐进搜索使用 `enableChunked` 和分块监听，不支持时回退为普通 JSON。未收到 HTTP 状态时，只有带 `X-Wendingtai-Stream-Status: 200` 的 NDJSON 流可提前解析，否则等待完整响应。新查询、离页和卸载会取消旧请求。

</details>
