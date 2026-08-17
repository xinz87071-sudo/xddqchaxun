export type CrossAccountLoginState = 'available' | 'risk' | 'failed' | 'pending'

export interface CrossAccountLoginStateInput {
  tokenStatus?: 'pending' | 'valid' | 'expired' | 'error'
  hasLoginMaterial?: boolean
  loginMaterialPath?: string
  lastError?: string | null
}

export function classifyCrossAccountLoginState(input: CrossAccountLoginStateInput): CrossAccountLoginState {
  const hasLoginMaterial = input.hasLoginMaterial
    ?? (input.tokenStatus === 'valid' && Boolean(input.loginMaterialPath))
  if (input.tokenStatus === 'valid' && hasLoginMaterial) return 'available'

  const error = String(input.lastError || '')
  if (/(?:\b110403\b|anti[- ]?abuse|风控|防刷|验证码|滑块|冷却)/i.test(error)) return 'risk'
  if (input.tokenStatus === 'error' || input.tokenStatus === 'expired' || error) return 'failed'
  return 'pending'
}

export function crossAccountLoginStateLabel(state: CrossAccountLoginState) {
  switch (state) {
    case 'available': return '登录 JSON 可用'
    case 'risk': return '风控拦截'
    case 'failed': return '登录 JSON 不可用'
    default: return '待获取登录 JSON'
  }
}
