# 九幽下周分组预测

管理后台 → 九幽管理 → 导出对阵表下方的「下周分组预测图」。先选月份、战区和预测半区。面板使用该范围内最新的已确认且已结算常规周快照，独立于采集列表的周次筛选。第 4 周结算后不再回退生成过期预测。生成后先预览，再下载 PNG，不修改或发布分组。

- 原神威按战力循环，第 4 周从 B 开始；晋升的 12 盟始终独立从 A 开始。剩余精锐按档内排名循环，各组按战力排种子。同分先看战力，同战力用妖盟 ID 保证两端顺序一致。
- **周榜推算**：按精锐周榜积分取前 12。**占位估算**：恰有 12 个零分盟，且这 12 个不同名次都与有分盟重合，按占位名次估算晋升顺序。真实周榜顺序无法从占位数据恢复。缺失积分或仅部分重合时不出图。
- 首周排名可能混有上月结算数据。海报与预览同时标明来源、估算和第 4 周偏移。分组以游戏内公布结果为准。

## 离线复核

从项目根目录运行，输入本地 JSON 数组（也支持 captures、rows、data 包装）或含 jiuyou_captures.payload 的 SQLite 文件，只读打开数据库。不要把原始导出、预测名单或数据库放入版本库。

```sh
python -X utf8 runtime/scripts/predict_jiuyou_groups.py --data captures.json --month 2026-12 --zone 1 --half lower --from-week 2
python -X utf8 runtime/scripts/predict_jiuyou_groups.py --data captures.json --month 2026-12 --all --json --out predictions.json
python -X utf8 runtime/scripts/predict_jiuyou_groups.py --data captures.json --backtest --detail
python -m unittest discover -s runtime/scripts -p "test_predict_jiuyou_groups.py"
```

不指定来源周时，按月份、战区和半区分别取最新已结算周；指定来源周可重放旧赛季。批量预测有部分失败时返回 1，并将原因写入标准错误；无可预测快照返回 2。回测按同月同区同半区的相邻两周配对，跳过项另列。promoted 统计实际晋升者是否落入正确组，不只是晋升名单是否选对。

2026-12-16 交接样本共 147 份。原脚本对 84 对历史快照的总落组命中为 8050/11030。加完整性校验后跳过 9 对，余下 75 对为 7671/9849；两者分母不同，不能据此断言精度提升。晋升落组在 2 对有效周榜样本中为 24/24，在 73 对占位样本中为 271/876。12 月第 2 周 13 个半区都有周榜，但当时尚无对应第 3 周实绩。
