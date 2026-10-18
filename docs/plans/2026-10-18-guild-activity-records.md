# 妖盟活动手动日历与历史档案

用户确认：起止日期和期次/轮次手动填写，日期选择沿用妖盟增幅月历。未央/北冥/天魔每期保存，万盟按赛季和轮次保存；不按固定周期猜日期。

## 边界

- 权限继续为已开通妖盟的绑定会员与管理员，历史读取/修改/导出均复核。
- 账号仍共用评级/采集池，档案归妖盟，不随账号更换或解除而删除。
- 手动建档允许未采集，未央和万盟可查游戏；北冥天魔先只记录开放日期，不增加未验证采集协议。
- 查询选择档案，只允许查询当日北京日期处于档案范围的未央/万盟；查询读取当前游戏，不按历史日期回查。
- 同一期/轮更新一份成功数据；失败不覆盖；旧最新快照保留为待设置日期档案。
- 不开启定时采集，不读取真实账号发包，不推送、不部署。

## 接口契约

共享类型 shared/guildOverviewRecords.ts。

- GET overview/records -> {ok:true, records: OverviewRecordSummary[]}
- POST overview/records，body=OverviewRecordInput -> {ok:true, record: OverviewRecordSummary}
- GET overview/records/:id -> {ok:true, record: OverviewRecord<Snapshot>}
- PUT overview/records/:id，body=OverviewRecordInput -> {ok:true, record: OverviewRecordSummary}
- POST overview/records/:id/import-latest -> {ok:true, record: OverviewRecord<Snapshot>}，仅拷贝本盟同活动现有快照且查询日在档案范围内，不发游戏请求。
- GET overview/records/:id/export[/tables/:tableId] -> XLSX，包含手工日历信息。
- POST overview/queries 增加 recordId；省略时兼容旧客户端并保存为待确认档案。

服务方法：listRecords(regionId,unionId)、getRecord(regionId,unionId,id)、saveRecord(regionId,unionId,input,id?)、attachLatestToRecord(regionId,unionId,id)。getRecord不存在返回null；其他失败用GuildOverviewError的overview_record_*安全错误。startQuery的第5参可选recordId；job可选recordId。

## 验收

1. 先建档无数据也可见日期；非法日期/倒置范围/万盟赛季范围与轮次错误被拒绝。
2. 成功更新所选档案，跨期隔离；失败不覆盖；旧快照迁移幂等。
3. 更换账号、解除关联、服务重启后历史仍在；关闭入口后不可读。
4. 历史投影与当前表格保持一致，不泄露账号和原始成员ID，导出指定档案而非最新快照。
5. 日期月历允许人工选择无数据的日期，不影响妖盟增幅原有日期筛选。
6. 运行定向测试、构建、lint和隔离UI验收；保护miniapp/app.js既有改动。
