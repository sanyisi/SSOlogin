import React, { useState, useEffect } from 'react'
import { useNavigate, useSearchParams, Link } from 'react-router-dom'
import axios from 'axios'
import { useAuth } from '../hooks/useAuth'
import { Shield, Eye, EyeOff, Lock } from 'lucide-react'
import BrandLogo from '../components/BrandLogo'

export default function LoginPage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const { login, user } = useAuth()

  const [tab, setTab] = useState(searchParams.get('reset') || searchParams.get('token') ? 'reset' : 'login')
  const [form, setForm] = useState({ username: '', password: '', confirmPassword: '', mfaCode: '', email: '', displayName: '', emailCode: '' })
  const [showPassword, setShowPassword] = useState(false)
  const [loading, setLoading] = useState(false)
  const [codeSending, setCodeSending] = useState(false)
  const [styleLoaded, setStyleLoaded] = useState(false) // 样式加载完成标志，防止闪烁
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [requireMfa, setRequireMfa] = useState(false)
  const [pendingUserId, setPendingUserId] = useState(null)
  const [oauthProviders, setOauthProviders] = useState([])
  const [loginStyle, setLoginStyle] = useState({ bg_type: 'gradient', bg_color: '#667eea', bg_image: '', bg_image_side: 'right' })
  const [registerEmailVerificationRequired, setRegisterEmailVerificationRequired] = useState(true)
  const [resetChecked, setResetChecked] = useState(false)
  const [resetLinkValid, setResetLinkValid] = useState(false)
  const [resetUser, setResetUser] = useState(null)
  const [forgotCooldown, setForgotCooldown] = useState(0)
  const [registerEmailCooldown, setRegisterEmailCooldown] = useState(0)
  const [wechatQrUrl, setWechatQrUrl] = useState('')
  const [wechatQrLoading, setWechatQrLoading] = useState(false)
  const [pendingToken, setPendingToken] = useState(searchParams.get('pending_token') || '')
  const [pendingStatus, setPendingStatus] = useState(searchParams.get('status') || '')

  const samlRequest = searchParams.get('SAMLRequest')
  const relayState = searchParams.get('RelayState')
  const entityId = searchParams.get('entityId')
  const oauthError = searchParams.get('oauth_error')
  const oauthMessage = searchParams.get('message')
  const authMessageSent = searchParams.get('auth_message_sent')
  const sloSuccess = searchParams.get('slo')
  const resetToken = searchParams.get('token')
  const redirectUrl = searchParams.get('redirect')

  function buildRedirectUrl(targetUrl, token, provider = 'simple') {
    if (!targetUrl || typeof targetUrl !== 'string') return null
    try {
      const target = new URL(targetUrl, window.location.origin)
      if (!['http:', 'https:'].includes(target.protocol)) return null
      if (token) {
        target.searchParams.set('token', token)
        target.searchParams.set('provider', provider)
      }
      return target.toString()
    } catch {
      return null
    }
  }

  function redirectAfterAuth(token, fallback = '/dashboard') {
    const target = buildRedirectUrl(redirectUrl, token)
    if (target) {
      window.location.href = target
      return
    }
    navigate(fallback)
  }

  function getResetSessionCacheKey(token) {
    return `sso:reset-link:${String(token || '').trim()}`
  }

  function readResetSession(token) {
    try {
      const raw = sessionStorage.getItem(getResetSessionCacheKey(token))
      if (!raw) return null
      return JSON.parse(raw)
    } catch {
      return null
    }
  }

  function writeResetSession(token, data) {
    try {
      sessionStorage.setItem(getResetSessionCacheKey(token), JSON.stringify(data))
    } catch {
      // ignore sessionStorage failures
    }
  }

  function clearResetSession(token) {
    try {
      sessionStorage.removeItem(getResetSessionCacheKey(token))
    } catch {
      // ignore sessionStorage failures
    }
  }

  useEffect(() => {
    if (user) {
      const existingToken = localStorage.getItem('sso_token')
      redirectAfterAuth(existingToken)
      return
    }
    if (oauthError) {
      const msgs = {
        feishu_not_configured: '飞书登录未配置，请联系管理员',
        feishu_denied: '已取消飞书授权',
        feishu_token_failed: '飞书授权令牌获取失败，请检查 App ID、App Secret 和回调地址',
        feishu_userinfo_failed: '飞书用户信息获取失败，请检查应用权限',
        feishu_state_mismatch: '飞书登录状态校验失败，请重新登录',
        wechat_not_configured: '企业微信未配置，请联系管理员',
        wechat_denied: '已取消企业微信授权',
        wechat_unauthorized: '企业微信未授权，请先在手机端完成授权后再进入系统',
        wechat_error: '企业微信登录失败，请重试',
        wechat_state_mismatch: '企业微信登录状态校验失败，请重新登录',
        dingtalk_denied: '已取消钉钉授权',
        dingtalk_token_failed: '钉钉授权令牌获取失败，请检查 AppKey、AppSecret 和回调地址',
        dingtalk_userinfo_failed: '钉钉用户信息获取失败，请检查应用权限',
        dingtalk_state_mismatch: '钉钉登录状态校验失败，请重新登录',
        dingtalk_error: '钉钉登录失败，请重试'
      }
      setError(oauthMessage || msgs[oauthError] || 'OAuth 登录失败')
    }
    if (sloSuccess === 'success') setSuccess('已安全退出登录')

    axios.get('/api/settings/oauth/enabled')
      .then(res => setOauthProviders(res.data.providers || []))
      .catch(() => setOauthProviders([]))

    axios.get('/api/settings/login-style')
      .then(res => {
        setLoginStyle({
          bg_type: res.data.bg_type || 'gradient',
          bg_color: res.data.bg_color || '#667eea',
          bg_image: res.data.bg_image || '',
          bg_image_side: res.data.bg_image_side || 'right'
        })
        setStyleLoaded(true)
      })
      .catch(() => setStyleLoaded(true)) // 出错也设为已加载，避免无限等待

    axios.get('/api/settings/register-options')
      .then(res => setRegisterEmailVerificationRequired(res.data?.register_email_verification_required !== false))
      .catch(() => setRegisterEmailVerificationRequired(true))
  }, [user, oauthError, oauthMessage, sloSuccess])

  useEffect(() => {
    if (resetToken) {
      setTab('reset')
      setResetChecked(false)
      setResetLinkValid(false)
      setResetUser(null)
      setError('')
      setSuccess('')
      setForm(prev => ({ ...prev, password: '', confirmPassword: '' }))

      const cached = readResetSession(resetToken)
      if (cached?.valid) {
        setResetUser(cached.user || null)
        setResetLinkValid(true)
        setResetChecked(true)
        return
      }

      let cancelled = false
      axios.post('/auth/reset-password/consume-link', { token: resetToken })
        .then(res => {
          if (cancelled) return
          const userInfo = res.data.user || null
          writeResetSession(resetToken, { valid: true, user: userInfo, checkedAt: Date.now() })
          setResetUser(userInfo)
          setResetLinkValid(true)
        })
        .catch(err => {
          if (cancelled) return
          setResetLinkValid(false)
          setError(err.response?.data?.error || '重置链接无效或已过期')
        })
        .finally(() => {
          if (!cancelled) setResetChecked(true)
        })

      return () => { cancelled = true }
    }
  }, [resetToken])

  useEffect(() => {
    if (forgotCooldown <= 0) return
    const timer = setInterval(() => {
      setForgotCooldown(v => Math.max(0, v - 1))
    }, 1000)
    return () => clearInterval(timer)
  }, [forgotCooldown])

  useEffect(() => {
    if (registerEmailCooldown <= 0) return
    const timer = setInterval(() => {
      setRegisterEmailCooldown(v => Math.max(0, v - 1))
    }, 1000)
    return () => clearInterval(timer)
  }, [registerEmailCooldown])

  // 轮询待登录状态
  useEffect(() => {
    if (!pendingToken || pendingStatus !== 'waiting_auth') return

    const pollInterval = setInterval(async () => {
      try {
        const res = await axios.get(`/oauth/pending-status?token=${pendingToken}`)
        if (res.data.status === 'completed') {
          clearInterval(pollInterval)
          // 授权完成，自动登录
          await login(res.data.token, res.data.user)
          redirectAfterAuth(res.data.token)
        } else if (res.data.status === 'incomplete') {
          clearInterval(pollInterval)
          setPendingStatus('incomplete')
          setError(res.data.message || '企业微信授权未获取到有效邮箱和手机号，请检查企业微信权限后重新扫码')
        } else if (res.data.status === 'expired' || res.data.status === 'not_found') {
          clearInterval(pollInterval)
          setPendingStatus('expired')
          setError('授权已过期，请重新扫码登录')
          setPendingToken('')
        }
      } catch (err) {
        console.error('Poll pending status error:', err)
      }
    }, 2000) // 每2秒轮询一次

    return () => clearInterval(pollInterval)
  }, [pendingToken, pendingStatus, login, navigate])

  const handleChange = (e) => {
    setForm({ ...form, [e.target.name]: e.target.value })
    setError('')
  }

  const handleOAuthProviderClick = async (e, provider) => {
    if (provider.id !== 'wechat-work') return
    e.preventDefault()
    setError('')
    setSuccess('')
    setWechatQrLoading(true)
    try {
      const res = await axios.get('/oauth/wechat-work-qr?format=json')
      if (!res.data?.url) throw new Error('未获取到企业微信扫码地址')
      setWechatQrUrl(res.data.url)
    } catch (err) {
      setError(err.response?.data?.error || '企业微信登录二维码加载失败，请检查企业微信配置')
    } finally {
      setWechatQrLoading(false)
    }
  }

  const handleLogin = async (e) => {
    e.preventDefault()
    if (!form.username || !form.password) {
      setError('请输入用户名和密码')
      return
    }
    setLoading(true)
    setError('')
    try {
      const res = await axios.post('/auth/login', {
        username: form.username,
        password: form.password,
        mfaCode: form.mfaCode || undefined
      })
      if (res.data.requireMfa) {
        setRequireMfa(true)
        setPendingUserId(res.data.userId)
        setLoading(false)
        return
      }
      await login(res.data.token, res.data.user, res.data.refreshToken)
      if (samlRequest && entityId) {
        await handleSamlCallback(res.data.token)
      } else {
        redirectAfterAuth(res.data.token)
      }
    } catch (err) {
      setError(err.response?.data?.error || '登录失败，请重试')
    }
    setLoading(false)
  }

  const handleSendRegisterEmailCode = async () => {
    const email = String(form.email || '').trim().toLowerCase()
    if (!email) {
      setError('请先输入注册邮箱')
      return
    }
    setCodeSending(true)
    setError('')
    setSuccess('')
    try {
      const res = await axios.post('/auth/register/email-code', { email })
      setRegisterEmailCooldown(res.data?.expiresIn ? Math.min(300, Number(res.data.expiresIn)) : 300)
      setSuccess('注册验证码已发送，请查收邮箱，10 分钟内有效。')
    } catch (err) {
      const retryAfter = Number(err.response?.data?.retryAfter || 0)
      if (retryAfter > 0) setRegisterEmailCooldown(retryAfter)
      setError(err.response?.data?.error || '注册验证码发送失败')
    } finally {
      setCodeSending(false)
    }
  }

  const handleMfaVerify = async (e) => {
    e.preventDefault()
    if (!form.mfaCode) { setError('请输入 MFA 验证码'); return }
    setLoading(true)
    setError('')
    try {
      const res = await axios.post('/auth/mfa/verify', { userId: pendingUserId, mfaCode: form.mfaCode })
      await login(res.data.token, res.data.user, res.data.refreshToken)
      if (samlRequest && entityId) {
        await handleSamlCallback(res.data.token)
      } else {
        redirectAfterAuth(res.data.token)
      }
    } catch (err) {
      setError(err.response?.data?.error || 'MFA 验证失败')
    }
    setLoading(false)
  }

  const handleSamlCallback = async (token) => {
    try {
      const res = await axios.post('/saml/assertion', {
        token,
        spEntityId: entityId || decodeURIComponent(atob(samlRequest || '')),
        relayState: relayState || ''
      })
      const form = document.createElement('form')
      form.method = 'POST'
      form.action = res.data.acsUrl
      const samlInput = document.createElement('input')
      samlInput.type = 'hidden'
      samlInput.name = 'SAMLResponse'
      samlInput.value = res.data.samlResponse
      form.appendChild(samlInput)
      if (res.data.relayState) {
        const rsInput = document.createElement('input')
        rsInput.type = 'hidden'
        rsInput.name = 'RelayState'
        rsInput.value = res.data.relayState
        form.appendChild(rsInput)
      }
      document.body.appendChild(form)
      form.submit()
    } catch (err) {
      console.error('SAML assertion 失败:', err)
      navigate('/dashboard')
    }
  }

  const handleRegister = async (e) => {
    e.preventDefault()
    if (!form.username || !form.email || !form.password || (registerEmailVerificationRequired && !form.emailCode)) {
      setError(registerEmailVerificationRequired ? '请填写所有必填项并完成邮箱验证' : '请填写所有必填项')
      return
    }
    if (registerEmailVerificationRequired && !/^\d{6}$/.test(String(form.emailCode).trim())) {
      setError('请输入 6 位邮箱验证码')
      return
    }
    setLoading(true)
    setError('')
    try {
      const res = await axios.post('/auth/register', {
        username: form.username,
        email: String(form.email || '').trim().toLowerCase(),
        password: form.password,
        displayName: form.displayName,
        emailCode: registerEmailVerificationRequired ? String(form.emailCode).trim() : ''
      })
      await login(res.data.token, res.data.user, res.data.refreshToken)
      redirectAfterAuth(res.data.token)
    } catch (err) {
      setError(err.response?.data?.error || '注册失败')
    }
    setLoading(false)
  }

  const handleForgotPassword = async (e) => {
    e.preventDefault()
    if (!form.email) {
      setError('请输入邮箱地址')
      return
    }
    setLoading(true)
    setError('')
    setSuccess('')
    try {
      const res = await axios.post('/auth/forgot-password', { email: form.email })
      setForgotCooldown(300)
      setSuccess(res.data.message || '如果该邮箱存在，密码重置邮件已发送')
    } catch (err) {
      const retryAfter = Number(err.response?.data?.retryAfter || 0)
      if (retryAfter > 0) setForgotCooldown(retryAfter)
      setError(err.response?.data?.error || '密码找回邮件发送失败')
    }
    setLoading(false)
  }

  const handleResetPassword = async (e) => {
    e.preventDefault()
    if (!resetToken) {
      setError('重置链接缺少 token，请重新申请密码找回')
      return
    }
    if (!resetLinkValid) {
      setError('重置链接无效、已使用或已过期，请重新申请密码找回')
      return
    }
    if (!form.password || form.password.length < 8) {
      setError('新密码至少 8 位')
      return
    }
    if (form.password !== form.confirmPassword) {
      setError('两次输入的新密码不一致')
      return
    }
    setLoading(true)
    setError('')
    setSuccess('')
    try {
      const res = await axios.post('/auth/reset-password', { token: resetToken, password: form.password })
      clearResetSession(resetToken)
      setError('')
      setSuccess(res.data.message || '密码已重置，请使用新密码登录')
      setResetChecked(false)
      setResetLinkValid(false)
      setResetUser(null)
      setForm({ ...form, password: '', confirmPassword: '' })
      setTab('login')
      navigate('/login', { replace: true })
    } catch (err) {
      setError(err.response?.data?.error || '密码重置失败')
    }
    setLoading(false)
  }

  const hasImage = !!loginStyle.bg_image
  const isImageMode = hasImage && loginStyle.bg_type === 'image'

  // ======================== 表单内容（复用） ========================
  const renderFormContent = () => (
    <>
      <div style={{ textAlign: 'center', marginBottom: 28 }}>
        <div style={{
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          width: 60, height: 60, borderRadius: 16,
          background: 'transparent',
          marginBottom: 12
        }}>
          <BrandLogo size={60} compact />
        </div>
        <h1 style={{ fontSize: 22, fontWeight: 700, margin: 0, color: '#1f2937' }}>企业 SSO 统一登录</h1>
        <p style={{ color: '#6b7280', fontSize: 14, marginTop: 6 }}>
          {samlRequest ? `登录以访问 ${entityId || '应用'}` : '一次登录，畅行所有系统'}
        </p>
      </div>

      {samlRequest && (
        <div style={{ padding: '10px 14px', background: '#eff6ff', borderRadius: 8, border: '1px solid #bfdbfe', marginBottom: 20, fontSize: 13, color: '#1e40af', display: 'flex', alignItems: 'center', gap: 8 }}>
          <Shield size={14} />
          <span>正在为你跳转到 <strong>{entityId || '关联系统'}</strong>，请先完成登录验证</span>
        </div>
      )}

      {error && <div style={{ padding: '10px 14px', background: '#fef2f2', borderRadius: 8, border: '1px solid #fecaca', marginBottom: 16, fontSize: 13, color: '#991b1b' }}>{error}</div>}
      {success && <div style={{ padding: '10px 14px', background: '#f0fdf4', borderRadius: 8, border: '1px solid #bbf7d0', marginBottom: 16, fontSize: 13, color: '#166534' }}>{success}</div>}

      {pendingStatus === 'waiting_auth' && pendingToken ? (
        <div style={{ textAlign: 'center', padding: '30px 0' }}>
          <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 64, height: 64, borderRadius: 16, background: '#eef2ff', marginBottom: 16 }}>
            <svg width="32" height="32" viewBox="0 0 24 24" fill="#4f46e5"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/></svg>
          </div>
          <h3 style={{ fontSize: 18, fontWeight: 600, margin: '0 0 8px', color: '#1f2937' }}>等待手机授权</h3>
          <p style={{ color: '#6b7280', fontSize: 14, margin: '0 0 20px', lineHeight: 1.6 }}>
            {authMessageSent === '0' ? (
              <>
                授权消息发送失败，请点击下方按钮打开企业微信授权页<br/>
                完成邮箱/手机号授权后将自动登录
              </>
            ) : (
              <>
                已向您的企业微信发送授权消息<br/>
                请点击消息完成邮箱/手机号授权
              </>
            )}
          </p>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '10px 16px', background: '#f3f4f6', borderRadius: 8, fontSize: 13, color: '#6b7280' }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#6b7280" strokeWidth="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
            <span>授权有效期 5 分钟，完成后将自动登录</span>
          </div>
          {authMessageSent === '0' && (
            <button
              type="button"
              onClick={() => { window.location.href = `/oauth/wechat-work-mobile?pending_token=${encodeURIComponent(pendingToken)}` }}
              style={{ display: 'block', width: '100%', marginTop: 20, padding: '11px', background: '#07c160', border: 'none', borderRadius: 8, color: 'white', cursor: 'pointer', fontSize: 14, fontWeight: 600 }}
            >
              打开企业微信授权
            </button>
          )}
          <button
            type="button"
            onClick={() => { setPendingToken(''); setPendingStatus(''); setError('') }}
            style={{ display: 'block', width: '100%', marginTop: 20, padding: '10px', background: 'none', border: '1px solid #d1d5db', borderRadius: 8, color: '#374151', cursor: 'pointer', fontSize: 14 }}
          >
            返回重新登录
          </button>
        </div>
      ) : requireMfa ? (
        <form onSubmit={handleMfaVerify}>
          <div style={{ textAlign: 'center', marginBottom: 24 }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 48, height: 48, borderRadius: 12, background: '#eef2ff', marginBottom: 12 }}>
              <Lock size={22} color="#4f46e5" />
            </div>
            <h3 style={{ fontSize: 17, fontWeight: 600 }}>双因素验证</h3>
            <p style={{ color: '#6b7280', fontSize: 13, marginTop: 4 }}>请打开 Authenticator 应用，输入 6 位验证码</p>
          </div>
          <div style={{ marginBottom: 16 }}>
            <label style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 6, color: '#374151' }}>MFA 验证码</label>
            <input
              style={{ width: '100%', padding: '10px 14px', border: '1px solid #d1d5db', borderRadius: 8, fontSize: 20, textAlign: 'center', letterSpacing: 8, boxSizing: 'border-box' }}
              name="mfaCode"
              placeholder="请输入 6 位验证码"
              value={form.mfaCode}
              onChange={handleChange}
              maxLength={6}
              autoFocus
            />
          </div>
          <button style={{ width: '100%', padding: '12px', background: '#4f46e5', color: 'white', border: 'none', borderRadius: 8, fontSize: 15, fontWeight: 600, cursor: 'pointer' }} type="submit" disabled={loading}>
            {loading ? '验证中...' : '验证'}
          </button>
          <button
            type="button"
            style={{ display: 'block', width: '100%', marginTop: 12, background: 'none', color: '#4f46e5', border: 'none', cursor: 'pointer', fontSize: 13 }}
            onClick={() => { setRequireMfa(false); setPendingUserId(null); setForm({ ...form, mfaCode: '' }) }}
          >返回登录</button>
        </form>
      ) : (
        <>
          {!samlRequest && (
            <div style={{ display: 'flex', borderBottom: '1px solid #e5e7eb', marginBottom: 24 }}>
              {['login', 'register'].map(t => (
                <button key={t}
                  onClick={() => { setTab(t); setError(''); setSuccess('') }}
                  style={{
                    flex: 1, padding: '10px 0', background: 'none', border: 'none',
                    borderBottom: tab === t ? '2px solid #4f46e5' : '2px solid transparent',
                    color: tab === t ? '#4f46e5' : '#6b7280',
                    fontWeight: tab === t ? 600 : 400,
                    cursor: 'pointer', transition: 'all 0.15s', marginBottom: -1
                  }}
                >
                  {t === 'login' ? '登录' : '注册'}
                </button>
              ))}
            </div>
          )}

          {(tab === 'login' || (samlRequest && tab !== 'forgot')) && (
            <form onSubmit={handleLogin}>
              <div style={{ marginBottom: 18 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 6, color: '#374151' }}>工号 / 邮箱</label>
                <input
                  style={{ width: '100%', padding: '12px 16px', border: '1px solid #d1d5db', borderRadius: 10, fontSize: 15, boxSizing: 'border-box' }}
                  name="username"
                  placeholder="请输入工号或邮箱"
                  value={form.username}
                  onChange={handleChange}
                  autoFocus
                />
              </div>
              <div style={{ marginBottom: 22 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 6, color: '#374151' }}>密码</label>
                <div style={{ position: 'relative' }}>
                  <input
                    style={{ width: '100%', padding: '12px 44px 12px 16px', border: '1px solid #d1d5db', borderRadius: 10, fontSize: 15, boxSizing: 'border-box' }}
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    placeholder="请输入密码"
                    value={form.password}
                    onChange={handleChange}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: '#9ca3af', padding: 4, cursor: 'pointer' }}
                  >
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: -10, marginBottom: 16 }}>
                <span />
                <button
                  type="button"
                  onClick={() => { setTab('forgot'); setError(''); setSuccess('') }}
                  style={{ background: 'none', border: 'none', color: '#4f46e5', cursor: 'pointer', fontSize: 13, padding: 0 }}
                >忘记密码？</button>
              </div>
              <button style={{ width: '100%', padding: '14px', background: '#4f46e5', color: 'white', border: 'none', borderRadius: 10, fontSize: 16, fontWeight: 600, cursor: 'pointer', marginBottom: oauthProviders.length > 0 ? 18 : 0 }} type="submit" disabled={loading}>
                {loading ? '登录中...' : '登录'}
              </button>

              {oauthProviders.length > 0 && (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', margin: '18px 0', color: '#9ca3af', fontSize: 12 }}>
                    <div style={{ flex: 1, height: 1, background: '#e5e7eb' }}></div>
                    <span style={{ padding: '0 12px' }}>或使用第三方账号登录</span>
                    <div style={{ flex: 1, height: 1, background: '#e5e7eb' }}></div>
                  </div>
                  <div style={{ display: 'flex', gap: 10 }}>
                    {oauthProviders.filter(p => p.id !== 'github').map(provider => (
                      <a
                        key={provider.id}
                        href={provider.id === 'wechat-work' ? '/oauth/wechat-work-qr' : `/oauth/${provider.id}`}
                        onClick={(e) => handleOAuthProviderClick(e, provider)}
                        style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '10px', border: '1px solid #d1d5db', borderRadius: 8, textDecoration: 'none', color: '#374151', fontSize: 14, fontWeight: 500, cursor: 'pointer' }}
                      >
                        {provider.icon === 'wechat' && (
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="#07C160"><path d="M4.5 4.5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h15a1 1 0 0 0 1-1v-13a1 1 0 0 0-1-1h-15zm6.75 4.125c-.621 0-1.125.504-1.125 1.125v4.125h2.25c.621 0 1.125.504 1.125 1.125s-.504 1.125-1.125 1.125H8.625c-.621 0-1.125-.504-1.125-1.125V9.75c0-.621.504-1.125 1.125-1.125h2.625zm2.25 0H15c.621 0 1.125.504 1.125 1.125v2.625h1.125c.621 0 1.125.504 1.125 1.125s-.504 1.125-1.125 1.125H15c-.621 0-1.125-.504-1.125-1.125v-4.875c0-.621.504-1.125 1.125-1.125z"/></svg>
                        )}
                        {provider.icon === 'feishu' && (
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="#3370FF"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 3c.83 0 1.5.67 1.5 1.5S12.83 8 12 8s-1.5-.67-1.5-1.5S11.17 5 12 5zm-5 5.5c0-1.1.9-2 2-2h6c1.1 0 2 .9 2 2s-.9 2-2 2H9c-1.1 0-2-.9-2-2z"/></svg>
                        )}
                        {provider.icon === 'dingtalk' && (
                          <svg width="16" height="16" viewBox="0 0 24 24" fill="#0089FF"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm4.64 6.8c-.15 1.58-.8 5.42-1.13 7.19-.14.75-.42 1-.68 1.03-.58.05-1.02-.38-1.58-.75-.88-.58-1.38-.94-2.23-1.5-.99-.65-.35-1.01.22-1.59.15-.15 2.71-2.48 2.76-2.69a.2.2 0 00-.05-.18c-.06-.05-.14-.03-.2-.02-.09.02-1.49.95-4.22 2.79-.4.27-.76.41-1.08.4-.36-.01-1.04-.2-1.55-.37-.63-.2-1.12-.31-1.08-.66.02-.18.27-.36.74-.55 2.92-1.27 4.86-2.11 5.83-2.51 2.78-1.16 3.35-1.36 3.73-1.36.08 0 .27.02.39.12.1.08.13.19.14.27-.01.06.01.24 0 .38z"/></svg>
                        )}
                        {provider.name}
                      </a>
                    ))}
                  </div>
                  {wechatQrLoading && (
                    <div style={{ marginTop: 14, padding: 14, borderRadius: 10, background: '#f9fafb', border: '1px solid #e5e7eb', textAlign: 'center', color: '#6b7280', fontSize: 13 }}>
                      正在加载企业微信二维码...
                    </div>
                  )}
                  {wechatQrUrl && (
                    <div style={{ marginTop: 14, padding: 14, borderRadius: 10, background: '#f9fafb', border: '1px solid #e5e7eb', textAlign: 'center' }}>
                      <div style={{ fontSize: 14, fontWeight: 600, color: '#1f2937', marginBottom: 10 }}>企业微信扫码登录</div>
                      <iframe
                        title="企业微信扫码登录"
                        src={wechatQrUrl}
                        style={{ width: '100%', height: 360, border: 'none', borderRadius: 8, background: '#fff' }}
                      />
                      <button
                        type="button"
                        onClick={() => setWechatQrUrl('')}
                        style={{ marginTop: 10, background: 'none', border: 'none', color: '#6b7280', cursor: 'pointer', fontSize: 13 }}
                      >
                        收起二维码
                      </button>
                    </div>
                  )}
                </>
              )}
            </form>
          )}

          {tab === 'forgot' && (
            <form onSubmit={handleForgotPassword}>
              <div style={{ textAlign: 'center', marginBottom: 22 }}>
                <h3 style={{ fontSize: 17, fontWeight: 600, marginBottom: 6 }}>找回密码</h3>
                <p style={{ color: '#6b7280', fontSize: 13 }}>输入账号邮箱，系统会发送密码重置链接。</p>
              </div>
              <div style={{ marginBottom: 18 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 6, color: '#374151' }}>邮箱地址</label>
                <input style={{ width: '100%', padding: '12px 16px', border: '1px solid #d1d5db', borderRadius: 10, fontSize: 15, boxSizing: 'border-box' }} name="email" type="email" placeholder="请输入注册邮箱" value={form.email} onChange={handleChange} />
              </div>
              <button style={{ width: '100%', padding: '14px', background: '#4f46e5', color: 'white', border: 'none', borderRadius: 10, fontSize: 16, fontWeight: 600, cursor: forgotCooldown > 0 ? 'not-allowed' : 'pointer' }} type="submit" disabled={loading || forgotCooldown > 0}>
                {loading ? '发送中...' : forgotCooldown > 0 ? `${forgotCooldown}s 后可重发` : '发送重置邮件'}
              </button>
              <button type="button" onClick={() => { setTab('login'); setError(''); setSuccess('') }} style={{ width: '100%', marginTop: 12, background: 'none', color: '#4f46e5', border: 'none', cursor: 'pointer', fontSize: 13 }}>返回登录</button>
            </form>
          )}

          {tab === 'reset' && !samlRequest && (
            <form onSubmit={handleResetPassword}>
              <div style={{ textAlign: 'center', marginBottom: 22 }}>
                <h3 style={{ fontSize: 17, fontWeight: 600, marginBottom: 6 }}>重置密码</h3>
                <p style={{ color: '#6b7280', fontSize: 13 }}>
                  {resetChecked && resetLinkValid
                    ? `正在为 ${resetUser?.displayName || resetUser?.username || '当前账号'} 设置新密码，提交成功后该链接才会失效。`
                    : '正在校验重置链接，请勿重复申请新的密码找回邮件。'}
                </p>
              </div>
              {!resetChecked ? (
                <div style={{ textAlign: 'center', color: '#6b7280', fontSize: 13, padding: '20px 0' }}>链接校验中...</div>
              ) : resetLinkValid ? (
                <>
                  <div style={{ marginBottom: 16 }}>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 6, color: '#374151' }}>新密码</label>
                    <input style={{ width: '100%', padding: '12px 16px', border: '1px solid #d1d5db', borderRadius: 10, fontSize: 15, boxSizing: 'border-box' }} name="password" type="password" placeholder="至少 8 位" value={form.password} onChange={handleChange} />
                  </div>
                  <div style={{ marginBottom: 22 }}>
                    <label style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 6, color: '#374151' }}>确认新密码</label>
                    <input style={{ width: '100%', padding: '12px 16px', border: '1px solid #d1d5db', borderRadius: 10, fontSize: 15, boxSizing: 'border-box' }} name="confirmPassword" type="password" placeholder="再次输入新密码" value={form.confirmPassword} onChange={handleChange} />
                  </div>
                  <button style={{ width: '100%', padding: '14px', background: '#4f46e5', color: 'white', border: 'none', borderRadius: 10, fontSize: 16, fontWeight: 600, cursor: 'pointer' }} type="submit" disabled={loading}>
                    {loading ? '重置中...' : '确认重置'}
                  </button>
                </>
              ) : (
                <div style={{ textAlign: 'center', color: '#991b1b', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 8, padding: 12, fontSize: 13 }}>
                  该重置链接无效、已打开过或已过期，请返回登录页重新申请密码找回。
                </div>
              )}
              <Link to="/login" style={{ display: 'block', textAlign: 'center', marginTop: 12, color: '#4f46e5', textDecoration: 'none', fontSize: 13 }}>返回登录</Link>
            </form>
          )}

          {tab === 'register' && !samlRequest && (
            <form onSubmit={handleRegister}>
              <div style={{ marginBottom: 16 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 6, color: '#374151' }}>用户名 <span style={{ color: '#ef4444' }}>*</span></label>
                <input style={{ width: '100%', padding: '12px 16px', border: '1px solid #d1d5db', borderRadius: 10, fontSize: 15, boxSizing: 'border-box' }} name="username" placeholder="设置用户名" value={form.username} onChange={handleChange} />
              </div>
              <div style={{ marginBottom: 16 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 6, color: '#374151' }}>邮箱 <span style={{ color: '#ef4444' }}>*</span></label>
                <div style={{ display: 'flex', gap: 10 }}>
                  <input style={{ width: '100%', padding: '12px 16px', border: '1px solid #d1d5db', borderRadius: 10, fontSize: 15, boxSizing: 'border-box' }} name="email" type="email" placeholder="请输入邮箱" value={form.email} onChange={(e) => { handleChange(e); setForm(prev => ({ ...prev, emailCode: '' })) }} />
                  {registerEmailVerificationRequired && (
                    <button
                      type="button"
                      onClick={handleSendRegisterEmailCode}
                      disabled={codeSending || registerEmailCooldown > 0 || !form.email}
                      style={{ padding: '0 14px', whiteSpace: 'nowrap', borderRadius: 10, border: '1px solid #d1d5db', background: '#fff', color: '#374151', cursor: codeSending || registerEmailCooldown > 0 || !form.email ? 'not-allowed' : 'pointer' }}
                    >
                      {codeSending ? '发送中' : registerEmailCooldown > 0 ? `${registerEmailCooldown}s` : '发送验证码'}
                    </button>
                  )}
                </div>
              </div>
              {registerEmailVerificationRequired && (
                <div style={{ marginBottom: 16 }}>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 6, color: '#374151' }}>邮箱验证码 <span style={{ color: '#ef4444' }}>*</span></label>
                  <input style={{ width: '100%', padding: '12px 16px', border: '1px solid #d1d5db', borderRadius: 10, fontSize: 15, boxSizing: 'border-box' }} name="emailCode" inputMode="numeric" maxLength={6} placeholder="请输入 6 位验证码" value={form.emailCode} onChange={e => setForm(prev => ({ ...prev, emailCode: e.target.value.replace(/\D/g, '').slice(0, 6) }))} />
                </div>
              )}
              <div style={{ marginBottom: 16 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 6, color: '#374151' }}>显示名称</label>
                <input style={{ width: '100%', padding: '12px 16px', border: '1px solid #d1d5db', borderRadius: 10, fontSize: 15, boxSizing: 'border-box' }} name="displayName" placeholder="设置昵称（可选）" value={form.displayName} onChange={handleChange} />
              </div>
              <div style={{ marginBottom: 22 }}>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 500, marginBottom: 6, color: '#374151' }}>密码 <span style={{ color: '#ef4444' }}>*</span></label>
                <div style={{ position: 'relative' }}>
                  <input
                    style={{ width: '100%', padding: '12px 44px 12px 16px', border: '1px solid #d1d5db', borderRadius: 10, fontSize: 15, boxSizing: 'border-box' }}
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    placeholder="至少 8 位"
                    value={form.password}
                    onChange={handleChange}
                  />
                  <button type="button" onClick={() => setShowPassword(!showPassword)} style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: '#9ca3af', padding: 4, cursor: 'pointer' }}>
                    {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                  </button>
                </div>
              </div>
              <button style={{ width: '100%', padding: '14px', background: '#4f46e5', color: 'white', border: 'none', borderRadius: 10, fontSize: 16, fontWeight: 600, cursor: 'pointer' }} type="submit" disabled={loading}>
                {loading ? '注册中...' : '注册账号'}
              </button>
            </form>
          )}
        </>
      )}
    </>
  )

  // ======================== 主渲染 ========================
  // 背景色计算（基于最新状态）
  const pageBg = isImageMode
    ? '#f0f2f5'
    : loginStyle.bg_type === 'color'
      ? loginStyle.bg_color
      : 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)'

  // 样式未加载时不渲染主内容，避免闪烁
  if (!styleLoaded) {
    return (
      <div style={{
        minHeight: '100vh',
        background: pageBg,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center'
      }}>
        <div style={{
          width: 40, height: 40,
          border: '3px solid rgba(255,255,255,0.3)',
          borderTopColor: '#fff',
          borderRadius: '50%',
          animation: 'spin 0.8s linear infinite'
        }} />
        <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
      </div>
    )
  }

  return (
    <div style={{
      minHeight: '100vh',
      background: pageBg,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '20px',
      boxSizing: 'border-box'
    }}>
      {isImageMode ? (
        /* ═══ 图片模式：左右分栏，尽量占满屏幕 ═══ */
        <div style={{
          display: 'flex',
          width: '100%',
          maxWidth: 1600,
          height: '85vh',
          minHeight: 580,
          borderRadius: 24,
          overflow: 'hidden',
          boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)',
          background: '#fff'
        }}>
          {/* 左侧图片：flex 比例占约 65% */}
          {loginStyle.bg_image_side === 'left' && (
            <div style={{ flex: 5, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#e8e8e8', overflow: 'hidden' }}>
              <img src={loginStyle.bg_image} alt="登录背景"
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
              />
            </div>
          )}

          {/* 表单侧：固定 520px，约占 35% */}
          <div style={{ width: 520, display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '48px 56px', background: '#fff', overflowY: 'auto' }}>
            {renderFormContent()}
          </div>

          {/* 右侧图片 */}
          {loginStyle.bg_image_side === 'right' && (
            <div style={{ flex: 5, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#e8e8e8', overflow: 'hidden' }}>
              <img src={loginStyle.bg_image} alt="登录背景"
                style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
              />
            </div>
          )}
        </div>
      ) : (
        /* ═══ 非图片模式：居中卡片，加宽到 520px ═══ */
        <div style={{ width: '100%', maxWidth: 520 }}>
          <div style={{ textAlign: 'center', marginBottom: 32 }}>
            <div style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              width: 60, height: 60, borderRadius: 16,
              background: 'transparent',
              marginBottom: 12
            }}>
              <BrandLogo size={60} variant="light" />
            </div>
            <h1 style={{ color: 'white', fontSize: 24, fontWeight: 700, margin: 0 }}>企业 SSO 统一登录</h1>
            <p style={{ color: 'rgba(255,255,255,0.8)', fontSize: 14, marginTop: 6 }}>
              {samlRequest ? `登录以访问 ${entityId || '应用'}` : '一次登录，畅行所有系统'}
            </p>
          </div>

          <div style={{ background: 'white', borderRadius: 20, padding: '40px 48px', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.1)' }}>
            {renderFormContent()}
          </div>

          <p style={{ textAlign: 'center', color: 'rgba(255,255,255,0.6)', fontSize: 12, marginTop: 16 }}>
            © 2026 企业 SSO 统一登录系统 · 基于 SAML 2.0 / OAuth 2.0
          </p>
        </div>
      )}
    </div>
  )
}
