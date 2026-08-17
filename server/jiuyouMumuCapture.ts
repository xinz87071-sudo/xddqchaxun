import path from 'node:path'

export function isLocalJiuyouMumuCaptureRequest(host: string, nodeEnv: string | undefined) {
  return nodeEnv !== 'production'
    && /^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/i.test(host.trim())
}

export function resolveMumuLoginMaterialPath(result: unknown, secretsRoot: string) {
  const source = result && typeof result === 'object' ? result as Record<string, unknown> : null
  const rawPath = typeof source?.loginMaterialPath === 'string' ? source.loginMaterialPath.trim() : ''
  if (source?.ok !== true || !rawPath) throw new Error('当前 MuMu 未返回可用登录材料')

  const loginMaterialsRoot = path.resolve(secretsRoot, 'login_materials')
  const candidate = path.resolve(rawPath)
  const relative = path.relative(loginMaterialsRoot, candidate)
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !candidate.endsWith('.secrets.json')) {
    throw new Error('当前 MuMu 登录材料位置无效')
  }
  return candidate
}
