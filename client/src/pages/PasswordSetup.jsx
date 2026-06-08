import React, { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import axios from 'axios'
import { ArrowLeft, KeyRound, CheckCircle, AlertCircle, ShieldCheck } from 'lucide-react'
import { useAuth } from '../hooks/useAuth'

export default function PasswordSetup() {
  const { user, updateUser } = useAuth()
  const navigate = useNavigate()
  // 进入页面时从服务端刷新一次，确保 passwordSet 是最新值
  const [freshPasswordSet, setFreshPasswordSet] = useState(null)
  const [fetchingUser, setFetchingUser] = useState(true)

  useEffect(() => {
    if (!user) return

    let cancelled = false
    axios.get('/auth/me').then(res => {
      if (cancelled) return
      if (res.data) {
        updateUser(res.data)
        setFreshPasswordSet(!!res.data.passwordSet)
      }
    }).catch(() => {
      if (cancelled) return
      setFreshPasswordSet(user?.passwordSet !== undefined ? !!user.passwordSet : null)
    }).finally(() => {
      if (!cancelled) setFetchingUser(false)
    })

    return () => {
      cancelled = true
    }
  }, [user?.id])

  const hasPassword = freshPasswordSet !== null ? freshPasswordSet : !!user?.passwordSet
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  const handleChange = (e) => {
    setForm(prev => ({ ...prev, [e.target.name]: e.target.value }))
    setError('')
    setSuccess('')
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setSuccess('')

    if (form.newPassword.length < 8) {
      setError('新密码至少 8 位')
      return
    }
    if (form.newPassword !== form.confirmPassword) {
      setError('两次输入的新密码不一致')
      return
    }
    if (hasPassword && !form.currentPassword) {
      setError('请输入当前密码')
      return
    }

    setLoading(true)
    try {
      const res = await axios.put('/auth/me/password', form)
      if (res.data.user) {
        updateUser(res.data.user)
        setFreshPasswordSet(!!res.data.user.passwordSet)
      }
      setSuccess(res.data.message || (hasPassword ? '密码已修改' : '密码已设置'))
      setForm({ currentPassword: '', newPassword: '', confirmPassword: '' })
    } catch (err) {
      setError(err.response?.data?.error || '密码设置失败')
    } finally {
      setLoading(false)
    }
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div style={{ width: '100%', maxWidth: 460 }}>
        <button
          className="btn btn-secondary btn-sm"
          onClick={() => navigate('/dashboard')}
          style={{ marginBottom: 20 }}
        >
          <ArrowLeft size={14} /> 返回控制台
        </button>

        <div className="card" style={{ padding: 32 }}>
          {fetchingUser ? (
            <div style={{ textAlign: 'center', padding: '40px 0', color: 'var(--text-secondary)', fontSize: 14 }}>
              <span className="spinner" style={{ display: 'inline-block', marginRight: 8 }}></span>
              加载中...
            </div>
          ) : (
          <>
          <div style={{ textAlign: 'center', marginBottom: 28 }}>
            <div style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              width: 56, height: 56, borderRadius: 14,
              background: hasPassword ? '#EEF2FF' : '#FEF3C7',
              marginBottom: 12
            }}>
              {hasPassword ? <ShieldCheck size={26} color="var(--primary)" /> : <KeyRound size={26} color="var(--warning)" />}
            </div>
            <h2 style={{ fontSize: 19, fontWeight: 600 }}>
              {hasPassword ? '修改登录密码' : '设置登录密码'}
            </h2>
            <p style={{ color: 'var(--text-secondary)', fontSize: 13, marginTop: 6 }}>
              {hasPassword ? '修改后请使用新密码登录。' : '当前账号还没有密码，设置后可使用账号密码登录。'}
            </p>
          </div>

          {error && <div className="alert alert-error" style={{ marginBottom: 16 }}><AlertCircle size={15} /> {error}</div>}
          {success && <div className="alert alert-success" style={{ marginBottom: 16 }}><CheckCircle size={15} /> {success}</div>}

          <form onSubmit={handleSubmit}>
            {hasPassword && (
              <div className="form-group">
                <label className="form-label">当前密码</label>
                <input
                  className="form-input"
                  type="password"
                  name="currentPassword"
                  value={form.currentPassword}
                  onChange={handleChange}
                  placeholder="请输入当前密码"
                  autoComplete="current-password"
                />
              </div>
            )}

            <div className="form-group">
              <label className="form-label">新密码</label>
              <input
                className="form-input"
                type="password"
                name="newPassword"
                value={form.newPassword}
                onChange={handleChange}
                placeholder="至少 8 位"
                autoComplete="new-password"
                required
              />
            </div>

            <div className="form-group">
              <label className="form-label">确认新密码</label>
              <input
                className="form-input"
                type="password"
                name="confirmPassword"
                value={form.confirmPassword}
                onChange={handleChange}
                placeholder="再次输入新密码"
                autoComplete="new-password"
                required
              />
            </div>

            <button className="btn btn-primary btn-lg" type="submit" disabled={loading}>
              {loading ? <span className="spinner"></span> : (hasPassword ? '确认修改密码' : '确认设置密码')}
            </button>
          </form>

          {!hasPassword && (
            <div style={{ marginTop: 16, padding: 12, borderRadius: 10, background: '#FFFBEB', border: '1px solid #FDE68A', color: '#92400E', fontSize: 12, lineHeight: 1.6 }}>
              企业微信、钉钉、飞书等第三方同步/登录创建的账号可能没有本地密码。设置密码后，不影响第三方登录。
            </div>
          )}
          </>
          )}
        </div>
      </div>
    </div>
  )
}
