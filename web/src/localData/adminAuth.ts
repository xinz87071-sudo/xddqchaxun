import type { LoginResponse, MeUser } from '../api/types.ts'

export const LOCAL_ADMIN_TOKEN_PREFIX = 'local-admin:'

export interface LoginInput {
  username?: unknown
  password?: unknown
}

function localAdminCredentials() {
  return {
    username: process.env.XDDQ_LOCAL_ADMIN_USERNAME?.trim() || 'admin',
    password: process.env.XDDQ_LOCAL_ADMIN_PASSWORD || '',
  }
}

export function createLocalAdminToken(now = Date.now()) {
  const nonce = Math.random().toString(36).slice(2)
  return `${LOCAL_ADMIN_TOKEN_PREFIX}${now}:${nonce}`
}

export function isLocalAdminToken(token: unknown): token is string {
  return typeof token === 'string' && token.startsWith(LOCAL_ADMIN_TOKEN_PREFIX)
}

export function localAdminUser(username = localAdminCredentials().username): MeUser {
  return {
    id: 1,
    username,
    role: 'admin',
    role_name: '本地管理员',
    role_id: 'local-admin',
    alliance_id: 0,
    alliance_name: '本地管理',
    total_power: '0',
    region_name: '本地',
    parent_alliance: '',
    flagship_active: true,
    flagship_expires_at: null,
  }
}

export function createLocalAdminLoginResponse(input: LoginInput): LoginResponse | null {
  const credentials = localAdminCredentials()
  if (!credentials.password || input.username !== credentials.username || input.password !== credentials.password) {
    return null
  }

  const user = localAdminUser(credentials.username)
  return {
    ok: true,
    token: createLocalAdminToken(),
    user: {
      id: user.id,
      username: user.username,
      role: 'admin',
      alliance_id: user.alliance_id,
      alliance_name: user.alliance_name,
      role_name: user.role_name,
    },
  }
}

export function localAdminMeResponse(token: unknown): { user: MeUser } | null {
  if (!isLocalAdminToken(token)) return null
  return { user: localAdminUser() }
}

export function extractBearerToken(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const match = value.match(/^Bearer\s+(.+)$/i)
  return match?.[1] || null
}
