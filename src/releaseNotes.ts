export const CURRENT_APP_VERSION = '0.0.2'

export interface ReleaseNote {
  version: string
  date: string
  changes: string[]
}

export const RELEASE_NOTES: ReleaseNote[] = [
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
