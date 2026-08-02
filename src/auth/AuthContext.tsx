import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { fetchMe, login as apiLogin, logout as apiLogout, register as apiRegister } from '../api/endpoints'
import { getToken, setToken } from '../api/client'
import type { MeUser } from '../api/types'

interface AuthState {
  user: MeUser | null
  loading: boolean
  login: (username: string, password: string) => Promise<void>
  register: (input: {
    username: string
    password: string
    gameRoleId: string
    gameRoleName: string
    regionId: number
    unionId: string
  }) => Promise<void>
  logout: () => Promise<void>
  refresh: () => Promise<void>
}

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<MeUser | null>(null)
  const [loading, setLoading] = useState(true)

  const refresh = useCallback(async () => {
    if (!getToken()) {
      setUser(null)
      return
    }
    try {
      const me = await fetchMe()
      setUser(me)
    } catch {
      setToken(null)
      setUser(null)
    }
  }, [])

  useEffect(() => {
    ;(async () => {
      setLoading(true)
      await refresh()
      setLoading(false)
    })()
  }, [refresh])

  const login = useCallback(async (username: string, password: string) => {
    const res = await apiLogin(username, password)
    if (!res.ok || !res.token) {
      throw new Error(res.error || '登录失败')
    }
    setToken(res.token)
    const me = await fetchMe()
    setUser({ ...me, role: me.role ?? res.user.role })
  }, [])

  const register = useCallback(async (input: {
    username: string
    password: string
    gameRoleId: string
    gameRoleName: string
    regionId: number
    unionId: string
  }) => {
    const res = await apiRegister(input)
    if (!res.ok || !res.token) throw new Error(res.error || '注册失败')
    setToken(res.token)
    const me = await fetchMe()
    setUser(me)
  }, [])

  const logout = useCallback(async () => {
    await apiLogout()
    setToken(null)
    setUser(null)
  }, [])

  const value = useMemo(
    () => ({ user, loading, login, register, logout, refresh }),
    [user, loading, login, register, logout, refresh],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
