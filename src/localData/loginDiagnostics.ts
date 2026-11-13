/** Public, credential-free evidence; never a claim of continuous game presence. */
export const LOGIN_PHASES = [
  'channel', 'captcha', 'server_list', 'player_login', 'material', 'account_storage',
  'wss_connect', 'wss_login', 'business', 'connection',
] as const
export type LoginPhase = typeof LOGIN_PHASES[number]
export const LOGIN_STAGE_STATUSES = [
  'checking', 'passed', 'ready', 'closed', 'not_checked', 'failed', 'risk_control',
  'captcha_required', 'rejected', 'expired', 'no_response', 'network_error',
  'invalid_response', 'storage_error',
] as const
export type LoginStageStatus = typeof LOGIN_STAGE_STATUSES[number]
export const LOGIN_CAPTCHA_SUBSTAGES = [
  'prehandle', 'challenge_init', 'asset_fetch', 'image_locate', 'pow',
  'image_locate_bad_input', 'image_locate_low_score', 'image_locate_ambiguous',
  'image_locate_dual_mismatch', 'image_locate_dependency',
  'tdc_runtime', 'tdc_execute', 'verify_request', 'verify_response',
  'proof_consume', 'gate', 'cancelled', 'unexpected_exception',
  'manual_timeout', 'manual_bridge', 'challenge_rejected',
  'auto_cancelled', 'auto_dependency_missing', 'auto_model_low_confidence', 'auto_model_invalid',
  'auto_challenge_changed', 'auto_unsupported_layout', 'auto_sdk_rejected', 'auto_sdk_frequency',
  'auto_timeout', 'auto_browser_error', 'auto_gate_blocked', 'auto_invalid_proof',
  'auto_identity_mismatch', 'auto_captcha_repeated', 'auto_risk_control',
  'auto_network_profile_unsupported', 'auto_invalid_configuration',
] as const
export type LoginCaptchaSubstage = typeof LOGIN_CAPTCHA_SUBSTAGES[number]
export const LOGIN_CAPTCHA_SIGNAL_SOURCES = ['page_text', 'frame_text', 'sdk_callback'] as const
export type LoginCaptchaSignalSource = typeof LOGIN_CAPTCHA_SIGNAL_SOURCES[number]
export interface LoginStageEvidence {
  status: LoginStageStatus
  at: string
  code?: number
  httpStatus?: number
  substage?: LoginCaptchaSubstage
  signalSource?: LoginCaptchaSignalSource
}
export interface LoginDiagnostics {
  version: 1
  stages: Partial<Record<LoginPhase, LoginStageEvidence>>
  lastFailure?: LoginStageEvidence & { phase: LoginPhase }
}

const FAILURE_STATUSES = new Set<LoginStageStatus>([
  'failed', 'risk_control', 'captcha_required', 'rejected', 'expired',
  'no_response', 'network_error', 'invalid_response', 'storage_error',
])
const phaseLabels: Record<LoginPhase, string> = {
  channel: '渠道 SDK 认证', captcha: '腾讯验证码验证', server_list: '角色区服判断',
  player_login: 'HTTP 游戏会话', material: '登录材料保存',
  account_storage: '账号库同步', wss_connect: 'WSS 建连', wss_login: '游戏 WSS 认证',
  business: '业务请求', connection: '连接记录',
}
const statusLabels: Record<LoginStageStatus, string> = {
  checking: '检查中', passed: '通过', ready: '已保存', closed: '已关闭（非实时在线）',
  not_checked: '尚未验证', failed: '未完成', risk_control: '明确防刷/风控限制',
  captcha_required: '需要验证码', rejected: '服务端拒绝', expired: '明确会话失效',
  no_response: '未收到响应，状态未知', network_error: '网络失败，认证状态未知',
  invalid_response: '响应格式/字段无效', storage_error: '本地保存/同步失败',
}
const substageLabels: Record<LoginCaptchaSubstage, string> = {
  prehandle: '题面初始化', challenge_init: '验证码入口初始化', asset_fetch: '资源获取/解压',
  image_locate: '图片定位', image_locate_bad_input: '图片/尺寸/遮罩异常',
  image_locate_low_score: '定位分数不足', image_locate_ambiguous: '定位歧义',
  image_locate_dual_mismatch: '双指标不一致', image_locate_dependency: '定位依赖缺失',
  pow: 'PoW 计算', tdc_runtime: 'TDC 运行依赖',
  tdc_execute: 'TDC 执行', verify_request: '验证提交', verify_response: '验证响应',
  proof_consume: '证明绑定/消费', gate: '本地锁/保护间隔', cancelled: '已取消',
  unexpected_exception: '未分类本地异常',
  manual_timeout: '人工验证等待超时', manual_bridge: '人工验证交接未完成',
  challenge_rejected: '人工验证后渠道仍要求验证',
  auto_cancelled: '自动验证码已取消', auto_dependency_missing: '自动验证码依赖缺失',
  auto_model_low_confidence: '自动识别置信度不足', auto_model_invalid: '自动识别模型输出无效',
  auto_challenge_changed: '验证码题目发生变化', auto_unsupported_layout: '验证码布局不受支持',
  auto_sdk_rejected: 'SDK 验证被拒绝', auto_sdk_frequency: '检测到频率相关提示',
  auto_timeout: '自动验证码超时', auto_browser_error: '自动验证码浏览器错误',
  auto_gate_blocked: '验证码执行锁不可用或等待超时，验证码步骤未执行', auto_invalid_proof: '验证码证明无效',
  auto_identity_mismatch: '渠道身份不匹配', auto_captcha_repeated: '验证码再次出现',
  auto_risk_control: '服务端明确触发风控', auto_network_profile_unsupported: '验证码网络配置不受支持',
  auto_invalid_configuration: '自动验证码配置无效',
}
const signalSourceLabels: Record<LoginCaptchaSignalSource, string> = {
  page_text: '页面文字', frame_text: '验证码框文字', sdk_callback: 'SDK回调',
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : null
}

