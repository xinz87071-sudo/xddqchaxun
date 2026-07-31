# XDDQ 妖盟数据看板

本仓库包含本地妖盟数据看板、跨服 Top 妖盟采集脚本、登录材料刷新流程，以及成员/妖盟战力历史记录。

## 目录

```text
web/        React + Vite 网站与本地管理接口
scripts/    渠道登录、player/login、WSS 采集、历史库与测试
config/     可公开的跨服/山头配置
secrets/    本地私密账号表、登录材料和设备画像（不提交）
outputs/    本地采集结果与任务进度（不提交）
data/       本地 SQLite 历史库（不提交）
```

## 初始化

需要 Python 3.11+ 和 Node.js 20+。

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt

Copy-Item secrets\cross_accounts.private.template.csv secrets\cross_accounts.private.csv
python scripts\private_accounts_workbook.py --csv secrets\cross_accounts.private.csv --sync-to-csv

cd web
npm ci
$env:XDDQ_LOCAL_ADMIN_USERNAME = 'admin'
$env:XDDQ_LOCAL_ADMIN_PASSWORD = '请设置一个本地管理员密码'
npm run dev -- --host 127.0.0.1 --port 5199
```

打开 `http://127.0.0.1:5199/`。

## 私密账号表

只编辑 `secrets/cross_accounts.private.xlsx`。`password` 列固定为文本格式，末尾句点等字符会保留。保存并关闭 Excel 后，网页和采集脚本会自动同步该 XLSX 到运行用 CSV。

不要提交以下内容：账号密码、登录 JSON、设备画像、抓取输出、SQLite 历史库或 `.env`。

## 测试

```powershell
$env:PYTHONPATH = "$PWD;$PWD\scripts"
python -m unittest discover -s scripts -p 'test_*.py'

cd web
npm test -- --run
npm run build
```

## 可选环境变量

| 变量 | 用途 |
| --- | --- |
| `XDDQ_LOCAL_ADMIN_USERNAME` | 本地管理员用户名，默认 `admin` |
| `XDDQ_LOCAL_ADMIN_PASSWORD` | 本地管理员密码；未设置则本地管理员登录关闭 |
| `XDDQ_PROJECT_ROOT` | 覆盖项目根目录 |
| `XDDQ_OUTPUTS_ROOT` | 覆盖输出目录 |
| `XDDQ_SECRETS_ROOT` | 覆盖私密目录 |
| `XDDQ_REGIONS_FILE` | 覆盖跨服配置文件 |
| `XDDQ_SCRIPTS_ROOT` | 覆盖脚本目录 |
| `XDDQ_HISTORY_DB` | 覆盖 SQLite 历史库路径 |
| `XDDQ_PYTHON` | 供 Vite 本地接口调用的 Python 命令 |
