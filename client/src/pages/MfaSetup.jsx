import React, { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import axios from 'axios'
import { useAuth } from '../hooks/useAuth'
import { Shield, ArrowLeft, Smartphone, CheckCircle, AlertCircle } from 'lucide-react'

export default function MfaSetup() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const [step, setStep] = useState('status')
  const [qrCode, setQrCode] = useState('')
  const [secret, setSecret] = useState('')
  const [token, setToken] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [loading, setLoading] = useState(false)
  const [mfaStatus, setMfaStatus] = useState(null)

  useEffect(() => {
    if (!user) return

    let cancelled = false
    axios.get('/api/mfa/status').then(r => {
      if (cancelled) return
      setMfaStatus(r.data)
      setStep(r.data.mfaEnabled ? 'enabled' : 'setup')
    }).catch(err => {
      if (cancelled) return
      setError(err.response?.data?.error || '获取 MFA 状态失败')
    })

    return () => {
      cancelled = true
    }
  }, [user?.id])

  const handleSetup = async () => {
    setLoading(true)
    setError('')
    try {
      const res = await axios.post('/api/mfa/setup')
      setQrCode(res.data.qrCode)
      setSecret(res.data.secret)
      setStep('scan')
    } catch (err) {
      setError(err.response?.data?.error || '设置失败')
    }
    setLoading(false)
  }

  const handleEnable = async () => {
    if (!token || token.length !== 6) {
      setError('请输入 6 位验证码')
      return
    }
    setLoading(true)
    setError('')
    try {
      await axios.post('/api/mfa/enable', { token })
      setSuccess('MFA 已成功启用！你的账号现在受到双重保护。')
      setStep('done')
    } catch (err) {
      setError(err.response?.data?.error || '验证失败，请重新输入')
    }
    setLoading(false)
  }

  const handleDisable = async () => {
    if (!window.confirm('确认要关闭 MFA 双因素认证吗？这会降低账号安全性。')) return
    setLoading(true)
    try {
      await axios.post('/api/mfa/disable', { token })
      setSuccess('MFA 已禁用')
      setMfaStatus({ mfaEnabled: false })
      setStep('setup')
    } catch (err) {
      setError(err.response?.data?.error || '操作失败')
    }
    setLoading(false)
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
          <div style={{ textAlign: 'center', marginBottom: 28 }}>
            <div style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              width: 56, height: 56, borderRadius: 14,
              background: step === 'done' || step === 'enabled' ? '#D1FAE5' : 'var(--primary-light)',
              marginBottom: 12
            }}>
              {step === 'done' || step === 'enabled'
                ? <CheckCircle size={26} color="var(--success)" />
                : <Smartphone size={26} color="var(--primary)" />
              }
            </div>
            <h2 style={{ fontSize: 19, fontWeight: 600 }}>
              {step === 'done' ? 'MFA 启用成功' : step === 'enabled' ? 'MFA 已启用' : '设置双因素认证 (MFA)'}
            </h2>
            <p style={{ color: 'var(--text-secondary)', fontSize: 13, marginTop: 6 }}>
              {step === 'enabled' ? '你的账号已开启双重保护' : '使用 Authenticator 应用增强账号安全'}
            </p>
          </div>

          {error && <div className="alert alert-error">{error}</div>}
          {success && <div className="alert alert-success">{success}</div>}

          {/* 初始设置引导 */}
          {step === 'setup' && (
            <div>
              <div style={{ background: 'var(--bg)', borderRadius: 10, padding: 16, marginBottom: 20 }}>
                <h4 style={{ fontSize: 13, fontWeight: 600, marginBottom: 10 }}>开始前，请先安装验证器应用：</h4>
                {[
                  { name: 'Google Authenticator', desc: '适用于 Android / iOS' },
                  { name: 'Microsoft Authenticator', desc: '适用于 Android / iOS' },
                  { name: 'Authy', desc: '支持多设备同步' }
                ].map(app => (
                  <div key={app.name} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
                    <Smartphone size={14} color="var(--primary)" />
                    <div>
                      <span style={{ fontSize: 13, fontWeight: 500 }}>{app.name}</span>
                      <span style={{ fontSize: 11, color: 'var(--text-muted)', marginLeft: 6 }}>{app.desc}</span>
                    </div>
                  </div>
                ))}
              </div>
              <button className="btn btn-primary btn-lg" onClick={handleSetup} disabled={loading}>
                {loading ? <span className="spinner"></span> : '开始设置'}
              </button>
            </div>
          )}

          {/* 二维码扫描 */}
          {step === 'scan' && (
            <div>
              <p style={{ fontSize: 13, color: 'var(--text-secondary)', textAlign: 'center', marginBottom: 16 }}>
                用验证器 App 扫描下方二维码：
              </p>
              {qrCode && (
                <div style={{ textAlign: 'center', marginBottom: 16 }}>
                  <img src={qrCode} alt="MFA QR Code" style={{ width: 200, height: 200, border: '1px solid var(--border)', borderRadius: 10 }} />
                </div>
              )}
              {secret && (
                <div style={{ background: 'var(--bg)', borderRadius: 8, padding: 12, marginBottom: 20, textAlign: 'center' }}>
                  <p style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 4 }}>手动输入密钥：</p>
                  <code style={{ fontSize: 14, fontWeight: 600, letterSpacing: 2, color: 'var(--primary)' }}>{secret}</code>
                </div>
              )}
              <div className="form-group">
                <label className="form-label">输入验证码确认绑定</label>
                <input
                  className="form-input"
                  placeholder="输入 6 位验证码"
                  value={token}
                  onChange={e => { setToken(e.target.value); setError('') }}
                  maxLength={6}
                  style={{ textAlign: 'center', letterSpacing: 6, fontSize: 20 }}
                  autoFocus
                />
              </div>
              <button className="btn btn-primary btn-lg" onClick={handleEnable} disabled={loading}>
                {loading ? <span className="spinner"></span> : '确认启用 MFA'}
              </button>
            </div>
          )}

          {/* 已启用状态 */}
          {step === 'enabled' && (
            <div>
              <div style={{
                display: 'flex', alignItems: 'center', gap: 10,
                background: '#F0FDF4', border: '1px solid #BBF7D0',
                borderRadius: 10, padding: '14px 16px', marginBottom: 20
              }}>
                <CheckCircle size={18} color="var(--success)" />
                <div>
                  <p style={{ fontSize: 14, fontWeight: 500, color: '#065F46' }}>双因素认证已开启</p>
                  <p style={{ fontSize: 12, color: '#047857' }}>每次登录时需要输入 Authenticator 中的动态验证码</p>
                </div>
              </div>
              <div className="form-group">
                <label className="form-label">输入当前验证码以禁用 MFA</label>
                <input
                  className="form-input"
                  placeholder="6 位验证码"
                  value={token}
                  onChange={e => { setToken(e.target.value); setError('') }}
                  maxLength={6}
                  style={{ textAlign: 'center', letterSpacing: 6, fontSize: 20 }}
                />
              </div>
              <button className="btn btn-danger btn-lg" onClick={handleDisable} disabled={loading}>
                {loading ? <span className="spinner"></span> : '禁用 MFA'}
              </button>
            </div>
          )}

          {/* 完成 */}
          {step === 'done' && (
            <div style={{ textAlign: 'center' }}>
              <button className="btn btn-primary" onClick={() => navigate('/dashboard')} style={{ marginTop: 8 }}>
                返回控制台
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
