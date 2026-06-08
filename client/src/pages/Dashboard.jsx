import React, { useState, useEffect } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import axios from 'axios'
import { useAuth } from '../hooks/useAuth'
import {
  LogOut, Settings, Grid, Clock, Lock, CheckCircle, AlertCircle,
  ExternalLink, User, ChevronRight, KeyRound, BarChart2, Mail,
  Phone, Building2, Briefcase, Hash, ShieldCheck, Activity, Globe, Users
} from 'lucide-react'
import BrandLogo from '../components/BrandLogo'

export default function Dashboard() {
  const { user, logout, updateUser } = useAuth()
  const navigate = useNavigate()
  const [activeTab, setActiveTab] = useState('overview')
  const [apps, setApps] = useState([])
  const [stats, setStats] = useState(null)
  const [loading, setLoading] = useState(true)
  const [profileForm, setProfileForm] = useState({ email: '', phone: '', emailCode: '' })
  const [profileSaving, setProfileSaving] = useState(false)
  const [codeSending, setCodeSending] = useState(false)
  const [emailCodeCooldown, setEmailCodeCooldown] = useState(0)
  const [profileMessage, setProfileMessage] = useState('')
  const [profileError, setProfileError] = useState('')

  const formatReadonly = (value) => value || '-'
  const sourceLabels = {
    local: '本地账号',
    wechat: '企业微信',
    dingtalk: '钉钉',
    feishu: '飞书'
  }
  const thirdPartyProviderLabels = {
    wechat: '企业微信',
    dingtalk: '钉钉',
    feishu: '飞书'
  }
  const roleLabels = {
    admin: '管理员',
    user: '普通用户'
  }

  const tabs = [
    { key: 'overview', label: '概览', icon: BarChart2 },
    { key: 'profile', label: '个人资料', icon: User },
    { key: 'apps', label: 'SSO 应用', icon: Grid },
    { key: 'security', label: '安全设置', icon: ShieldCheck }
  ]

  useEffect(() => {
    if (!user) {
      setApps([])
      setStats(null)
      setLoading(true)
      return
    }

    let cancelled = false
    setLoading(true)

    Promise.all([
      axios.get('/api/apps/public').then(r => r.data.apps || []),
      user.role === 'admin' ? axios.get('/api/users/stats').then(r => r.data) : Promise.resolve(null)
    ])
      .then(([appsData, statsData]) => {
        if (cancelled) return
        setApps(appsData)
        setStats(statsData)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [user?.id, user?.role])

  useEffect(() => {
    if (user) {
      setProfileForm({
        email: user.email || '',
        phone: user.phone || '',
        emailCode: ''
      })
      setProfileError('')
      setProfileMessage('')
    }
  }, [user?.id, user?.email, user?.phone])

  useEffect(() => {
    if (emailCodeCooldown <= 0) return
    const timer = setInterval(() => {
      setEmailCodeCooldown(v => Math.max(0, v - 1))
    }, 1000)
    return () => clearInterval(timer)
  }, [emailCodeCooldown])

  const handleSendEmailCode = async () => {
    setCodeSending(true)
    setProfileError('')
    setProfileMessage('')
    try {
      const res = await axios.post('/auth/me/email-code', { email: profileForm.email })
      setEmailCodeCooldown(res.data?.expiresIn ? Math.min(300, Number(res.data.expiresIn)) : 300)
      setProfileMessage('验证码已发送，请查收邮箱，10 分钟内有效。')
    } catch (err) {
      const retryAfter = Number(err.response?.data?.retryAfter || 0)
      if (retryAfter > 0) setEmailCodeCooldown(retryAfter)
      setProfileError(err.response?.data?.error || '验证码发送失败')
    } finally {
      setCodeSending(false)
    }
  }

  const handleProfileSubmit = async (e) => {
    e.preventDefault()
    setProfileSaving(true)
    setProfileError('')
    setProfileMessage('')
    try {
      const res = await axios.put('/auth/me', profileForm)
      updateUser(res.data.user, res.data.token)
      setProfileMessage('个人邮箱和手机号已保存，后续企业微信同步不会覆盖你手动设置的信息。')
    } catch (err) {
      setProfileError(err.response?.data?.error || '保存失败')
    } finally {
      setProfileSaving(false)
    }
  }

  const handleLogout = async () => {
    await logout()
    navigate('/login')
  }

  const handleSsoLogin = async (app) => {
    try {
      const token = localStorage.getItem('sso_token')
      if (!token) {
        alert('当前登录状态已失效，请重新登录 SSO。')
        navigate('/login')
        return
      }

      // 普通 token 回跳应用：例如证书管理系统 /api/auth/sso/callback
      // 这类应用不接收 SAMLResponse，而是接收 ?token=... 后再调用 /auth/profile 获取用户资料。
      if (String(app.acs_url || '').includes('/api/auth/sso/callback')) {
        const callbackUrl = new URL(app.acs_url)
        callbackUrl.searchParams.set('token', token)
        callbackUrl.searchParams.set('provider', 'simple')
        window.open(callbackUrl.toString(), '_blank')
        return
      }

      const res = await axios.post('/saml/assertion', {
        token,
        spEntityId: app.entity_id,
        relayState: ''
      })
      const newTab = window.open('', '_blank')
      if (!newTab) {
        alert('浏览器阻止了弹窗，请允许弹窗后重试。')
        return
      }
      const html = `
        <html><body>
        <form id="f" method="POST" action="${res.data.acsUrl}">
          <input type="hidden" name="SAMLResponse" value="${res.data.samlResponse}"/>
        </form>
        <script>document.getElementById('f').submit();</script>
        </body></html>
      `
      newTab.document.write(html)
      newTab.document.close()
    } catch (err) {
      alert('SSO 跳转失败：' + (err.response?.data?.error || err.message))
    }
  }

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)', display: 'flex', flexDirection: 'column' }}>
      {/* 顶栏 */}
      <header style={{
        background: 'var(--surface)', borderBottom: '1px solid var(--border)',
        padding: '0 24px', height: 56,
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        position: 'sticky', top: 0, zIndex: 100
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <BrandLogo size={24} compact />
          <span style={{ fontWeight: 600, fontSize: 15 }}>SSO 统一登录中心</span>
          <span style={{
            fontSize: 11, padding: '2px 8px', borderRadius: 4,
            background: 'var(--primary-light)', color: 'var(--primary)', fontWeight: 600, marginLeft: 4
          }}>用户控制台</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Hi, {user?.displayName}</span>
          {user?.role === 'admin' && (
            <Link to="/admin" className="btn btn-secondary btn-sm">
              <Settings size={14} />管理后台
            </Link>
          )}
          <button className="btn btn-secondary btn-sm" onClick={handleLogout}>
            <LogOut size={14} />退出
          </button>
        </div>
      </header>

      <div style={{ display: 'flex', flex: 1 }}>
        {/* 侧边栏 */}
        <aside style={{
          width: 200, borderRight: '1px solid var(--border)',
          background: 'var(--surface)', padding: '16px 0',
          position: 'sticky', top: 56, height: 'calc(100vh - 56px)', overflowY: 'auto'
        }}>
          {tabs.map(t => {
            const Icon = t.icon
            return (
              <button key={t.key} onClick={() => setActiveTab(t.key)} style={{
                display: 'flex', alignItems: 'center', gap: 10,
                width: '100%', padding: '10px 20px', background: 'none', border: 'none',
                cursor: 'pointer', fontSize: 14, fontWeight: activeTab === t.key ? 600 : 400,
                color: activeTab === t.key ? 'var(--primary)' : 'var(--text)',
                backgroundColor: activeTab === t.key ? 'var(--primary-light)' : 'transparent',
                borderRight: activeTab === t.key ? '3px solid var(--primary)' : '3px solid transparent',
                textAlign: 'left', transition: 'all 0.15s'
              }}>
                <Icon size={16} />
                {t.label}
              </button>
            )
          })}
        </aside>

        {/* 主内容 */}
        <main style={{ flex: 1, padding: '24px 28px', overflowY: 'auto' }}>

          {/* ══════ 概览 ══════ */}
          {activeTab === 'overview' && (
            <div>
              <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 20 }}>欢迎回来，{user?.displayName || user?.username}</h2>

              {/* 用户信息卡片 */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 24 }}>
                <div className="card" style={{ padding: '20px 24px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16 }}>
                    <div style={{
                      width: 48, height: 48, borderRadius: 12,
                      background: 'var(--primary-light)', display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: 20, fontWeight: 700, color: 'var(--primary)'
                    }}>
                      {(user?.displayName || user?.username || 'U')[0].toUpperCase()}
                    </div>
                    <div>
                      <div style={{ fontSize: 16, fontWeight: 600 }}>{user?.displayName || user?.username}</div>
                      <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{user?.email || '-'}</div>
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <div style={{ padding: '8px 10px', borderRadius: 6, background: 'var(--bg)' }}>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>角色</div>
                      <div style={{ fontSize: 13, fontWeight: 500 }}>{roleLabels[user?.role] || user?.role}</div>
                    </div>
                    <div style={{ padding: '8px 10px', borderRadius: 6, background: 'var(--bg)' }}>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>来源</div>
                      <div style={{ fontSize: 13, fontWeight: 500 }}>{sourceLabels[user?.source] || user?.source || '-'}</div>
                    </div>
                  </div>
                </div>

                <div className="card" style={{ padding: '20px 24px' }}>
                  <h4 style={{ fontSize: 14, fontWeight: 600, marginBottom: 14 }}>安全状态</h4>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                        <Mail size={15} color="var(--primary)" />
                        <span>邮箱</span>
                      </div>
                      {user?.email ? (
                        <span className="badge badge-success" style={{ fontSize: 11 }}>已设置</span>
                      ) : (
                        <span className="badge badge-warning" style={{ fontSize: 11 }}>未设置</span>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                        <Phone size={15} color="var(--primary)" />
                        <span>手机号</span>
                      </div>
                      {user?.phone ? (
                        <span className="badge badge-success" style={{ fontSize: 11 }}>已设置</span>
                      ) : (
                        <span className="badge badge-warning" style={{ fontSize: 11 }}>未设置</span>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                        <Lock size={15} color="var(--primary)" />
                        <span>MFA 双因素</span>
                      </div>
                      {user?.mfaEnabled ? (
                        <span className="badge badge-success" style={{ fontSize: 11 }}>已启用</span>
                      ) : (
                        <span className="badge badge-warning" style={{ fontSize: 11 }}>未启用</span>
                      )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                        <KeyRound size={15} color="var(--primary)" />
                        <span>密码</span>
                      </div>
                      {user?.passwordSet ? (
                        <span className="badge badge-success" style={{ fontSize: 11 }}>已设置</span>
                      ) : (
                        <Link to="/password/setup" style={{ fontSize: 12, color: 'var(--primary)', textDecoration: 'none' }}>去设置</Link>
                      )}
                    </div>
                  </div>
                  {user?.lastLogin && (
                    <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)', fontSize: 12, color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
                      <Clock size={13} />
                      上次登录：{new Date(user.lastLogin).toLocaleString('zh-CN')}
                    </div>
                  )}
                </div>
              </div>

              {/* 管理员统计 */}
              {stats && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 14, marginBottom: 24 }}>
                  {[
                    { label: '总用户数', value: stats.totalUsers, sub: `活跃 ${stats.activeUsers}`, color: '#4F46E5', icon: Users },
                    { label: '今日成功登录', value: stats.todayLogins, sub: `失败 ${stats.failedLogins} 次`, color: '#10B981', icon: Activity },
                    { label: 'MFA 保护用户', value: stats.mfaUsers, sub: `占比 ${stats.totalUsers ? Math.round(stats.mfaUsers / stats.totalUsers * 100) : 0}%`, color: '#F59E0B', icon: Lock },
                    { label: '接入应用数', value: stats.totalApps, sub: '已配置 SSO', color: '#8B5CF6', icon: Globe }
                  ].map(item => {
                    const Icon = item.icon
                    return (
                      <div key={item.label} className="card" style={{ padding: '18px 20px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                          <div>
                            <p style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 6 }}>{item.label}</p>
                            <p style={{ fontSize: 28, fontWeight: 700, color: item.color, lineHeight: 1 }}>{item.value}</p>
                            <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>{item.sub}</p>
                          </div>
                          <div style={{
                            width: 36, height: 36, borderRadius: 10,
                            background: item.color + '18',
                            display: 'flex', alignItems: 'center', justifyContent: 'center'
                          }}>
                            <Icon size={18} color={item.color} />
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}

              {/* 快速入口 */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14 }}>
                <div className="card" style={{ padding: '18px 20px', cursor: 'pointer' }} onClick={() => setActiveTab('profile')}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <div style={{ width: 40, height: 40, borderRadius: 10, background: '#4F46E518', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <User size={20} color="#4F46E5" />
                    </div>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 600 }}>个人资料</div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>编辑邮箱、手机号</div>
                    </div>
                    <ChevronRight size={16} style={{ marginLeft: 'auto', color: 'var(--text-muted)' }} />
                  </div>
                </div>
                <div className="card" style={{ padding: '18px 20px', cursor: 'pointer' }} onClick={() => setActiveTab('apps')}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <div style={{ width: 40, height: 40, borderRadius: 10, background: '#10B98118', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <Grid size={20} color="#10B981" />
                    </div>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 600 }}>SSO 应用</div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{apps.length} 个可用应用</div>
                    </div>
                    <ChevronRight size={16} style={{ marginLeft: 'auto', color: 'var(--text-muted)' }} />
                  </div>
                </div>
                <div className="card" style={{ padding: '18px 20px', cursor: 'pointer' }} onClick={() => setActiveTab('security')}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                    <div style={{ width: 40, height: 40, borderRadius: 10, background: '#F59E0B18', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <ShieldCheck size={20} color="#F59E0B" />
                    </div>
                    <div>
                      <div style={{ fontSize: 14, fontWeight: 600 }}>安全设置</div>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>密码、MFA 管理</div>
                    </div>
                    <ChevronRight size={16} style={{ marginLeft: 'auto', color: 'var(--text-muted)' }} />
                  </div>
                </div>
              </div>

              {/* MFA 提示 */}
              {!user?.mfaEnabled && (
                <div className="alert alert-info" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 20 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Lock size={16} />
                    <span>建议开启双因素认证（MFA）以保护账号安全</span>
                  </div>
                  <Link to="/mfa/setup" style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, fontWeight: 500 }}>
                    立即开启 <ChevronRight size={14} />
                  </Link>
                </div>
              )}
            </div>
          )}

          {/* ══════ 个人资料 ══════ */}
          {activeTab === 'profile' && (
            <div>
              <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 20 }}>个人资料</h2>

              {/* 可编辑字段 */}
              <div className="card" style={{ padding: '22px 24px', marginBottom: 20 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 18 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <Mail size={18} color="var(--primary)" />
                    <div>
                      <h3 style={{ fontSize: 15, fontWeight: 600 }}>联系方式</h3>
                      <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                        企业微信邮箱或手机号不准确时，可手动设置；手动设置的信息不会被同步覆盖。
                      </p>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    {user?.emailManual && <span className="badge badge-success">手动邮箱</span>}
                    {user?.phoneManual && <span className="badge badge-success">手动手机号</span>}
                  </div>
                </div>

                {(user?.emailEditDisabled || user?.phoneEditDisabled) && (
                  <div className="alert alert-warning" style={{ marginBottom: 16, fontSize: 13 }}>
                    当前账号由第三方同步管理，邮箱和手机号不允许在此修改。
                  </div>
                )}
                <form onSubmit={handleProfileSubmit}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 16 }}>
                    <div className="form-group" style={{ margin: 0 }}>
                      <label className="form-label"><Mail size={12} style={{ marginRight: 4 }} />邮箱</label>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <input
                          className="form-input"
                          type="email"
                          value={profileForm.email}
                          onChange={e => setProfileForm(prev => ({ ...prev, email: e.target.value, emailCode: '' }))}
                          placeholder="请输入常用邮箱"
                          disabled={!!user?.emailEditDisabled}
                          required
                        />
                        <button className="btn btn-secondary" type="button" onClick={handleSendEmailCode} disabled={codeSending || emailCodeCooldown > 0 || !profileForm.email || !!user?.emailEditDisabled} style={{ whiteSpace: 'nowrap' }}>
                          {codeSending ? '发送中' : emailCodeCooldown > 0 ? `${emailCodeCooldown}s` : '验证码'}
                        </button>
                      </div>
                    </div>
                    <div className="form-group" style={{ margin: 0 }}>
                      <label className="form-label"><Hash size={12} style={{ marginRight: 4 }} />邮箱验证码</label>
                      <input
                        className="form-input"
                        value={profileForm.emailCode}
                        onChange={e => setProfileForm(prev => ({ ...prev, emailCode: e.target.value.replace(/\D/g, '').slice(0, 6) }))}
                        placeholder="6位验证码"
                        inputMode="numeric"
                        maxLength={6}
                        disabled={!!user?.emailEditDisabled}
                        required={!!user?.emailEditDisabled ? undefined : true}
                      />
                    </div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 20 }}>
                    <div className="form-group" style={{ margin: 0 }}>
                      <label className="form-label"><Phone size={12} style={{ marginRight: 4 }} />手机号</label>
                      <input
                        className="form-input"
                        type="tel"
                        value={profileForm.phone}
                        onChange={e => setProfileForm(prev => ({ ...prev, phone: e.target.value.replace(/\D/g, '').slice(0, 11) }))}
                        placeholder="11位手机号"
                        inputMode="numeric"
                        maxLength={11}
                        pattern="1[3-9][0-9]{9}"
                        disabled={!!user?.phoneEditDisabled}
                      />
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 10 }}>
                    <button className="btn btn-primary" type="submit" disabled={profileSaving || (!!user?.emailEditDisabled && !!user?.phoneEditDisabled)}>
                      {profileSaving ? '保存中...' : '保存修改'}
                    </button>
                  </div>
                </form>

                {profileMessage && <div className="alert alert-success" style={{ marginTop: 14 }}>{profileMessage}</div>}
                {profileError && <div className="alert alert-error" style={{ marginTop: 14 }}>{profileError}</div>}
              </div>

              {/* 只读字段 */}
              <div className="card" style={{ padding: '22px 24px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 18 }}>
                  <User size={18} color="var(--primary)" />
                  <div>
                    <h3 style={{ fontSize: 15, fontWeight: 600 }}>账号信息</h3>
                    <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                      以下信息由管理员或第三方平台同步维护，仅可查看。
                    </p>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14 }}>
                  {[
                    { icon: User, label: '姓名', value: user?.displayName },
                    { icon: Hash, label: '用户名', value: user?.username },
                    { icon: ShieldCheck, label: '角色', value: roleLabels[user?.role] || user?.role },
                    { icon: Building2, label: '部门', value: user?.department },
                    { icon: Briefcase, label: '职位', value: user?.jobTitle },
                    { icon: Hash, label: '工号/学号', value: user?.employeeId },
                    { icon: Globe, label: '企业微信 UserId', value: user?.wechatUserid },
                    { icon: Globe, label: '钉钉 UserId', value: user?.dingtalkUserid },
                    { icon: Globe, label: '账号来源', value: sourceLabels[user?.source] || user?.source }
                  ].map(item => {
                    const Icon = item.icon
                    return (
                      <div key={item.label} style={{ padding: '12px 14px', borderRadius: 8, background: 'var(--bg)', border: '1px solid var(--border)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-muted)', marginBottom: 6 }}>
                          <Icon size={12} />
                          {item.label}
                        </div>
                        <div style={{ fontSize: 13, color: 'var(--text)', fontWeight: 500, wordBreak: 'break-all' }}>{formatReadonly(item.value)}</div>
                      </div>
                    )
                  })}
                </div>

                <div style={{ marginTop: 14, padding: '14px 16px', borderRadius: 8, background: 'var(--bg)', border: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-muted)', marginBottom: 10 }}>
                    <Globe size={14} />
                    第三方登录信息
                  </div>
                  {Array.isArray(user?.thirdPartyAccounts) && user.thirdPartyAccounts.length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {user.thirdPartyAccounts.map(account => (
                        <div key={`${account.provider}:${account.providerId}`} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '10px 12px', borderRadius: 8, background: 'var(--card)', border: '1px solid var(--border)' }}>
                          <div>
                            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>{thirdPartyProviderLabels[account.provider] || account.provider}</div>
                            <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2, wordBreak: 'break-all' }}>{account.providerId || '-'}</div>
                          </div>
                          <span className="badge badge-info">已绑定</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>未检测到已绑定的第三方登录信息</div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ══════ SSO 应用 ══════ */}
          {activeTab === 'apps' && (
            <div>
              <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 20 }}>SSO 应用</h2>

              {loading ? (
                <div style={{ textAlign: 'center', padding: 60, color: 'var(--text-muted)' }}>
                  <div className="spinner spinner-dark" style={{ margin: '0 auto 12px' }}></div>
                  <p>加载中...</p>
                </div>
              ) : apps.length === 0 ? (
                <div className="card" style={{ textAlign: 'center', padding: 60, color: 'var(--text-muted)' }}>
                  <Grid size={40} style={{ marginBottom: 12, opacity: 0.3 }} />
                  <p>暂无接入的应用</p>
                </div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 16 }}>
                  {apps.map(app => (
                    <div key={app.id} className="card" style={{ padding: '20px', transition: 'all 0.2s' }}
                      onMouseEnter={e => e.currentTarget.style.boxShadow = 'var(--shadow-lg)'}
                      onMouseLeave={e => e.currentTarget.style.boxShadow = 'var(--shadow)'}
                    >
                      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: 14 }}>
                        <div style={{
                          width: 48, height: 48, borderRadius: 12,
                          background: 'var(--primary-light)', display: 'flex', alignItems: 'center',
                          justifyContent: 'center', fontSize: 18, fontWeight: 700, color: 'var(--primary)'
                        }}>
                          {app.logo || app.name[0]}
                        </div>
                        <span className="badge badge-success" style={{ fontSize: 11 }}>已接入</span>
                      </div>
                      <h4 style={{ fontSize: 15, fontWeight: 600, marginBottom: 6 }}>{app.name}</h4>
                      <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 18, lineHeight: 1.5 }}>
                        {app.description || 'SSO 单点登录应用'}
                      </p>
                      <button
                        className="btn btn-primary btn-sm"
                        style={{ width: '100%', justifyContent: 'center' }}
                        onClick={() => handleSsoLogin(app)}
                      >
                        <ExternalLink size={13} />
                        SSO 登录
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ══════ 安全设置 ══════ */}
          {activeTab === 'security' && (
            <div>
              <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 20 }}>安全设置</h2>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                {/* 密码管理 */}
                <div className="card" style={{ padding: '22px 24px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
                    <div style={{ width: 40, height: 40, borderRadius: 10, background: '#4F46E518', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <KeyRound size={20} color="#4F46E5" />
                    </div>
                    <div>
                      <h3 style={{ fontSize: 15, fontWeight: 600 }}>密码管理</h3>
                      <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>设置或修改登录密码</p>
                    </div>
                  </div>
                  <div style={{ padding: '12px 14px', borderRadius: 8, background: 'var(--bg)', marginBottom: 16 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ fontSize: 13 }}>密码状态</span>
                      {user?.passwordSet ? (
                        <span className="badge badge-success" style={{ fontSize: 11 }}>已设置</span>
                      ) : (
                        <span className="badge badge-warning" style={{ fontSize: 11 }}>未设置</span>
                      )}
                    </div>
                  </div>
                  <Link to="/password/setup" className="btn btn-primary btn-sm" style={{ width: '100%', justifyContent: 'center' }}>
                    <KeyRound size={13} />
                    {user?.passwordSet ? '修改密码' : '设置密码'}
                  </Link>
                </div>

                {/* MFA 管理 */}
                <div className="card" style={{ padding: '22px 24px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
                    <div style={{ width: 40, height: 40, borderRadius: 10, background: '#F59E0B18', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      <Lock size={20} color="#F59E0B" />
                    </div>
                    <div>
                      <h3 style={{ fontSize: 15, fontWeight: 600 }}>双因素认证</h3>
                      <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>增强账号安全性</p>
                    </div>
                  </div>
                  <div style={{ padding: '12px 14px', borderRadius: 8, background: 'var(--bg)', marginBottom: 16 }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ fontSize: 13 }}>MFA 状态</span>
                      {user?.mfaEnabled ? (
                        <span className="badge badge-success" style={{ fontSize: 11 }}>已启用</span>
                      ) : (
                        <span className="badge badge-warning" style={{ fontSize: 11 }}>未启用</span>
                      )}
                    </div>
                  </div>
                  <Link to="/mfa/setup" className="btn btn-primary btn-sm" style={{ width: '100%', justifyContent: 'center' }}>
                    <Lock size={13} />
                    {user?.mfaEnabled ? '管理 MFA' : '开启 MFA'}
                  </Link>
                </div>
              </div>

              {/* 安全提示 */}
              <div className="alert alert-info" style={{ marginTop: 20 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <ShieldCheck size={16} />
                  <span>为了账号安全，建议设置强密码并开启双因素认证（MFA）。</span>
                </div>
              </div>
            </div>
          )}

        </main>
      </div>
    </div>
  )
}
