import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { changePassword } from '../api/endpoints'
import { useAuth } from '../auth/AuthContext'
import { formatDate } from '../utils/format'

export function AccountPage() {
  const { user, logout } = useAuth()
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!user) return null

  const guildPath = user.region_id && user.union_id
    ? `/guild/cross/${user.region_id}/${user.union_id}`
    : null

  async function submit(event: FormEvent) {
    event.preventDefault()
    setMessage(null)
    setError(null)
    try {
      await changePassword(currentPassword, newPassword)
      setCurrentPassword('')
      setNewPassword('')
      setMessage('密码已更新')
    } catch (reason) {
      const data = (reason as { response?: { data?: { message?: string } } })?.response?.data
      setError(data?.message || '修改密码失败')
    }
  }

  return (
    <section className="account-page">
      <h1 className="page-title">个人中心</h1>
      <div className="account-grid">
        <article className="card account-panel">
          <h2>账号信息</h2>
          <dl>
            <dt>用户名</dt><dd>{user.username}</dd>
            <dt>角色名</dt><dd>{user.role_name}</dd>
            <dt>角色 ID</dt><dd className="num">{user.role_id}</dd>
            <dt>权限</dt><dd><span className={`role-badge role-${user.role}`}>{user.role === 'admin' ? '管理员' : user.role === 'member' ? '会员' : '普通用户'}</span></dd>
          </dl>
        </article>
        <article className="card account-panel">
          <h2>绑定妖盟</h2>
          <dl>
            <dt>山头</dt><dd>{user.region_name || '—'}</dd>
            <dt>妖盟</dt><dd>{guildPath ? <Link to={guildPath}>{user.alliance_name}</Link> : user.alliance_name}</dd>
            <dt>会员状态</dt><dd>{user.flagship_active ? '有效' : '未开通'}</dd>
            <dt>到期时间</dt><dd>{user.flagship_expires_at ? formatDate(user.flagship_expires_at, true) : '—'}</dd>
          </dl>
        </article>
      </div>
      <article className="card account-password">
        <h2>修改密码</h2>
        <form className="form form-inline" onSubmit={submit}>
          <label className="field"><span>当前密码</span><input type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required /></label>
          <label className="field"><span>新密码</span><input type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required /></label>
          <button className="btn" type="submit">保存密码</button>
        </form>
        {message && <p className="hint">{message}</p>}
        {error && <p className="error">{error}</p>}
      </article>
      <button className="btn btn-danger" type="button" onClick={() => void logout()}>退出登录</button>
    </section>
  )
}
