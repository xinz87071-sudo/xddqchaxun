export const CURRENT_APP_VERSION = '0.0.6'

export interface ReleaseNote {
  version: string
  date: string
  changes: string[]
}

export const RELEASE_NOTES: ReleaseNote[] = [
  {
    version: '0.0.6',
    date: '2026-08-18',
    changes: [
      '九幽 WSS 连接被本机或游戏服务关闭时，明确显示为网络连接失败，不再笼统显示运行异常。',
      '当前 MuMu 登录 JSON 生成成功但 WSS 未响应时，保留停止重试策略，避免重复触发游戏会话。',
    ],
  },
  {
    version: '0.0.5',
    date: '2026-08-17',
    changes: [
      '跨服账号池统一显示评级账号、登录 JSON 状态和采集操作。',
      '可筛选登录 JSON 可用、采集未成功和风控拦截账号，并查看采集时间与失败原因。',
      '支持仅从当前已登录 MuMu 获取并校验登录 JSON，不会自动启动跨服数据采集。',
      '会员管理的自定义续期改为按天设置。',
    ],
  },
  {
    version: '0.0.4',
    date: '2026-08-17',
    changes: [
      '游戏评级名额改为使用游戏采集的 gradeList 数据。',
      '不再将妖盟当前评级人数误显示为游戏名额。',
      '旧采集快照没有游戏名额时，仅展示当前人数。',
    ],
  },
  {
    version: '0.0.3',
    date: '2026-08-17',
    changes: [
      '管理员可单个或批量维护妖盟成员人工评级。',
      '人工评级不设置人数上限，云游作为未分配状态。',
      '游戏评级成功时优先展示，人工评级保留为备用配置。',
    ],
  },
  {
    version: '0.0.2',
    date: '2026-08-17',
    changes: [
      '九幽管理页支持当前 MuMu 登录态采集。',
      '管理员可导出整战区、上半区或下半区的展示型对阵表。',
      '新增版本更新日志和本地运行副本安全同步流程。',
    ],
  },
  {
    version: '0.0.1',
    date: '2026-08-17',
    changes: [
      '问鼎台管理工作台与九幽审核流程的正式版本基线。',
    ],
  },
]
