# 九幽账号池定时入口

这两个 unit 只负责**定时唤醒一次协调器**，不会把账号、密码、登录 JSON
或代理提取链接写入 unit 或 Git：

- `wendingtai-jiuyou-pool.timer`：每分钟唤醒一次，按配置精确到 `HH:mm`，`Persistent=true`；
- `wendingtai-jiuyou-pool.service`：以 `wendingtai` 用户、生产 venv
  `/srv/wendingtai/venv/bin/python` 执行
  `runtime/scripts/jiuyou_pool.py tick --execute`，并显式指向权威
  `runtime/data/jiuyou.sqlite3`；
- `run_jiuyou_pool.sh`：先读取持久化配置的 `enabled` 开关，再取得与现有
  全量采集相同的 `/srv/wendingtai/runtime/locks/daily-collection.lock`。

## 默认行为

仅安装 unit 不会启用 timer。即使有人手动启动 service，也必须满足：

1. `/srv/wendingtai/runtime/config/jiuyou_schedule.json` 存在；
2. JSON 顶层 `enabled` 严格为 `true`；
3. 协调器自身通过完整配置校验。

缺少配置或 `enabled` 不是 `true` 时，service 直接退出成功，不读账号池，
也不会发起登录。`tick` 的持久化标记负责避免重复动作：当月首次发现只记一次
`discoveryAttempted`，每个计划日的采集只记一次 `collectionAttempts`。失败会写入
运行记录，`--continue-on-error` 只让同一轮剩余账号继续，不会在下一次分钟唤醒时
无条件重复登录。

## 安装（不启用）

在候选 release 已切换到 `/srv/wendingtai/current` 后，以 root 或具备对应
`sudo -n` 权限的运维账户执行：

```bash
sudo -n install -m 0644 \
  /srv/wendingtai/current/deploy/systemd/wendingtai-jiuyou-pool.service \
  /etc/systemd/system/wendingtai-jiuyou-pool.service
sudo -n install -m 0644 \
  /srv/wendingtai/current/deploy/systemd/wendingtai-jiuyou-pool.timer \
  /etc/systemd/system/wendingtai-jiuyou-pool.timer
sudo -n systemctl daemon-reload
sudo -n systemctl disable --now wendingtai-jiuyou-pool.timer || true
```

最后一条明确保持默认关闭；`disable --now` 不会删除 unit，也不会触碰运行数据。

## 启用前检查

先将不含秘密的模板复制到持久化 runtime，再由管理员填写经过单账号验收的
调度值。不要把代理 URL、密码或登录材料放入 JSON：

```bash
sudo -n install -o wendingtai -g wendingtai -m 0700 -d \
  /srv/wendingtai/runtime/config
sudo -n install -o wendingtai -g wendingtai -m 0600 \
  /srv/wendingtai/current/deploy/jiuyou_schedule.example.json \
  /srv/wendingtai/runtime/config/jiuyou_schedule.json
sudo -n --edit /srv/wendingtai/runtime/config/jiuyou_schedule.json
```

将 `enabled` 改为 `true` 前，至少确认：

- 账号池和代理配置已经在单账号上实际验收；
- `refreshLogin` 是否需要设为 `true`，不要默认开启批量密码刷新；
- `discoveryDay`、`discoveryTime`、`collectionWeekdays`、`collectionTime`
  符合本月业务安排；
- 运行目录由 `wendingtai` 可写，私密文件不出现在 Git 或命令行。

配置好后，再显式启用并查看下一次唤醒时间：

```bash
sudo -n systemctl enable --now wendingtai-jiuyou-pool.timer
systemctl is-enabled wendingtai-jiuyou-pool.timer
systemctl is-active wendingtai-jiuyou-pool.timer
systemctl list-timers wendingtai-jiuyou-pool.timer --all
```

不需要时只停用 timer，不要删除持久化状态：

```bash
sudo -n systemctl disable --now wendingtai-jiuyou-pool.timer
```

## 产物与数据库边界

协调器输出仍位于持久化 runtime 的
`outputs/jiuyou_pool/runs/<北京时间时间戳>/`，每个成功半区一个 JSON 包，
并生成脱敏 `job.json`。当某个 collect worker 已成功生成范围校验通过的包后，
service 环境中的 `XDDQ_JIUYOU_DB` 会让既有采集器在同一个 SQLite 事务中把
**非空的**积分、总榜和结算字段合并进权威 `jiuyou.sqlite3`。它不会用空值补零，
也不会覆盖已有审核、发布或阵营状态。

新建分组仍会维持“待管理员审核”的既有规则；已发布的相同分组则会就地补齐
有效结果。验收必须同时检查采集 `job.json` 的脱敏汇总、SQLite 合并结果以及网站
查询，不能只看“JSON 包已生成”。
