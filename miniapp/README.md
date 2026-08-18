# 问鼎台微信小程序

这是与网站同仓库、但独立构建和发布的微信小程序前端。网站 React/Vite 构建不会读取或打包本目录。

## 本地打开

1. 安装微信开发者工具。
2. 使用工具打开本目录，选择 `project.config.json`。
3. 在 `project.private.config.json` 中填入小程序 AppID；该文件不会提交 Git。
4. 在微信后台把 `https://xddqone.xyz` 配置为合法 request 合法域名。
5. 使用开发者工具预览游客登录、排行榜和绑定页。

小程序代码只保存短期访问 Token 到微信本地存储。微信 AppSecret、服务器 Token、网站 Cookie 和绑定码均不写入源码。

## 页面

- `pages/index/index`：微信游客首页、绑定状态和前三名公开排行榜；
- `pages/rankings/rankings`：公开妖盟战力榜；
- `pages/binding/binding`：输入网站生成的一次性绑定码。

底部使用微信原生 `tabBar`，入口顺序为：首页、排行榜、绑定。页面内容沿用网站移动端的深色背景、数据行、细边框和紧凑间距；页面跳转使用 `wx.switchTab`，不会叠加多层返回栈。

## 后端配置

微信换码由服务器完成，服务器环境变量名称为：

```text
WENDINGTAI_MINI_APP_ID
WENDINGTAI_MINI_APP_SECRET
WENDINGTAI_MINI_IDENTITY_SECRET
```

三个值都只存在服务器环境文件或密钥管理中，不写入本目录、Git 或日志。
