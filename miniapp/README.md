# 云数推演微信小程序

这是与网站同仓库、但独立构建和发布的微信小程序前端。网站 React/Vite 构建不会读取或打包本目录。

## 本地打开

1. 安装微信开发者工具。
2. 使用工具打开本目录，选择 `project.config.json`。
3. 在 `project.private.config.json` 中填入小程序 AppID；该文件不会提交 Git。
4. 在微信后台把 `https://xddqone.xyz` 配置为合法 request 合法域名。
5. 使用开发者工具预览游客登录、排行榜、跨服、九幽、搜索和个人中心。

小程序代码只保存短期访问 Token 到微信本地存储。微信 AppSecret、服务器 Token、网站 Cookie 和绑定码均不写入源码。

## 页面

- `pages/index/index`：按网站首页适配的微信游客首页、数据摘要、可用功能入口和公开十强；
- `pages/rankings/rankings`：公开妖盟战力榜；
- `pages/cross/index`：会员可用的跨服区域和妖盟分布；
- `pages/jiuyou/index`：会员可用的九幽本周分组和月度积分榜（当前只读）；
- `pages/search/index`：会员可用的妖盟、成员、跨服搜索（普通页面，不占底栏）；
- `pages/profile/index`：对照网站个人中心的账号、妖盟、会员和小程序绑定状态；
- `pages/binding/binding`：输入网站生成的一次性绑定码，作为普通页面进入。

底部使用微信原生 `tabBar`，入口顺序为：首页、排行榜、跨服、九幽、我的。首页直接复用网站 `HomePage` 的 Hero、数据摘要、功能卡片、十强列表和竖版水墨素材，并采用网站当前浅色主题；搜索和绑定通过普通页面进入，页面跳转使用 `wx.switchTab` 或 `wx.navigateTo`，不会叠加多层返回栈。

个人中心复刻网站的账号信息、绑定妖盟、会员状态和微信小程序绑定区，并提供会员权益说明弹窗、微信号复制和深色/浅色主题切换。主题选择保存在微信本地存储，切换时同步更新页面、导航栏和底部 tabBar。

小程序微信登录默认是游客。首页和公开排行榜可直接访问；跨服、九幽、搜索需要网站账号绑定后具备有效会员权限。绑定后服务端把 Bearer Token 映射到同一个网站用户，小程序只通过 `/api/mini/data/*` 读取服务器数据库中的持久化数据，不加载网站页面、不读取网站 Cookie，也不会开放九幽讨论、预测、成员导出等写操作。网站解绑后立即撤销小程序 Token，并冷却 7 天。

## 后端配置

微信换码由服务器完成，服务器环境变量名称为：

```text
WENDINGTAI_MINI_APP_ID
WENDINGTAI_MINI_APP_SECRET
WENDINGTAI_MINI_IDENTITY_SECRET
```

三个值都只存在服务器环境文件或密钥管理中，不写入本目录、Git 或日志。