export function sanitizeLoginDiagnostics(value: unknown): LoginDiagnostics | undefined {
  const raw = record(value)
  const stages = record(raw?.stages)
  if (raw?.version !== 1 || !stages) return undefined
  const result: LoginDiagnostics = { version: 1, stages: {} }
  for (const phase of LOGIN_PHASES) {
    const entry = record(stages[phase])
    if (!entry || !LOGIN_STAGE_STATUSES.includes(entry.status as LoginStageStatus)) continue
    if (typeof entry.at !== 'string' || entry.at.length > 40
      || !/(?:Z|[+-]\d{2}:\d{2})$/.test(entry.at) || !Number.isFinite(Date.parse(entry.at))) continue
    const safe: LoginStageEvidence = { status: entry.status as LoginStageStatus, at: entry.at }
    if (typeof entry.code === 'number' && Number.isSafeInteger(entry.code)) safe.code = entry.code
    if (phase === 'wss_login' && safe.status === 'passed' && safe.code !== 0) safe.status = 'invalid_response'
    if (typeof entry.httpStatus === 'number' && Number.isInteger(entry.httpStatus)
      && entry.httpStatus >= 100 && entry.httpStatus <= 599) safe.httpStatus = entry.httpStatus
    if (typeof entry.substage === 'string' && LOGIN_CAPTCHA_SUBSTAGES.includes(entry.substage as LoginCaptchaSubstage)) {
      safe.substage = entry.substage as LoginCaptchaSubstage
    }
    if (phase === 'captcha' && safe.substage === 'auto_sdk_frequency'
      && typeof entry.signalSource === 'string'
      && LOGIN_CAPTCHA_SIGNAL_SOURCES.includes(entry.signalSource as LoginCaptchaSignalSource)) {
      safe.signalSource = entry.signalSource as LoginCaptchaSignalSource
    }
    result.stages[phase] = safe
  }
  const failure = record(raw.lastFailure)
  if (failure && LOGIN_PHASES.includes(failure.phase as LoginPhase)) {
    const phase = failure.phase as LoginPhase
    const entry = result.stages[phase]
    if (entry && FAILURE_STATUSES.has(entry.status)) result.lastFailure = { phase, ...entry }
  }
  return result
}

export function loginDiagnosticLines(value: unknown) {
  const diagnostics = sanitizeLoginDiagnostics(value)
  return LOGIN_PHASES.flatMap((phase) => {
    const entry = diagnostics?.stages[phase]
    if (!entry) return []
    const text = phase === 'captcha' && entry.substage === 'auto_sdk_frequency'
      ? `自动验证码未完成（检测到频率相关提示；来源：${entry.signalSource ? signalSourceLabels[entry.signalSource] : '未记录'}）`
      : entry.substage
        ? `${statusLabels[entry.status]}（${substageLabels[entry.substage]}）` : statusLabels[entry.status]
    return [{ phase, label: phaseLabels[phase], text, ...entry }]
  })
}

export function wssVerificationText(value: unknown): string {
  const status = sanitizeLoginDiagnostics(value)?.stages.wss_login?.status
  if (!status) return '尚未验证；有登录 JSON 不代表游戏登录成功'
  if (status === 'passed') return '最近认证已通过（不代表此刻仍在线）'
  return statusLabels[status]
}
