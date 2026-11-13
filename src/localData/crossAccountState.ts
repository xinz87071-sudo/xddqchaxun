import { sanitizeLoginDiagnostics } from './loginDiagnostics'

export type CrossAccountLoginState = 'available' | 'verified' | 'unknown' | 'risk' | 'failed' | 'pending'

export interface CrossAccountLoginStateInput {
  tokenStatus?: 'pending' | 'valid' | 'expired' | 'error'
  hasLoginMaterial?: boolean
  loginMaterialPath?: string
  lastError?: string | null
  loginMaterialFileExists?: boolean
  loginDiagnostics?: unknown
}

export function classifyCrossAccountLoginState(input: CrossAccountLoginStateInput): CrossAccountLoginState {
  const diagnostics = sanitizeLoginDiagnostics(input.loginDiagnostics)
  const failure = diagnostics?.lastFailure
  if (failure?.status === 'risk_control' || failure?.status === 'captcha_required') return 'risk'
  if (input.loginMaterialFileExists === false) return 'failed'
  if (failure?.status === 'network_error' || failure?.status === 'no_response') return 'unknown'
  if (failure) return 'failed'
  // Failures must win over a historical material-ready flag.
  const error = String(input.lastError || '')
  if (!diagnostics && /(?:渠道登录|channel).*?(?:\b110403\b|anti[- ]?abuse|风控|防刷|验证码|滑块|冷却)/i.test(error)) return 'risk'
  if (input.tokenStatus === 'error' || input.tokenStatus === 'expired' || error) return 'failed'
  const hasLoginMaterial = input.hasLoginMaterial
    ?? (input.tokenStatus === 'valid' && Boolean(input.loginMaterialPath))
  if (hasLoginMaterial && diagnostics?.stages.wss_login?.status === 'passed') return 'verified'
  if (input.tokenStatus === 'valid' && hasLoginMaterial) return 'available'
  return 'pending'
}

export function crossAccountLoginStateLabel(state: CrossAccountLoginState) {
  switch (state) {
    case 'available': return '材料已获取 · WSS 待验证'
    case 'verified': return '最近 WSS 认证通过 · 非实时在线'
    case 'unknown': return '连接/响应异常 · 登录状态未知'
    case 'risk': return '验证码或限制提示 · 查看发生阶段'
    case 'failed': return '最近任务/登录阶段未完成'
    default: return '待获取登录 JSON'
  }
}
