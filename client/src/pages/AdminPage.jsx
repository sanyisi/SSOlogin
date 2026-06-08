import React, { useState, useEffect, useRef, useCallback } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import axios from 'axios'
import { useAuth } from '../hooks/useAuth'
import {
  Users, Grid, BarChart2, LogOut, Clock,
  CheckCircle, XCircle, Plus, Trash2, Edit2,
  ChevronLeft, ChevronRight, RefreshCw, Download,
  Search, Filter,   Settings, Save, Eye, EyeOff, Mail,
  UserX, UserCheck, Key, AlertTriangle, TrendingUp,
  Activity, Globe, Lock, Upload, Phone, Briefcase, Hash, Building2, Palette, Image, Trash, FileText, ClipboardList, Eraser,
  FolderTree, UserPlus, ChevronDown, ChevronRight as ChevronRightIcon, Link2
} from 'lucide-react'
import BrandLogo from '../components/BrandLogo'

/* ─────────── 迷你折线图组件 ─────────── */
function SparkLine({ data = [], width = 200, height = 50, color = '#4F46E5', label = 'success' }) {
  if (!data.length) return <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>暂无数据</span>
  const vals = data.map(d => d[label] || 0)
  const max = Math.max(...vals, 1)
  const pts = vals.map((v, i) => {
    const x = (i / Math.max(vals.length - 1, 1)) * (width - 8) + 4
    const y = height - 4 - (v / max) * (height - 12)
    return `${x},${y}`
  }).join(' ')
  return (
    <svg width={width} height={height} style={{ overflow: 'visible' }}>
      <polyline fill="none" stroke={color} strokeWidth="2" points={pts} />
      {vals.map((v, i) => {
        const x = (i / Math.max(vals.length - 1, 1)) * (width - 8) + 4
        const y = height - 4 - (v / max) * (height - 12)
        return <circle key={i} cx={x} cy={y} r={3} fill={color} />
      })}
    </svg>
  )
}

/* ─────────── 登录类型饼图 ─────────── */
function PieChart({ data = [] }) {
  if (!data.length) return <span style={{ color: 'var(--text-muted)', fontSize: 12 }}>暂无数据</span>
  const colors = ['#4F46E5', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6']
  const total = data.reduce((s, d) => s + d.count, 0)
  let angle = 0
  const slices = data.map((d, i) => {
    const pct = d.count / total
    const a = pct * 2 * Math.PI
    const x1 = 60 + 50 * Math.sin(angle)
    const y1 = 60 - 50 * Math.cos(angle)
    angle += a
    const x2 = 60 + 50 * Math.sin(angle)
    const y2 = 60 - 50 * Math.cos(angle)
    const large = a > Math.PI ? 1 : 0
    return { d: `M60,60 L${x1},${y1} A50,50 0 ${large},1 ${x2},${y2} Z`, color: colors[i % colors.length], label: d.login_type, count: d.count }
  })
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
      <svg width={120} height={120}>
        {slices.map((s, i) => <path key={i} d={s.d} fill={s.color} />)}
      </svg>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {slices.map((s, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ width: 10, height: 10, borderRadius: 2, background: s.color, display: 'inline-block' }} />
            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{s.label}</span>
            <span style={{ fontSize: 12, fontWeight: 600 }}>{s.count}</span>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>({Math.round(s.count / total * 100)}%)</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function formatLoginDisplayName(log) {
  const displayName = String(log?.display_name || '').trim()
  const inputName = String(log?.username || '').trim()
  if (log?.status === 'failed' && log?.login_type === 'oauth_wechat') return '企业微信登录失败'
  if (log?.status === 'failed') return inputName || displayName || '-'
  return displayName || inputName || '-'
}

function formatLoginTypeLabel(type) {
  const labels = {
    password: '密码登录',
    saml: 'SAML SSO',
    feishu: '飞书',
    wechat: '企业微信',
    dingtalk: '钉钉',
    oauth_feishu: '飞书登录',
    oauth_wechat: '企业微信登录',
    oauth_dingtalk: '钉钉登录'
  }
  const key = String(type || '').trim()
  return labels[key] || key || '-'
}

function formatUserDisplayName(log) {
  return String(log?.display_name || '').trim()
}

function formatAdminDateTime(value) {
  try {
    if (!value) return '-'
    const raw = String(value).trim()
    if (!raw) return '-'

    let date
    if (/[zZ]$/.test(raw) || /[+-]\d{2}:?\d{2}$/.test(raw)) {
      date = new Date(raw)
    } else if (/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?)?$/.test(raw)) {
      const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T')
      date = new Date(normalized.length === 10 ? `${normalized}T00:00:00Z` : `${normalized}Z`)
    } else {
      date = new Date(raw)
    }

    if (Number.isNaN(date.getTime())) return raw
    const parts = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(date).reduce((acc, part) => {
      acc[part.type] = part.value
      return acc
    }, {})

    if (!parts.year || !parts.month || !parts.day || !parts.hour || !parts.minute) {
      return raw
    }
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
  } catch (e) {
    return value ? String(value) : '-'
  }
}

function formatSyncHistoryLabel(type) {
  const labels = {
    sync_wechat: '企微→本地',
    sync_to_wechat: '本地→企微',
    sync_dingtalk: '钉钉→本地',
    sync_to_dingtalk: '本地→钉钉',
    sync_feishu: '飞书→本地',
    sync_to_feishu: '本地→飞书',
    sync_departments_wechat: '企微部门同步',
    sync_departments_dingtalk: '钉钉部门同步',
    sync_departments_feishu: '飞书部门同步'
  }
  const key = String(type || '').trim()
  return labels[key] || key || '-'
}

function formatCompactLogDetails(value) {
  if (!value) return '-'

  let data = value
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data)
    } catch (e) {
      return data
    }
  }

  if (!data || typeof data !== 'object') return String(data)

  const source = data.message && typeof data.message === 'object' ? data.message : data
  const labels = [
    ['scheduled', '定时'],
    ['total', '总计'],
    ['created', '新增'],
    ['updated', '更新'],
    ['skipped', '跳过'],
    ['departments', '部门'],
    ['deptLinked', '部门关联'],
    ['managerLinked', '经理关联'],
    ['pushed', '推送'],
    ['failed', '失败']
  ]

  const parts = []
  for (const [key, label] of labels) {
    const raw = source[key]
    if (raw === undefined || raw === null || raw === '' || raw === false) continue
    parts.push(typeof raw === 'boolean' ? label : `${label}${raw}`)
  }

  if (parts.length > 0) return parts.join('｜')

  if (data.message && typeof data.message === 'string') return data.message

  const fallback = Object.entries(source)
    .filter(([, v]) => v !== undefined && v !== null && v !== '' && typeof v !== 'object' && typeof v !== 'boolean')
    .slice(0, 4)
    .map(([k, v]) => `${k}:${v}`)

  return fallback.length ? fallback.join('，') : String(data)
}

function AddUserModal({ onClose, onSuccess }) {
  const [form, setForm] = useState({
    username: '', email: '', display_name: '', password: '',
    role: 'user', department: '', job_title: '', phone: '', employee_id: ''
  })
  const [showPwd, setShowPwd] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  const submit = async () => {
    if (!form.username || !form.email || !form.password) { setError('用户名、邮箱、密码必填'); return }
    if (form.username.length < 3) { setError('用户名至少 3 位'); return }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) { setError('邮箱格式不正确'); return }
    if (form.password.length < 8) { setError('密码至少 8 位'); return }
    if (form.phone && !/^[\d\-\+\s]+$/.test(form.phone)) { setError('手机号格式不正确'); return }
    setLoading(true); setError('')
    try {
      await axios.post('/api/users', form)
      onSuccess()
      onClose()
    } catch (e) {
      setError(e.response?.data?.error || '创建失败')
    } finally { setLoading(false) }
  }

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
      <div className="card" style={{ width: 520, padding: 24, maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 20 }}>
          <h3 style={{ fontWeight: 600, fontSize: 16 }}>添加新用户</h3>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18 }}>✕</button>
        </div>
        {error && <div className="alert alert-error" style={{ marginBottom: 12 }}>{error}</div>}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div className="form-group">
            <label className="form-label">用户名 <span style={{ color: 'var(--danger)' }}>*</span></label>
            <input className="form-input" placeholder="唯一标识" value={form.username} onChange={e => set('username', e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label">显示名称</label>
            <input className="form-input" placeholder="可与用户名相同" value={form.display_name} onChange={e => set('display_name', e.target.value)} />
          </div>
          <div className="form-group" style={{ gridColumn: '1 / -1' }}>
            <label className="form-label">邮箱 <span style={{ color: 'var(--danger)' }}>*</span></label>
            <input className="form-input" type="email" placeholder="user@company.com" value={form.email} onChange={e => set('email', e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label"><Hash size={12} style={{ marginRight: 4 }} />工号</label>
            <input className="form-input" placeholder="如: EMP001" value={form.employee_id} onChange={e => set('employee_id', e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label"><Phone size={12} style={{ marginRight: 4 }} />手机号</label>
            <input className="form-input" placeholder="13800138000" value={form.phone} onChange={e => set('phone', e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label"><Building2 size={12} style={{ marginRight: 4 }} />部门</label>
            <input className="form-input" placeholder="如: 研发部" value={form.department} onChange={e => set('department', e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label"><Briefcase size={12} style={{ marginRight: 4 }} />职位</label>
            <input className="form-input" placeholder="如: 高级工程师" value={form.job_title} onChange={e => set('job_title', e.target.value)} />
          </div>
          <div className="form-group" style={{ gridColumn: '1 / -1' }}>
            <label className="form-label">初始密码 <span style={{ color: 'var(--danger)' }}>*</span>（至少 8 位）</label>
            <div style={{ position: 'relative' }}>
              <input
                className="form-input" type={showPwd ? 'text' : 'password'}
                placeholder="设置用户初始密码"
                value={form.password} onChange={e => set('password', e.target.value)}
                style={{ paddingRight: 40 }}
              />
              <button onClick={() => setShowPwd(!showPwd)} style={{
                position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)',
                background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)'
              }}>
                {showPwd ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </div>
          <div className="form-group" style={{ gridColumn: '1 / -1' }}>
            <label className="form-label">用户角色</label>
            <select className="form-input" value={form.role} onChange={e => set('role', e.target.value)}>
              <option value="user">普通用户</option>
              <option value="admin">管理员</option>
            </select>
            <p style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>管理员拥有后台管理权限，请谨慎分配。</p>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
          <button className="btn btn-primary" onClick={submit} disabled={loading} style={{ flex: 1 }}>
            {loading ? '创建中...' : <><Plus size={14} style={{ marginRight: 4 }} />创建用户</>}
          </button>
          <button className="btn btn-secondary" onClick={onClose}>取消</button>
        </div>
      </div>
    </div>
  )
}

/* ─────────── 用户编辑模态框 ─────────── */
function EditUserModal({ user, onClose, onSave, allUsers, settings = {} }) {
  const hasThirdPartyBinding = !!Number(user.contact_managed || 0)
    || (!!user.source && user.source !== 'local')
    || !!user.wechat_userid
    || !!user.dingtalk_userid
    || (Array.isArray(user.thirdPartyAccounts) && user.thirdPartyAccounts.length > 0)
  const contactEditDisabled = hasThirdPartyBinding && String(settings.allow_profile_contact_edit ?? settings.allow_profile_email_edit ?? '1') === '0'
  const emailEditDisabled = contactEditDisabled
  const phoneEditDisabled = contactEditDisabled
  const [form, setForm] = useState({
    email: user.email || '',
    display_name: user.display_name || '',
    role: user.role || 'user',
    is_active: user.is_active ? true : false,
    department: user.department || '',
    job_title: user.job_title || '',
    phone: user.phone || '',
    employee_id: user.employee_id || '',
    manager_id: user.manager_id || '',
    reset_password: ''
  })
  const [showPwd, setShowPwd] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const thirdPartyAccounts = Array.isArray(user.thirdPartyAccounts) ? user.thirdPartyAccounts : []
  let wechatProfile = null
  try {
    wechatProfile = user.wechat_profile_data ? JSON.parse(user.wechat_profile_data) : null
  } catch (e) {
    wechatProfile = null
  }

  const submit = async () => {
    if (form.phone && !/^[\d\-\+\s]+$/.test(form.phone)) { setError('手机号格式不正确'); return }
    setLoading(true); setError('')
    try {
      const payload = { ...form }
      if (!payload.reset_password) delete payload.reset_password
      await axios.put(`/api/users/${user.id}/edit`, payload)
      onSave()
    } catch (e) {
      setError(e.response?.data?.error || '保存失败')
    } finally { setLoading(false) }
  }

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000
    }}>
      <div className="card" style={{ width: 460, padding: 24, maxHeight: '90vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 20 }}>
          <h3 style={{ fontWeight: 600, fontSize: 16 }}>编辑用户：{user.username}</h3>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18 }}>✕</button>
        </div>
        {error && <div className="alert alert-error" style={{ marginBottom: 12 }}>{error}</div>}
        {(emailEditDisabled || phoneEditDisabled) && (
          <div className="alert alert-warning" style={{ marginBottom: 12, fontSize: 13 }}>
            当前账号由第三方同步管理，{emailEditDisabled && phoneEditDisabled ? '邮箱和手机号' : emailEditDisabled ? '邮箱' : '手机号'}不允许在后台手动修改。
          </div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div className="form-group">
            <label className="form-label">显示名称</label>
            <input className="form-input" value={form.display_name} onChange={e => setForm({ ...form, display_name: e.target.value })} />
          </div>
          <div className="form-group">
            <label className="form-label">邮箱</label>
            <input
              className="form-input"
              type="email"
              value={form.email}
              onChange={e => setForm({ ...form, email: e.target.value })}
              disabled={emailEditDisabled}
              title={emailEditDisabled ? '当前账号由第三方同步管理，邮箱不允许手动修改' : undefined}
            />
          </div>
          <div className="form-group">
            <label className="form-label"><Hash size={12} style={{ marginRight: 4 }} />工号</label>
            <input className="form-input" placeholder="如: EMP001" value={form.employee_id} onChange={e => setForm({ ...form, employee_id: e.target.value })} />
          </div>
          <div className="form-group">
            <label className="form-label"><Phone size={12} style={{ marginRight: 4 }} />手机号</label>
            <input
              className="form-input"
              placeholder="13800138000"
              value={form.phone}
              onChange={e => setForm({ ...form, phone: e.target.value })}
              disabled={phoneEditDisabled}
              title={phoneEditDisabled ? '当前账号由第三方同步管理，手机号不允许手动修改' : undefined}
            />
          </div>
          <div className="form-group">
            <label className="form-label"><Building2 size={12} style={{ marginRight: 4 }} />部门</label>
            <input className="form-input" placeholder="如: 研发部" value={form.department} onChange={e => setForm({ ...form, department: e.target.value })} />
          </div>
          <div className="form-group">
            <label className="form-label"><Briefcase size={12} style={{ marginRight: 4 }} />职位</label>
            <input className="form-input" placeholder="如: 高级工程师" value={form.job_title} onChange={e => setForm({ ...form, job_title: e.target.value })} />
          </div>
          <div className="form-group">
            <label className="form-label">角色</label>
            <select className="form-input" value={form.role} onChange={e => setForm({ ...form, role: e.target.value })}>
              <option value="user">普通用户</option>
              <option value="admin">管理员</option>
            </select>
          </div>
          <div className="form-group">
            <label className="form-label">账号状态</label>
            <select className="form-input" value={form.is_active ? '1' : '0'} onChange={e => setForm({ ...form, is_active: e.target.value === '1' })}>
              <option value="1">正常</option>
              <option value="0">禁用</option>
            </select>
          </div>
          <div className="form-group" style={{ gridColumn: '1 / -1' }}>
            <label className="form-label"><Link2 size={12} style={{ marginRight: 4 }} />上级用户</label>
            <select className="form-input" value={form.manager_id} onChange={e => setForm({ ...form, manager_id: e.target.value })}>
              <option value="">无（无上级）</option>
              {(allUsers || []).filter(u => u.id !== user.id).map(u => (
                <option key={u.id} value={u.id}>{u.display_name || u.username}{u.department ? ` (${u.department})` : ''}</option>
              ))}
            </select>
          </div>
          <div className="form-group" style={{ gridColumn: '1 / -1' }}>
            <label className="form-label">重置密码（留空不改）</label>
            <div style={{ position: 'relative' }}>
              <input
                className="form-input" type={showPwd ? 'text' : 'password'}
                placeholder="输入新密码，至少 8 位"
                value={form.reset_password}
                onChange={e => setForm({ ...form, reset_password: e.target.value })}
                style={{ paddingRight: 40 }}
              />
              <button onClick={() => setShowPwd(!showPwd)} style={{
                position: 'absolute', right: 10, top: '50%', transform: 'translateY(-50%)',
                background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)'
              }}>
                {showPwd ? <EyeOff size={15} /> : <Eye size={15} />}
              </button>
            </div>
          </div>
          {/* 来源标识 */}
          {user.source && user.source !== 'local' && (
            <div className="form-group" style={{ gridColumn: '1 / -1' }}>
              <label className="form-label">账号来源</label>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {user.source === 'wechat' && <span className="badge badge-info">企业微信</span>}
                {user.source === 'dingtalk' && <span className="badge badge-purple">钉钉</span>}
                {user.source === 'feishu' && <span className="badge badge-info">飞书</span>}
                {user.source === 'local' && <span className="badge badge-default">本地创建</span>}
                {user.wechat_userid && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>企微ID: {user.wechat_userid}</span>}
                {user.dingtalk_userid && <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>钉钉ID: {user.dingtalk_userid}</span>}
              </div>
              {thirdPartyAccounts.length > 0 && (
                <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {thirdPartyAccounts.map(account => (
                    <div key={`${account.provider}:${account.providerId}`} style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      {(account.provider === 'wechat' && '企业微信') || (account.provider === 'dingtalk' && '钉钉') || (account.provider === 'feishu' && '飞书') || account.provider}：{account.providerId}
                    </div>
                  ))}
                </div>
              )}
              {wechatProfile && (
                <details style={{ marginTop: 8 }}>
                  <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--primary)' }}>查看企业微信原始字段</summary>
                  <pre style={{ marginTop: 8, maxHeight: 180, overflow: 'auto', padding: 10, borderRadius: 6, background: '#f8fafc', color: '#334155', fontSize: 11, whiteSpace: 'pre-wrap' }}>{JSON.stringify(wechatProfile, null, 2)}</pre>
                </details>
              )}
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
          <button className="btn btn-primary" onClick={submit} disabled={loading} style={{ flex: 1 }}>
            {loading ? '保存中...' : <><Save size={14} style={{ marginRight: 4 }} />保存</>}
          </button>
          <button className="btn btn-secondary" onClick={onClose}>取消</button>
        </div>
      </div>
    </div>
  )
}

/* ─────────── 应用编辑模态框 ─────────── */
function EditAppModal({ app, onClose, onSave }) {
  const [form, setForm] = useState({
    name: app.name || '',
    acsUrl: app.acs_url || '',
    sloUrl: app.slo_url || '',
    description: app.description || '',
    isActive: app.is_active ? true : false,
    logo: app.logo || ''
  })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const submit = async () => {
    setLoading(true); setError('')
    try {
      await axios.put(`/api/apps/${app.id}`, form)
      onSave()
    } catch (e) {
      setError(e.response?.data?.error || '保存失败')
    } finally { setLoading(false) }
  }

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000
    }}>
      <div className="card" style={{ width: 480, padding: 24 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 20 }}>
          <h3 style={{ fontWeight: 600, fontSize: 16 }}>编辑应用</h3>
          <button onClick={onClose} style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18 }}>✕</button>
        </div>
        {error && <div className="alert alert-error" style={{ marginBottom: 12 }}>{error}</div>}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <div className="form-group">
            <label className="form-label">应用名称</label>
            <input className="form-input" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
          </div>
          <div className="form-group">
            <label className="form-label">图标/Logo文字</label>
            <input className="form-input" placeholder="如: HR" value={form.logo} onChange={e => setForm({ ...form, logo: e.target.value })} />
          </div>
          <div className="form-group" style={{ gridColumn: '1 / -1' }}>
            <label className="form-label">ACS URL</label>
            <input className="form-input" value={form.acsUrl} onChange={e => setForm({ ...form, acsUrl: e.target.value })} />
          </div>
          <div className="form-group" style={{ gridColumn: '1 / -1' }}>
            <label className="form-label">SLO URL（可选）</label>
            <input className="form-input" placeholder="登出回调地址" value={form.sloUrl} onChange={e => setForm({ ...form, sloUrl: e.target.value })} />
          </div>
          <div className="form-group" style={{ gridColumn: '1 / -1' }}>
            <label className="form-label">描述</label>
            <input className="form-input" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
          </div>
          <div className="form-group">
            <label className="form-label">状态</label>
            <select className="form-input" value={form.isActive ? '1' : '0'} onChange={e => setForm({ ...form, isActive: e.target.value === '1' })}>
              <option value="1">启用</option>
              <option value="0">禁用</option>
            </select>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
          <button className="btn btn-primary" onClick={submit} disabled={loading} style={{ flex: 1 }}>
            {loading ? '保存中...' : <><Save size={14} style={{ marginRight: 4 }} />保存</>}
          </button>
          <button className="btn btn-secondary" onClick={onClose}>取消</button>
        </div>
      </div>
    </div>
  )
}

/* ─────────── 部门树形行组件 ─────────── */
function DeptRow({ dept, departments, level, onEdit, onMove, onDelete, onViewMembers }) {
  const [expanded, setExpanded] = useState(true)
  const children = departments.filter(d => d.parent_id === dept.id)
  const parentDept = departments.find(d => d.id === dept.parent_id)

  return (
    <>
      <tr>
        <td>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: level * 20 }}>
            {children.length > 0 ? (
              <button onClick={() => setExpanded(!expanded)} style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 2, display: 'flex' }}>
                {expanded ? <ChevronDown size={14} /> : <ChevronRightIcon size={14} />}
              </button>
            ) : <span style={{ width: 18 }} />}
            <FolderTree size={14} style={{ color: 'var(--primary)', flexShrink: 0 }} />
            <span style={{ fontWeight: 500 }}>{dept.name}</span>
          </div>
        </td>
        <td><span className="badge badge-info" style={{ fontSize: 11 }}>{dept.source || 'local'}</span></td>
        <td>
          {parentDept ? (
            <>
              <div style={{ fontSize: 13, fontWeight: 500 }}>{parentDept.name}</div>
              <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{parentDept.source || 'local'}</div>
            </>
          ) : (
            <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>顶级部门</span>
          )}
        </td>
        <td>
          <div style={{ fontSize: 13, fontWeight: 600 }}>{dept.member_count || 0}</div>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>主部门 {dept.primary_member_count || 0}</div>
        </td>
        <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{dept.created_at ? formatAdminDateTime(dept.created_at) : '-'}</td>
        <td>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button className="btn btn-secondary btn-sm" style={{ fontSize: 11, padding: '3px 8px' }} onClick={() => onViewMembers(dept)}>成员</button>
            <button className="btn btn-secondary btn-sm" style={{ fontSize: 11, padding: '3px 8px' }} onClick={() => onMove(dept)}>移动</button>
            <button className="btn btn-secondary btn-sm" style={{ fontSize: 11, padding: '3px 8px' }} onClick={() => onEdit(dept)}>编辑</button>
            <button className="btn btn-secondary btn-sm" style={{ fontSize: 11, padding: '3px 8px', color: '#ef4444' }} onClick={() => onDelete(dept)}>删除</button>
          </div>
        </td>
      </tr>
      {expanded && children.map(child => (
        <DeptRow key={child.id} dept={child} departments={departments} level={level + 1} onEdit={onEdit} onMove={onMove} onDelete={onDelete} onViewMembers={onViewMembers} />
      ))}
    </>
  )
}

/* ─────────── 主组件 ─────────── */
export default function AdminPage() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const [activeTab, setActiveTab] = useState('overview')
  const [stats, setStats] = useState(null)

  // 用户管理
  const [users, setUsers] = useState([])
  const [userTotal, setUserTotal] = useState(0)
  const [userPage, setUserPage] = useState(1)
  const [searchUser, setSearchUser] = useState('')
  const [userRoleFilter, setUserRoleFilter] = useState('all')
  const [userStatusFilter, setUserStatusFilter] = useState('all')
  const [editingUser, setEditingUser] = useState(null)
  const [showAddUser, setShowAddUser] = useState(false)
  const [syncLoading, setSyncLoading] = useState(false)
  const [syncResult, setSyncResult] = useState(null)
  const [syncHistory, setSyncHistory] = useState([])

  // 审计日志
  const [auditLogs, setAuditLogs] = useState([])
  const [auditTotal, setAuditTotal] = useState(0)
  const [auditPage, setAuditPage] = useState(1)
  const [auditFilters, setAuditFilters] = useState({ username: '', action: 'all', resource_type: 'all', date_from: '', date_to: '' })

  // 日志统计
  const [logStats, setLogStats] = useState(null)
  const [cleanupLoading, setCleanupLoading] = useState(false)
  const [scheduleCfg, setScheduleCfg] = useState({ wechat: { enabled: false, cron: '0 2 * * *', direction: 'from' }, dingtalk: { enabled: false, cron: '0 3 * * *', direction: 'from' } })

  // 部门管理
  const [departments, setDepartments] = useState([])
  const [deptLoading, setDeptLoading] = useState(false)
  const [showAddDept, setShowAddDept] = useState(false)
  const [editingDept, setEditingDept] = useState(null)
  const [newDept, setNewDept] = useState({ name: '', parent_id: '' })
  const [deptError, setDeptError] = useState('')
  const [deptSuccess, setDeptSuccess] = useState('')
  const [deptUsers, setDeptUsers] = useState([])
  const [selectedDept, setSelectedDept] = useState(null)
  const [showDeptUserModal, setShowDeptUserModal] = useState(false)
  const [showDeptSyncMenu, setShowDeptSyncMenu] = useState(false)
  const [deptSyncLoading, setDeptSyncLoading] = useState(false)

  // 下级管理
  const [subordinates, setSubordinates] = useState([])
  const [subLoading, setSubLoading] = useState(false)
  const [allUsers, setAllUsers] = useState([])
  const [showAddSub, setShowAddSub] = useState(false)
  const [selectedManager, setSelectedManager] = useState(null)
  const [subError, setSubError] = useState('')
  const [subSuccess, setSubSuccess] = useState('')
  const [subordinateMode, setSubordinateMode] = useState('user')
  const [selectedSubDept, setSelectedSubDept] = useState('')
  const [includeChildDepartments, setIncludeChildDepartments] = useState(true)

  // 应用管理
  const [apps, setApps] = useState([])
  const [newApp, setNewApp] = useState({ name: '', entityId: '', acsUrl: '', sloUrl: '', description: '', logo: '' })
  const [showAddApp, setShowAddApp] = useState(false)
  const [appError, setAppError] = useState('')
  const [appSuccess, setAppSuccess] = useState('')
  const [editingApp, setEditingApp] = useState(null)

  // 日志
  const [logs, setLogs] = useState([])
  const [logTotal, setLogTotal] = useState(0)
  const [logPage, setLogPage] = useState(1)
  const [logFilters, setLogFilters] = useState({ username: '', status: 'all', login_type: 'all', date_from: '', date_to: '' })

  // 系统设置
  const [settings, setSettings] = useState({})
  const [settingsSaved, setSettingsSaved] = useState(false)
  const [settingsError, setSettingsError] = useState('')
  const [smtpTestEmail, setSmtpTestEmail] = useState('')
  const [smtpTestLoading, setSmtpTestLoading] = useState(false)
  const [smtpTestResult, setSmtpTestResult] = useState('')

  // 界面样式
  const [loginStyle, setLoginStyle] = useState({
    bg_type: 'gradient',
    bg_color: '#667eea',
    bg_image: '',
    bg_image_side: 'right'
  })
  const [styleSaved, setStyleSaved] = useState(false)
  const fileInputRef = useRef(null)

  const [loading, setLoading] = useState(false)

  const handleLogout = async () => {
    await logout()
    navigate('/login')
  }

  // 用于跳过次级 useEffect 的初始触发（初始化已在主 useEffect 统一加载）
  const isInitialized = useRef(false)

  // ── 数据加载 ──
  const fetchStats = useCallback(() =>
    axios.get('/api/users/stats').then(r => setStats(r.data)).catch(() => {}), [])

  const fetchUsers = useCallback((page = 1, search = '', role = 'all', status = 'all') =>
    axios.get(`/api/users?page=${page}&limit=15&search=${search}&role=${role}&status=${status}`)
      .then(r => { setUsers(r.data.users || []); setUserTotal(r.data.total || 0) })
      .catch(() => {}), [])

  const fetchApps = useCallback(() =>
    axios.get('/api/apps').then(r => setApps(r.data.apps || [])).catch(() => {}), [])

  const fetchLogs = useCallback((page = 1, filters = {}) => {
    const params = new URLSearchParams({ page, limit: 30, ...filters })
    return axios.get(`/api/users/logs?${params}`)
      .then(r => { setLogs(r.data.logs || []); setLogTotal(r.data.total || 0) })
      .catch(() => {})
  }, [])

  const fetchSettings = useCallback(() =>
    axios.get('/api/settings').then(r => {
      const nextSettings = r.data.settings || {}
      if (nextSettings.allow_profile_contact_edit === undefined) {
        nextSettings.allow_profile_contact_edit = nextSettings.allow_profile_email_edit ?? nextSettings.allow_profile_phone_edit ?? '1'
      }
      setSettings(nextSettings)
    }).catch(() => {}), [])

  // 界面样式
  const fetchLoginStyle = useCallback(() =>
    axios.get('/api/settings/login-style').then(r => setLoginStyle({
      bg_type: r.data.bg_type || 'gradient',
      bg_color: r.data.bg_color || '#667eea',
      bg_image: r.data.bg_image || '',
      bg_image_side: r.data.bg_image_side || 'right'
    })).catch(() => {}), [])

  const saveLoginStyle = async () => {
    try {
      await axios.put('/api/settings', {
        login_bg_type: loginStyle.bg_type,
        login_bg_color: loginStyle.bg_color,
        login_bg_image_side: loginStyle.bg_image_side
        // 注意：bg_image 通过单独的 API 保存（handleImageUpload）
      }, { withCredentials: true })
      setStyleSaved(true)
      setTimeout(() => setStyleSaved(false), 3000)
    } catch (e) {
      alert('保存失败: ' + (e.response?.data?.error || e.message))
    }
  }

  const deleteLoginBgImage = async () => {
    try {
      await axios.delete('/api/settings/login-style/image', { withCredentials: true })
      setLoginStyle(prev => ({ ...prev, bg_image: '' }))
    } catch (e) {
      console.error('删除图片失败', e)
    }
  }

  const handleImageUpload = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return

    if (file.size > 2 * 1024 * 1024) {
      alert('图片大小不能超过 2MB')
      return
    }

    const reader = new FileReader()
    reader.onload = async (ev) => {
      const base64 = ev.target.result
      try {
        const res = await axios.post('/api/settings/login-style/image', { image: base64 }, { withCredentials: true })
        setLoginStyle(prev => {
          const newStyle = { ...prev, bg_image: res.data.url, bg_type: 'image' }
          // 上传成功后自动保存样式设置
          axios.put('/api/settings', {
            login_bg_type: 'image',
            login_bg_color: newStyle.bg_color,
            login_bg_image_side: newStyle.bg_image_side
          }, { withCredentials: true }).then(() => {
            setStyleSaved(true)
            setTimeout(() => setStyleSaved(false), 3000)
          }).catch(() => {})
          return newStyle
        })
      } catch (err) {
        alert('上传失败: ' + (err.response?.data?.error || err.message))
      }
    }
    reader.readAsDataURL(file)
    e.target.value = ''
  }

  const fetchSyncHistory = useCallback(() =>
    axios.get('/api/sync/history').then(r => setSyncHistory(r.data.logs || [])).catch(() => {}), [])

  // 审计日志
  const fetchAuditLogs = useCallback((page = 1, filters = {}) => {
    const params = new URLSearchParams({ page, limit: 30, ...filters })
    return axios.get(`/api/users/audit-logs?${params}`)
      .then(r => { setAuditLogs(r.data.logs || []); setAuditTotal(r.data.total || 0) })
      .catch(() => {})
  }, [])

  // 日志统计
  const fetchLogStats = useCallback(() =>
    axios.get('/api/users/logs/stats').then(r => setLogStats(r.data)).catch(() => {}), [])

  // 企业同步操作
  const fetchSyncSchedule = useCallback(() =>
    axios.get('/api/sync/schedule').then(r => setScheduleCfg(r.data || {})).catch(() => {}), [])

  // 部门管理
  const fetchDepartments = useCallback(() => {
    setDeptLoading(true)
    return axios.get('/api/users/departments')
      .then(r => setDepartments(r.data.departments || []))
      .catch(() => {})
      .finally(() => setDeptLoading(false))
  }, [])

  const fetchAllUsers = useCallback(() =>
    axios.get('/api/users/list/all').then(r => setAllUsers(r.data.users || [])).catch(() => {}), [])

  const fetchDeptUsers = useCallback((deptId) => {
    if (!deptId) return Promise.resolve()
    return axios.get(`/api/users/departments/${deptId}/users`)
      .then(r => setDeptUsers(r.data.users || []))
      .catch(() => setDeptUsers([]))
  }, [])

  // 下级管理
  const fetchSubordinates = useCallback((managerId) => {
    if (!managerId) return Promise.resolve()
    setSubLoading(true)
    return axios.get(`/api/users/subordinates/${managerId}`)
      .then(r => setSubordinates(r.data.subordinates || []))
      .catch(() => {})
      .finally(() => setSubLoading(false))
  }, [])

  const isWechatReadConfigured = Boolean(settings.wechat_work_corp_id && settings.wechat_work_client_secret)

  const doSync = async (type) => {
    setSyncLoading(true)
    setSyncResult(null)
    try {
      let endpoint = '/api/sync/'
      if (type === 'from-wechat') endpoint += 'from-wechat'
      else if (type === 'to-wechat') endpoint += 'to-wechat'
      else if (type === 'from-dingtalk') endpoint += 'from-dingtalk'
      else if (type === 'to-dingtalk') endpoint += 'to-dingtalk'
      else if (type === 'from-feishu') endpoint += 'from-feishu'
      else if (type === 'to-feishu') endpoint += 'to-feishu'
      const r = await axios.post(endpoint)
      setSyncResult({ result: r.data.result })
      fetchSyncHistory()
      fetchUsers(userPage, searchUser, userRoleFilter, userStatusFilter)
      fetchStats()
      fetchDepartments()
    } catch (e) {
      setSyncResult({ error: e.response?.data?.error || e.message })
    } finally {
      setSyncLoading(false)
    }
  }

  // 部门同步（只同步部门结构，不同步用户）
  const doDeptSync = async (provider) => {
    setDeptSyncLoading(true)
    setShowDeptSyncMenu(false)
    setDeptError('')
    setDeptSuccess('')
    try {
      let endpoint = '/api/sync/'
      if (provider === 'wechat') endpoint += 'from-wechat'
      else if (provider === 'dingtalk') endpoint += 'from-dingtalk'
      else if (provider === 'feishu') endpoint += 'from-feishu'
      const r = await axios.post(endpoint)
      const result = r.data.result || {}
      setDeptSuccess(`同步完成：${result.departments || 0} 个部门，${result.deptLinked || 0} 个用户关联`)
      fetchDepartments()
      fetchUsers(userPage, searchUser, userRoleFilter, userStatusFilter)
    } catch (e) {
      setDeptError(e.response?.data?.error || e.message)
    } finally {
      setDeptSyncLoading(false)
    }
  }

  // 保存定时同步配置
  const saveSchedule = async () => {
    try {
      await axios.put('/api/sync/schedule', scheduleCfg)
      alert('定时同步配置已保存')
    } catch (e) {
      alert('保存失败: ' + (e.response?.data?.error || e.message))
    }
  }

  useEffect(() => {
    if (!user) return

    let cancelled = false
    setLoading(true)
    // 先请求关键的概览统计，再并行加载其它数据，减少页面首屏阻塞感
    fetchStats().finally(() => {
      if (cancelled) return
      Promise.all([fetchUsers(), fetchApps(), fetchLogs(1, {}), fetchSettings(), fetchSyncHistory(), fetchSyncSchedule(), fetchLoginStyle(), fetchAuditLogs(1, {}), fetchLogStats(), fetchDepartments(), fetchAllUsers()])
        .finally(() => {
          if (cancelled) return
          setLoading(false)
          isInitialized.current = true  // 标记初始化完成，避免下方 useEffect 重复触发
        })
    })

    return () => {
      cancelled = true
    }
  }, [user?.id])

  useEffect(() => {
    // 跳过初始化阶段（初始加载已在上方 useEffect 完成）
    if (!isInitialized.current) return
    fetchUsers(userPage, searchUser, userRoleFilter, userStatusFilter)
  }, [userPage, searchUser, userRoleFilter, userStatusFilter])

  useEffect(() => {
    // 跳过初始化阶段
    if (!isInitialized.current) return
    fetchLogs(logPage, logFilters)
  }, [logPage, logFilters])

  useEffect(() => {
    if (!isInitialized.current) return
    fetchAuditLogs(auditPage, auditFilters)
  }, [auditPage, auditFilters])

  const handleOpenDeptMembers = async (dept) => {
    setSelectedDept(dept)
    setShowDeptUserModal(true)
    await fetchDeptUsers(dept.id)
  }

  const handleAssignDeptManager = async () => {
    if (!selectedManager) {
      setSubError('请先选择上级用户')
      return
    }
    if (!selectedSubDept) {
      setSubError('请先选择部门')
      return
    }
    try {
      setSubError('')
      setSubSuccess('')
      const res = await axios.put(`/api/users/departments/${selectedSubDept}/manager`, {
        manager_id: selectedManager,
        include_children: includeChildDepartments
      })
      const data = res.data || {}
      setSubSuccess(`已批量设置 ${data.updatedCount || 0} 人为下级${data.skippedCount ? `，跳过 ${data.skippedCount} 人` : ''}`)
      if (selectedManager) await fetchSubordinates(selectedManager)
      fetchUsers(userPage, searchUser, userRoleFilter, userStatusFilter)
      setShowAddSub(false)
    } catch (e) {
      setSubError(e.response?.data?.error || '批量设置失败')
    }
  }

  const handleLogCleanup = async () => {
    if (!window.confirm('确认清理过期日志？此操作不可恢复。')) return
    setCleanupLoading(true)
    try {
      const res = await axios.post('/api/users/logs/cleanup', {})
      alert(`清理完成：审计日志 ${res.data.auditDeleted} 条，登录日志 ${res.data.loginDeleted} 条`)
      fetchLogStats()
      fetchLogs(logPage, logFilters)
      fetchAuditLogs(auditPage, auditFilters)
    } catch (e) { alert('清理失败: ' + (e.response?.data?.error || e.message)) }
    finally { setCleanupLoading(false) }
  }

  // ── 审计日志导出 ──
  const handleExportAuditLogs = () => {
    const params = new URLSearchParams(auditFilters)
    window.open(`/api/users/audit-logs/export?${params}`, '_blank')
  }

  // ── 用户操作 ──
  const toggleUserStatus = async (u) => {
    await axios.put(`/api/users/${u.id}/status`, { isActive: !u.is_active })
    fetchUsers(userPage, searchUser, userRoleFilter, userStatusFilter)
    fetchStats()
  }

  const handleDeleteUser = async (u) => {
    if (!window.confirm(`确认删除用户 "${u.username}"？此操作不可恢复。`)) return
    try {
      await axios.delete(`/api/users/${u.id}`)
      fetchUsers(userPage, searchUser, userRoleFilter, userStatusFilter)
      fetchStats()
    } catch (e) { alert(e.response?.data?.error || '删除失败') }
  }

  // ── 应用操作 ──
  const handleAddApp = async () => {
    if (!newApp.name || !newApp.entityId || !newApp.acsUrl) {
      setAppError('名称、Entity ID 和 ACS URL 必填'); return
    }
    setAppError('')
    try {
      await axios.post('/api/apps', newApp)
      setAppSuccess('应用添加成功')
      setNewApp({ name: '', entityId: '', acsUrl: '', sloUrl: '', description: '', logo: '' })
      setShowAddApp(false)
      fetchApps()
    } catch (err) { setAppError(err.response?.data?.error || '添加失败') }
  }

  const handleDeleteApp = async (id) => {
    if (!window.confirm('确认删除此应用？')) return
    try {
      await axios.delete(`/api/apps/${id}`)
      setApps(prev => prev.filter(app => app.id !== id))
      fetchStats()
      setAppSuccess('应用已删除')
    } catch (e) {
      alert(e.response?.data?.error || '删除失败')
    }
  }

  const handleToggleApp = async (app) => {
    await axios.put(`/api/apps/${app.id}`, { isActive: !app.is_active })
    fetchApps()
  }

  // ── 日志导出 ──
  const handleExportLogs = () => {
    const params = new URLSearchParams(logFilters)
    window.open(`/api/users/logs/export?${params}`, '_blank')
  }

  // ── 系统设置 ──
  const handleSaveSettings = async () => {
    setSettingsSaved(false); setSettingsError('')
    try {
      const payload = {
        ...settings,
        allow_profile_email_edit: settings.allow_profile_contact_edit ?? '1',
        allow_profile_phone_edit: settings.allow_profile_contact_edit ?? '1'
      }
      await axios.put('/api/settings', payload)
      fetchLogStats()
      setSettingsSaved(true)
      setTimeout(() => setSettingsSaved(false), 3000)
    } catch (e) { setSettingsError(e.response?.data?.error || '保存失败') }
  }

  const handleSmtpTest = async () => {
    setSmtpTestResult('')
    setSettingsError('')
    if (!smtpTestEmail) {
      setSettingsError('请先填写测试收件邮箱')
      return
    }
    setSmtpTestLoading(true)
    try {
      await axios.post('/api/settings/smtp/test', { to: smtpTestEmail })
      setSmtpTestResult('测试邮件已发送，请检查收件箱')
    } catch (e) {
      setSettingsError(e.response?.data?.error || '测试邮件发送失败')
    } finally {
      setSmtpTestLoading(false)
    }
  }

  const tabs = [
    { key: 'overview', label: '概览', icon: BarChart2 },
    { key: 'users', label: '用户管理', icon: Users },
    { key: 'departments', label: '部门管理', icon: FolderTree },
    { key: 'subordinates', label: '下级管理', icon: UserPlus },
    { key: 'apps', label: '应用管理', icon: Grid },
    { key: 'logs', label: '登录日志', icon: Clock },
    { key: 'audit', label: '审计日志', icon: ClipboardList },
    { key: 'appearance', label: '界面管理', icon: Palette },
    { key: 'settings', label: '系统设置', icon: Settings }
  ]

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg)', display: 'flex', flexDirection: 'column' }}>
      {/* 顶栏 */}
      <header style={{
        background: 'var(--surface)', borderBottom: '1px solid var(--border)',
        padding: '0 24px', height: 56,
        display: 'flex', alignItems: 'center', justifyContent: 'space-between',
        position: 'sticky', top: 0, zIndex: 100, boxShadow: '0 1px 4px rgba(0,0,0,0.06)'
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <BrandLogo size={24} compact />
          <span style={{ fontWeight: 700, fontSize: 15 }}>SSO 管理后台</span>
          <span style={{
            fontSize: 11, background: 'var(--primary-light)', color: 'var(--primary)',
            padding: '2px 8px', borderRadius: 12, fontWeight: 500
          }}>Admin</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Hi, {user?.displayName}</span>
          <Link to="/dashboard" className="btn btn-secondary btn-sm">用户控制台</Link>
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
          {activeTab === 'overview' && stats && (
            <div>
              <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 20 }}>系统概览</h2>

              {/* 统计卡片 */}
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

              {/* 图表区 */}
              <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 16, marginBottom: 24 }}>
                {/* 7日登录趋势 */}
                <div className="card" style={{ padding: '20px 24px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
                    <TrendingUp size={16} color="var(--primary)" />
                    <h3 style={{ fontSize: 14, fontWeight: 600 }}>7 日登录趋势</h3>
                  </div>
                  {stats.trend?.length ? (
                    <div>
                      <div style={{ display: 'flex', gap: 16, marginBottom: 12 }}>
                        {[
                          { key: 'success', label: '成功', color: '#10B981' },
                          { key: 'failed', label: '失败', color: '#EF4444' }
                        ].map(({ key, label, color }) => (
                          <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span style={{ width: 10, height: 3, background: color, display: 'inline-block', borderRadius: 2 }} />
                            <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{label}</span>
                          </div>
                        ))}
                      </div>
                      <div style={{ position: 'relative', paddingBottom: 20 }}>
                        <svg width="100%" height="100" viewBox={`0 0 400 100`} preserveAspectRatio="none" style={{ overflow: 'visible' }}>
                          {['success', 'failed'].map((key, ki) => {
                            const color = key === 'success' ? '#10B981' : '#EF4444'
                            const vals = stats.trend.map(d => d[key] || 0)
                            const max = Math.max(...vals, 1)
                            const pts = vals.map((v, i) => {
                              const x = (i / Math.max(vals.length - 1, 1)) * 380 + 10
                              const y = 90 - (v / max) * 80
                              return `${x},${y}`
                            }).join(' ')
                            return <polyline key={ki} fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" points={pts} />
                          })}
                        </svg>
                        {/* X轴日期 */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', paddingTop: 4 }}>
                          {stats.trend.map(d => (
                            <span key={d.date} style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                              {d.date?.slice(5)}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div style={{ color: 'var(--text-muted)', fontSize: 13, padding: '20px 0' }}>暂无登录数据</div>
                  )}
                </div>

                {/* 登录类型分布 */}
                <div className="card" style={{ padding: '20px 24px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
                    <Grid size={16} color="var(--primary)" />
                    <h3 style={{ fontSize: 14, fontWeight: 600 }}>30日登录方式</h3>
                  </div>
                  <PieChart data={stats.loginTypes || []} />
                </div>
              </div>

              {/* 最近登录 */}
              <h3 style={{ fontSize: 14, fontWeight: 600, marginBottom: 12 }}>最近登录记录</h3>
              <div className="card" style={{ overflow: 'hidden' }}>
                <table className="table">
                  <thead><tr>
                    <th>名称</th><th>类型</th><th>状态</th><th>IP</th><th>时间</th>
                  </tr></thead>
                  <tbody>
                    {(stats.recentLogins || []).map(log => (
                      <tr key={log.id}>
                        <td style={{ fontWeight: 500 }}>{formatLoginDisplayName(log)}</td>
                        <td><span className={`badge ${log.login_type === 'password' ? 'badge-info' : 'badge-purple'}`}>{formatLoginTypeLabel(log.login_type)}</span></td>
                        <td>{log.status === 'success' ? <span className="badge badge-success">成功</span> : <span className="badge badge-danger">失败</span>}</td>
                        <td style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{log.ip}</td>
                        <td style={{ color: 'var(--text-muted)', fontSize: 12 }}>{formatAdminDateTime(log.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ══════ 用户管理 ══════ */}
          {activeTab === 'users' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
                <h2 style={{ fontSize: 18, fontWeight: 700 }}>用户管理</h2>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>共 {userTotal} 个用户</span>
                  <button className="btn btn-primary btn-sm" onClick={() => setShowAddUser(true)}>
                    <Plus size={14} />添加用户
                  </button>
                </div>
              </div>

              {/* 筛选栏 */}
              <div style={{ display: 'flex', gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
                <div style={{ position: 'relative', flex: '1 1 200px', maxWidth: 280 }}>
                  <Search size={14} style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                  <input
                    className="form-input" placeholder="搜索用户名/邮箱..."
                    value={searchUser} onChange={e => { setSearchUser(e.target.value); setUserPage(1) }}
                    style={{ paddingLeft: 32 }}
                  />
                </div>
                <select className="form-input" style={{ width: 120 }} value={userRoleFilter} onChange={e => { setUserRoleFilter(e.target.value); setUserPage(1) }}>
                  <option value="all">全部角色</option>
                  <option value="admin">管理员</option>
                  <option value="user">普通用户</option>
                </select>
                <select className="form-input" style={{ width: 120 }} value={userStatusFilter} onChange={e => { setUserStatusFilter(e.target.value); setUserPage(1) }}>
                  <option value="all">全部状态</option>
                  <option value="active">正常</option>
                  <option value="inactive">禁用</option>
                </select>
                <button className="btn btn-secondary btn-sm" onClick={() => { setSearchUser(''); setUserRoleFilter('all'); setUserStatusFilter('all'); setUserPage(1) }}>
                  重置
                </button>
              </div>

              <div className="card" style={{ overflowX: 'auto', marginBottom: 16 }}>
                <table className="table">
                  <thead><tr>
                    <th>用户</th>
                    <th>部门 / 职位</th>
                    <th>工号</th>
                    <th>来源</th>
                    <th>角色</th>
                    <th>MFA</th>
                    <th>状态</th>
                    <th>最后登录</th>
                    <th>操作</th>
                  </tr></thead>
                  <tbody>
                    {users.map(u => (
                      <tr key={u.id}>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <div style={{
                              width: 30, height: 30, borderRadius: '50%',
                              background: u.role === 'admin' ? '#FEF3C7' : 'var(--primary-light)',
                              display: 'flex', alignItems: 'center', justifyContent: 'center',
                              fontSize: 12, fontWeight: 700,
                              color: u.role === 'admin' ? '#D97706' : 'var(--primary)'
                            }}>
                              {(u.display_name || u.username)[0].toUpperCase()}
                            </div>
                            <div>
                              <p style={{ fontWeight: 500, fontSize: 13 }}>{u.display_name || u.username}</p>
                              <p style={{ fontSize: 11, color: 'var(--text-muted)' }}>@{u.username} {u.email && '· ' + u.email}</p>
                            </div>
                          </div>
                        </td>
                        <td>
                          <div style={{ fontSize: 12 }}>
                            {u.department ? <div style={{ fontWeight: 500 }}><Building2 size={11} style={{ marginRight: 3 }} />{u.department}</div> : <span style={{ color: 'var(--text-muted)' }}>—</span>}
                            {u.job_title && <div style={{ color: 'var(--text-secondary)' }}><Briefcase size={10} style={{ marginRight: 3 }} />{u.job_title}</div>}
                            {u.phone && <div style={{ color: 'var(--text-muted)', fontSize: 11 }}><Phone size={10} style={{ marginRight: 3 }} />{u.phone}</div>}
                          </div>
                        </td>
                        <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{u.employee_id || '—'}</td>
                        <td>
                          {u.source === 'wechat' && <span className="badge badge-info" style={{ fontSize: 10 }}>企微</span>}
                          {u.source === 'dingtalk' && <span className="badge badge-purple" style={{ fontSize: 10 }}>钉钉</span>}
                          {(!u.source || u.source === 'local') && <span className="badge" style={{ fontSize: 10, background: '#F3F4F6', color: '#6B7280' }}>本地</span>}
                        </td>
                        <td><span className={`badge ${u.role === 'admin' ? 'badge-warning' : 'badge-info'}`}>{u.role === 'admin' ? '管理员' : '用户'}</span></td>
                        <td>{u.mfa_enabled ? <CheckCircle size={15} color="var(--success)" /> : <XCircle size={15} color="var(--text-muted)" />}</td>
                        <td><span className={`badge ${u.is_active ? 'badge-success' : 'badge-danger'}`}>{u.is_active ? '正常' : '禁用'}</span></td>
                        <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{u.last_login ? new Date(u.last_login).toLocaleDateString('zh-CN') : '从未'}</td>
                        <td>
                          <div style={{ display: 'flex', gap: 4 }}>
                            <button className="btn btn-secondary btn-sm" onClick={() => setEditingUser(u)} title="编辑">
                              <Edit2 size={12} />
                            </button>
                            {u.username !== 'admin' && (
                              <>
                                <button
                                  className={`btn btn-sm ${u.is_active ? 'btn-warning' : 'btn-success'}`}
                                  onClick={() => toggleUserStatus(u)} title={u.is_active ? '禁用' : '启用'}
                                  style={{ fontSize: 12 }}
                                >
                                  {u.is_active ? <UserX size={12} /> : <UserCheck size={12} />}
                                </button>
                                <button className="btn btn-danger btn-sm" onClick={() => handleDeleteUser(u)} title="删除">
                                  <Trash2 size={12} />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {!users.length && (
                      <tr><td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 30 }}>暂无用户</td></tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* 分页 */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8 }}>
                <button className="btn btn-secondary btn-sm" disabled={userPage <= 1} onClick={() => setUserPage(p => p - 1)}><ChevronLeft size={14} /></button>
                <span style={{ fontSize: 13, padding: '5px 12px' }}>第 {userPage} 页 / 共 {Math.ceil(userTotal / 15)} 页</span>
                <button className="btn btn-secondary btn-sm" disabled={userPage * 15 >= userTotal} onClick={() => setUserPage(p => p + 1)}><ChevronRight size={14} /></button>
              </div>
            </div>
          )}

          {/* ══════ 部门管理 ══════ */}
          {activeTab === 'departments' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
                <h2 style={{ fontSize: 18, fontWeight: 700 }}>部门管理</h2>
                <div style={{ display: 'flex', gap: 10 }}>
                  <button className="btn btn-secondary btn-sm" onClick={fetchDepartments}>
                    <RefreshCw size={14} />刷新
                  </button>
                  <div style={{ position: 'relative' }}>
                    <button className="btn btn-secondary btn-sm" onClick={() => setShowDeptSyncMenu(!showDeptSyncMenu)} disabled={deptSyncLoading}>
                      {deptSyncLoading ? <RefreshCw size={14} className="spin" /> : <Download size={14} />}
                      从企业同步 {showDeptSyncMenu ? '▲' : '▼'}
                    </button>
                    {showDeptSyncMenu && (
                      <div style={{ position: 'absolute', top: '100%', right: 0, marginTop: 4, background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, padding: 8, zIndex: 100, minWidth: 160, boxShadow: '0 4px 12px rgba(0,0,0,0.15)' }}>
                        <button style={{ display: 'block', width: '100%', padding: '8px 12px', background: 'none', border: 'none', textAlign: 'left', cursor: 'pointer', borderRadius: 4, fontSize: 13, color: 'var(--text)' }} onClick={() => doDeptSync('wechat')} onMouseEnter={e => e.target.style.background = 'var(--bg-hover)'} onMouseLeave={e => e.target.style.background = 'none'}>
                          🟢 企业微信部门
                        </button>
                        <button style={{ display: 'block', width: '100%', padding: '8px 12px', background: 'none', border: 'none', textAlign: 'left', cursor: 'pointer', borderRadius: 4, fontSize: 13, color: 'var(--text)' }} onClick={() => doDeptSync('dingtalk')} onMouseEnter={e => e.target.style.background = 'var(--bg-hover)'} onMouseLeave={e => e.target.style.background = 'none'}>
                          🔵 钉钉部门
                        </button>
                        <button style={{ display: 'block', width: '100%', padding: '8px 12px', background: 'none', border: 'none', textAlign: 'left', cursor: 'pointer', borderRadius: 4, fontSize: 13, color: 'var(--text)' }} onClick={() => doDeptSync('feishu')} onMouseEnter={e => e.target.style.background = 'var(--bg-hover)'} onMouseLeave={e => e.target.style.background = 'none'}>
                          🟣 飞书部门
                        </button>
                      </div>
                    )}
                  </div>
                  <button className="btn btn-primary btn-sm" onClick={() => { setShowAddDept(true); setEditingDept(null); setNewDept({ name: '', parent_id: '' }); setDeptError(''); setDeptSuccess('') }}>
                    <Plus size={14} />添加部门
                  </button>
                </div>
              </div>

              {deptError && <div className="alert alert-error" style={{ marginBottom: 12 }}>{deptError}</div>}
              {deptSuccess && <div className="alert alert-success" style={{ marginBottom: 12 }}>{deptSuccess}</div>}

              {/* 添加/编辑部门表单 */}
              {(showAddDept || editingDept) && (
                <div className="card" style={{ padding: 20, marginBottom: 20 }}>
                  <h4 style={{ marginBottom: 16, fontWeight: 600 }}>{editingDept ? '编辑 / 移动部门' : '添加新部门'}</h4>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <div className="form-group" style={{ margin: 0 }}>
                      <label className="form-label">部门名称 *</label>
                      <input className="form-input" placeholder="如: 研发部" value={editingDept ? editingDept.name : newDept.name}
                        onChange={e => editingDept ? setEditingDept({ ...editingDept, name: e.target.value }) : setNewDept({ ...newDept, name: e.target.value })} />
                    </div>
                    <div className="form-group" style={{ margin: 0 }}>
                      <label className="form-label">上级部门</label>
                      <select className="form-input" value={editingDept ? (editingDept.parent_id || '') : newDept.parent_id}
                        onChange={e => editingDept ? setEditingDept({ ...editingDept, parent_id: e.target.value }) : setNewDept({ ...newDept, parent_id: e.target.value })}>
                        <option value="">无（顶级部门）</option>
                        {departments.filter(d => d.id !== (editingDept?.id || '')).map(d => (
                          <option key={d.id} value={d.id}>{d.name}{d.source ? ` [${d.source}]` : ''}</option>
                        ))}
                      </select>
                      <p style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>可挂到本地或企业同步部门下；系统会自动阻止形成循环层级。</p>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
                    <button className="btn btn-primary btn-sm" onClick={async () => {
                      try {
                        setDeptError(''); setDeptSuccess('')
                        if (editingDept) {
                          await axios.put(`/api/users/departments/${editingDept.id}`, { name: editingDept.name, parent_id: editingDept.parent_id || null })
                          setDeptSuccess('部门已更新')
                        } else {
                          if (!newDept.name.trim()) { setDeptError('部门名称不能为空'); return }
                          await axios.post('/api/users/departments', { name: newDept.name, parent_id: newDept.parent_id || null })
                          setDeptSuccess('部门已创建')
                        }
                        setShowAddDept(false); setEditingDept(null)
                        fetchDepartments()
                      } catch (e) { setDeptError(e.response?.data?.error || '操作失败') }
                    }}>确认</button>
                    <button className="btn btn-secondary btn-sm" onClick={() => { setShowAddDept(false); setEditingDept(null) }}>取消</button>
                  </div>
                </div>
              )}

              {/* 部门树形列表 */}
              <div className="card" style={{ overflowX: 'auto' }}>
                {deptLoading ? (
                  <div style={{ textAlign: 'center', padding: 40, color: 'var(--text-secondary)' }}>加载中...</div>
                ) : departments.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: 40, color: 'var(--text-secondary)' }}>
                    <FolderTree size={32} style={{ marginBottom: 8, opacity: 0.5 }} />
                    <p>暂无部门，点击上方"添加部门"创建</p>
                  </div>
                ) : (
                  <table className="table">
                    <thead><tr>
                      <th>部门名称</th>
                      <th>来源</th>
                      <th>当前上级</th>
                      <th>成员统计</th>
                      <th>创建时间</th>
                      <th style={{ width: 220 }}>操作</th>
                    </tr></thead>
                    <tbody>
                      {departments.filter(d => !d.parent_id).map(dept => (
                        <DeptRow key={dept.id} dept={dept} departments={departments} level={0}
                          onEdit={(d) => { setEditingDept(d); setShowAddDept(false); setDeptError(''); setDeptSuccess('') }}
                          onMove={(d) => { setEditingDept(d); setShowAddDept(false); setDeptError(''); setDeptSuccess('') }}
                          onDelete={async (d) => {
                            if (!confirm(`确定删除部门"${d.name}"？`)) return
                            try {
                              await axios.delete(`/api/users/departments/${d.id}`)
                              setDeptSuccess('部门已删除'); fetchDepartments()
                            } catch (e) { setDeptError(e.response?.data?.error || '删除失败') }
                          }}
                          onViewMembers={handleOpenDeptMembers}
                        />
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              {selectedDept && showDeptUserModal && (
                <div className="card" style={{ marginTop: 20, padding: 20 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
                    <div>
                      <h4 style={{ fontWeight: 600, marginBottom: 4 }}>部门成员：{selectedDept.name}</h4>
                      <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>主部门成员优先展示，可直接查看当前部门下已同步的用户</p>
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button className="btn btn-secondary btn-sm" onClick={() => fetchDeptUsers(selectedDept.id)}><RefreshCw size={13} />刷新</button>
                      <button className="btn btn-secondary btn-sm" onClick={() => { setShowDeptUserModal(false); setSelectedDept(null); setDeptUsers([]) }}>关闭</button>
                    </div>
                  </div>
                  {deptUsers.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: 24, color: 'var(--text-secondary)' }}>该部门暂无成员</div>
                  ) : (
                    <table className="table">
                      <thead><tr>
                        <th>用户</th>
                        <th>职位</th>
                        <th>主部门</th>
                        <th>上级</th>
                        <th>来源</th>
                        <th>状态</th>
                      </tr></thead>
                      <tbody>
                        {deptUsers.map(u => (
                          <tr key={u.id}>
                            <td>
                              <div style={{ fontWeight: 500 }}>{u.display_name || u.username}</div>
                              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{u.username}</div>
                            </td>
                            <td>
                              <div style={{ fontSize: 13 }}>{u.job_title || '-'}</div>
                              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{u.employee_id || ''}</div>
                            </td>
                            <td>{u.is_primary ? <span className="badge badge-success" style={{ fontSize: 11 }}>主部门</span> : <span className="badge badge-info" style={{ fontSize: 11 }}>兼职部门</span>}</td>
                            <td style={{ fontSize: 13 }}>{u.manager_display_name || u.manager_username || '-'}</td>
                            <td><span className="badge badge-info" style={{ fontSize: 11 }}>{u.source || 'local'}</span></td>
                            <td>{u.is_active ? <span className="badge badge-success" style={{ fontSize: 11 }}>正常</span> : <span className="badge badge-error" style={{ fontSize: 11 }}>禁用</span>}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )}
            </div>
          )}

          {/* ══════ 下级管理 ══════ */}
          {activeTab === 'subordinates' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
                <h2 style={{ fontSize: 18, fontWeight: 700 }}>下级管理</h2>
                <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                  <select className="form-input" style={{ width: 200 }} value={selectedManager || ''}
                    onChange={e => { const mid = e.target.value; setSelectedManager(mid); if (mid) fetchSubordinates(mid); else setSubordinates([]) }}>
                    <option value="">选择管理员...</option>
                    {allUsers.map(u => (
                      <option key={u.id} value={u.id}>{u.display_name || u.username}{u.department ? ` (${u.department})` : ''}</option>
                    ))}
                  </select>
                  {selectedManager && (
                    <button className="btn btn-primary btn-sm" onClick={() => { setShowAddSub(true); setSubError(''); setSubSuccess('') }}>
                      <UserPlus size={14} />添加下级
                    </button>
                  )}
                </div>
              </div>

              {subError && <div className="alert alert-error" style={{ marginBottom: 12 }}>{subError}</div>}
              {subSuccess && <div className="alert alert-success" style={{ marginBottom: 12 }}>{subSuccess}</div>}

              {/* 添加下级弹窗 */}
              {showAddSub && selectedManager && (
                <div className="card" style={{ padding: 20, marginBottom: 20 }}>
                  <h4 style={{ marginBottom: 16, fontWeight: 600 }}>添加下级</h4>
                  <div style={{ display: 'flex', gap: 10, marginBottom: 14 }}>
                    <button className={`btn btn-sm ${subordinateMode === 'user' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setSubordinateMode('user')}>按用户添加</button>
                    <button className={`btn btn-sm ${subordinateMode === 'department' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setSubordinateMode('department')}>按部门添加</button>
                  </div>

                  {subordinateMode === 'user' ? (
                    <>
                      <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 12 }}>
                        选择要设为下级的用户（将设置其上级为当前选中的管理员）
                      </p>
                      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                        {allUsers.filter(u => u.id !== selectedManager && !subordinates.find(s => s.id === u.id)).map(u => (
                          <button key={u.id} className="btn btn-secondary btn-sm" style={{ fontSize: 12 }} onClick={async () => {
                            try {
                              setSubError(''); setSubSuccess('')
                              await axios.put(`/api/users/${u.id}/manager`, { manager_id: selectedManager })
                              setSubSuccess(`已将 ${u.display_name || u.username} 设为下级`)
                              fetchSubordinates(selectedManager)
                              fetchUsers()
                            } catch (e) { setSubError(e.response?.data?.error || '设置失败') }
                          }}>
                            {u.display_name || u.username}
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <>
                      <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 12 }}>
                        选择一个部门，将该部门成员批量设置为当前管理员的下级。
                      </p>
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 12, alignItems: 'end' }}>
                        <div className="form-group" style={{ margin: 0 }}>
                          <label className="form-label">部门</label>
                          <select className="form-input" value={selectedSubDept} onChange={e => setSelectedSubDept(e.target.value)}>
                            <option value="">选择部门...</option>
                            {departments.map(d => (
                              <option key={d.id} value={d.id}>{d.name} [{d.source || 'local'}]</option>
                            ))}
                          </select>
                        </div>
                        <button className="btn btn-primary btn-sm" onClick={handleAssignDeptManager}>批量设为下级</button>
                      </div>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12, fontSize: 13, color: 'var(--text-secondary)' }}>
                        <input type="checkbox" checked={includeChildDepartments} onChange={e => setIncludeChildDepartments(e.target.checked)} />
                        包含子部门成员
                      </label>
                    </>
                  )}
                  <button className="btn btn-secondary btn-sm" style={{ marginTop: 12 }} onClick={() => setShowAddSub(false)}>关闭</button>
                </div>
              )}

              {/* 下级用户列表 */}
              {!selectedManager ? (
                <div className="card" style={{ textAlign: 'center', padding: 40, color: 'var(--text-secondary)' }}>
                  <UserPlus size={32} style={{ marginBottom: 8, opacity: 0.5 }} />
                  <p>请先在上方选择一个管理员，查看其下级用户</p>
                </div>
              ) : subLoading ? (
                <div className="card" style={{ textAlign: 'center', padding: 40, color: 'var(--text-secondary)' }}>加载中...</div>
              ) : subordinates.length === 0 ? (
                <div className="card" style={{ textAlign: 'center', padding: 40, color: 'var(--text-secondary)' }}>
                  <Users size={32} style={{ marginBottom: 8, opacity: 0.5 }} />
                  <p>该用户暂无下级</p>
                </div>
              ) : (
                <div className="card" style={{ overflowX: 'auto' }}>
                  <table className="table">
                    <thead><tr>
                      <th>用户</th>
                      <th>部门 / 职位</th>
                      <th>工号</th>
                      <th>来源</th>
                      <th>状态</th>
                      <th>最后登录</th>
                      <th style={{ width: 100 }}>操作</th>
                    </tr></thead>
                    <tbody>
                      {subordinates.map(u => (
                        <tr key={u.id}>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              <div style={{ width: 32, height: 32, borderRadius: '50%', background: 'var(--primary-light)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 600, fontSize: 13, color: 'var(--primary)' }}>
                                {(u.display_name || u.username || '?')[0].toUpperCase()}
                              </div>
                              <div>
                                <div style={{ fontWeight: 500, fontSize: 14 }}>{u.display_name || '-'}</div>
                                <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{u.username}</div>
                              </div>
                            </div>
                          </td>
                          <td><div style={{ fontSize: 13 }}>{u.department || '-'}</div><div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{u.job_title || ''}</div></td>
                          <td style={{ fontSize: 13 }}>{u.employee_id || '-'}</td>
                          <td><span className="badge badge-info" style={{ fontSize: 11 }}>{u.source || 'local'}</span></td>
                          <td>{u.is_active ? <span className="badge badge-success" style={{ fontSize: 11 }}>正常</span> : <span className="badge badge-error" style={{ fontSize: 11 }}>禁用</span>}</td>
                          <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{u.last_login ? formatAdminDateTime(u.last_login) : '从未登录'}</td>
                          <td>
                            <button className="btn btn-secondary btn-sm" style={{ fontSize: 11 }} onClick={async () => {
                              if (!confirm(`确定移除 ${u.display_name || u.username} 的下级关系？`)) return
                              try {
                                await axios.put(`/api/users/${u.id}/manager`, { manager_id: null })
                                setSubSuccess('已移除下级关系')
                                fetchSubordinates(selectedManager)
                                fetchUsers()
                              } catch (e) { setSubError(e.response?.data?.error || '移除失败') }
                            }}>移除</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* ══════ 应用管理 ══════ */}
          {activeTab === 'apps' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
                <h2 style={{ fontSize: 18, fontWeight: 700 }}>SSO 应用管理</h2>
                <button className="btn btn-primary btn-sm" onClick={() => setShowAddApp(!showAddApp)}>
                  <Plus size={14} />添加应用
                </button>
              </div>

              {appError && <div className="alert alert-error" style={{ marginBottom: 12 }}>{appError}</div>}
              {appSuccess && <div className="alert alert-success" style={{ marginBottom: 12 }}>{appSuccess}</div>}

              {showAddApp && (
                <div className="card" style={{ padding: 20, marginBottom: 20 }}>
                  <h4 style={{ marginBottom: 16, fontWeight: 600 }}>添加新 SSO 应用</h4>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    {[
                      { label: '应用名称 *', key: 'name', ph: '内部系统名称' },
                      { label: '图标文字', key: 'logo', ph: '如: HR, OA' },
                      { label: 'Entity ID *', key: 'entityId', ph: 'https://app.example.com' },
                      { label: 'ACS URL *', key: 'acsUrl', ph: 'https://app.example.com/saml/acs' },
                      { label: 'SLO URL', key: 'sloUrl', ph: '（可选）' },
                      { label: '描述', key: 'description', ph: '（可选）' }
                    ].map(f => (
                      <div key={f.key} className="form-group" style={{ margin: 0 }}>
                        <label className="form-label">{f.label}</label>
                        <input className="form-input" placeholder={f.ph} value={newApp[f.key] || ''} onChange={e => setNewApp({ ...newApp, [f.key]: e.target.value })} />
                      </div>
                    ))}
                  </div>
                  <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
                    <button className="btn btn-primary btn-sm" onClick={handleAddApp}>确认添加</button>
                    <button className="btn btn-secondary btn-sm" onClick={() => setShowAddApp(false)}>取消</button>
                  </div>
                </div>
              )}

              <div className="card" style={{ overflow: 'hidden' }}>
                <table className="table">
                  <thead><tr>
                    <th>应用</th><th>Entity ID</th><th>ACS URL</th><th>状态</th><th>操作</th>
                  </tr></thead>
                  <tbody>
                    {apps.map(app => (
                      <tr key={app.id}>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <div style={{
                              width: 34, height: 34, borderRadius: 8,
                              background: 'var(--primary-light)', display: 'flex', alignItems: 'center',
                              justifyContent: 'center', fontSize: 12, fontWeight: 700, color: 'var(--primary)'
                            }}>
                              {app.logo || app.name[0]}
                            </div>
                            <div>
                              <p style={{ fontWeight: 500, fontSize: 13 }}>{app.name}</p>
                              <p style={{ fontSize: 11, color: 'var(--text-muted)' }}>{app.description}</p>
                            </div>
                          </div>
                        </td>
                        <td style={{ fontSize: 12, color: 'var(--text-secondary)', maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{app.entity_id}</td>
                        <td style={{ fontSize: 12, color: 'var(--text-secondary)', maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{app.acs_url}</td>
                        <td><span className={`badge ${app.is_active ? 'badge-success' : 'badge-danger'}`}>{app.is_active ? '启用' : '禁用'}</span></td>
                        <td>
                          <div style={{ display: 'flex', gap: 4 }}>
                            <button className="btn btn-secondary btn-sm" onClick={() => setEditingApp(app)} title="编辑"><Edit2 size={12} /></button>
                            <button
                              className={`btn btn-sm ${app.is_active ? 'btn-warning' : 'btn-success'}`}
                              onClick={() => handleToggleApp(app)} title={app.is_active ? '禁用' : '启用'}
                              style={{ fontSize: 12 }}
                            >
                              {app.is_active ? '禁用' : '启用'}
                            </button>
                            <button className="btn btn-danger btn-sm" onClick={() => handleDeleteApp(app.id)} title="删除"><Trash2 size={12} /></button>
                          </div>
                        </td>
                      </tr>
                    ))}
                    {!apps.length && (
                      <tr><td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 30 }}>暂无应用</td></tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div className="alert alert-info" style={{ marginTop: 16 }}>
                <strong>IdP 元数据地址：</strong>
                <code style={{ marginLeft: 8, wordBreak: 'break-all' }}>{`${settings.server_protocol || 'http'}://${settings.server_host || 'localhost'}${settings.server_port && !((settings.server_protocol || 'http') === 'http' && settings.server_port === '80') && !((settings.server_protocol || 'http') === 'https' && settings.server_port === '443') ? `:${settings.server_port}` : ''}/saml/metadata`}</code>
              </div>
            </div>
          )}

          {/* ══════ 登录日志 ══════ */}
          {activeTab === 'logs' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
                <h2 style={{ fontSize: 18, fontWeight: 700 }}>登录日志</h2>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="btn btn-secondary btn-sm" onClick={() => fetchLogs(logPage, logFilters)}><RefreshCw size={13} />刷新</button>
                  <button className="btn btn-secondary btn-sm" onClick={handleExportLogs}><Download size={13} />导出CSV</button>
                </div>
              </div>

              {/* 日志筛选 */}
              <div style={{ display: 'flex', gap: 10, marginBottom: 16, flexWrap: 'wrap', background: 'var(--surface)', padding: '12px 16px', borderRadius: 10, border: '1px solid var(--border)' }}>
                <div style={{ position: 'relative', flex: '1 1 160px', maxWidth: 220 }}>
                  <Search size={13} style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                  <input
                    className="form-input" placeholder="用户名筛选..."
                    value={logFilters.username}
                    onChange={e => setLogFilters({ ...logFilters, username: e.target.value })}
                    style={{ paddingLeft: 28, height: 34, fontSize: 13 }}
                  />
                </div>
                <select className="form-input" style={{ width: 110, height: 34, fontSize: 13 }}
                  value={logFilters.status} onChange={e => setLogFilters({ ...logFilters, status: e.target.value })}>
                  <option value="all">全部状态</option>
                  <option value="success">成功</option>
                  <option value="failed">失败</option>
                </select>
                <select className="form-input" style={{ width: 120, height: 34, fontSize: 13 }}
                  value={logFilters.login_type} onChange={e => setLogFilters({ ...logFilters, login_type: e.target.value })}>
                  <option value="all">全部类型</option>
                  <option value="password">密码登录</option>
                  <option value="saml">SAML SSO</option>
                  <option value="oauth_feishu">飞书登录</option>
                  <option value="oauth_wechat">企业微信登录</option>
                  <option value="oauth_dingtalk">钉钉登录</option>
                </select>
                <input type="date" className="form-input" style={{ width: 140, height: 34, fontSize: 13 }}
                  value={logFilters.date_from} onChange={e => setLogFilters({ ...logFilters, date_from: e.target.value })} />
                <span style={{ lineHeight: '34px', fontSize: 13, color: 'var(--text-muted)' }}>至</span>
                <input type="date" className="form-input" style={{ width: 140, height: 34, fontSize: 13 }}
                  value={logFilters.date_to} onChange={e => setLogFilters({ ...logFilters, date_to: e.target.value })} />
                <button className="btn btn-secondary btn-sm" onClick={() => { setLogFilters({ username: '', status: 'all', login_type: 'all', date_from: '', date_to: '' }); setLogPage(1) }}>
                  重置
                </button>
              </div>

              <div className="card" style={{ overflow: 'hidden', marginBottom: 16 }}>
                <table className="table">
                  <thead><tr>
                    <th>名称</th><th>类型</th><th>状态</th><th>IP 地址</th><th>失败原因</th><th>时间</th>
                  </tr></thead>
                  <tbody>
                    {logs.map(log => (
                      <tr key={log.id}>
                        <td style={{ fontWeight: 500 }}>{formatLoginDisplayName(log)}</td>
                        <td><span className={`badge ${log.login_type === 'password' ? 'badge-info' : 'badge-purple'}`}>{formatLoginTypeLabel(log.login_type)}</span></td>
                        <td>{log.status === 'success' ? <span className="badge badge-success">成功</span> : <span className="badge badge-danger">失败</span>}</td>
                        <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{log.ip || '-'}</td>
                        <td style={{ fontSize: 12, color: 'var(--danger)', maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{log.error_msg || '-'}</td>
                        <td style={{ fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{formatAdminDateTime(log.created_at)}</td>
                      </tr>
                    ))}
                    {!logs.length && (
                      <tr><td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 30 }}>暂无日志</td></tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>共 {logTotal} 条记录</span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="btn btn-secondary btn-sm" disabled={logPage <= 1} onClick={() => setLogPage(p => p - 1)}><ChevronLeft size={14} /></button>
                  <span style={{ fontSize: 13, padding: '5px 12px' }}>第 {logPage} 页 / 共 {Math.ceil(logTotal / 30)} 页</span>
                  <button className="btn btn-secondary btn-sm" disabled={logPage * 30 >= logTotal} onClick={() => setLogPage(p => p + 1)}><ChevronRight size={14} /></button>
                </div>
              </div>
            </div>
          )}

          {/* ══════ 系统设置 ══════ */}

          {/* ══════ 审计日志 ══════ */}
          {activeTab === 'audit' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
                <h2 style={{ fontSize: 18, fontWeight: 700 }}>审计日志</h2>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="btn btn-secondary btn-sm" onClick={() => fetchAuditLogs(auditPage, auditFilters)}><RefreshCw size={13} />刷新</button>
                  <button className="btn btn-secondary btn-sm" onClick={handleExportAuditLogs}><Download size={13} />导出CSV</button>
                  <button className="btn btn-secondary btn-sm" onClick={handleLogCleanup} disabled={cleanupLoading}>
                    <Eraser size={13} />{cleanupLoading ? '清理中...' : '清理过期日志'}
                  </button>
                </div>
              </div>

              {/* 日志统计 */}
              {logStats && (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 14, marginBottom: 20 }}>
                  {[
                    { label: '审计日志', value: logStats.audit_logs?.count || 0, sub: `保留 ${logStats.audit_logs?.retention_days} 天`, color: '#4F46E5' },
                    { label: '登录日志', value: logStats.login_logs?.count || 0, sub: `保留 ${logStats.login_logs?.retention_days} 天`, color: '#10B981' },
                    { label: '自动清理', value: logStats.cleanup?.enabled ? '已启用' : '未启用', sub: logStats.cleanup?.cron || '-', color: logStats.cleanup?.enabled ? '#10B981' : '#F59E0B' },
                    { label: '最早记录', value: logStats.audit_logs?.oldest ? new Date(logStats.audit_logs.oldest).toLocaleDateString('zh-CN') : '-', sub: '审计日志', color: '#8B5CF6' }
                  ].map(item => (
                    <div key={item.label} className="card" style={{ padding: '14px 16px' }}>
                      <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginBottom: 4 }}>{item.label}</div>
                      <div style={{ fontSize: 20, fontWeight: 700, color: item.color }}>{item.value}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{item.sub}</div>
                    </div>
                  ))}
                </div>
              )}

              {/* 审计日志筛选 */}
              <div style={{ display: 'flex', gap: 10, marginBottom: 16, flexWrap: 'wrap', background: 'var(--surface)', padding: '12px 16px', borderRadius: 10, border: '1px solid var(--border)' }}>
                <div style={{ position: 'relative', flex: '1 1 160px', maxWidth: 220 }}>
                  <Search size={13} style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                  <input className="form-input" placeholder="名称筛选..."
                    value={auditFilters.username}
                    onChange={e => setAuditFilters({ ...auditFilters, username: e.target.value })}
                    style={{ paddingLeft: 28, height: 34, fontSize: 13 }} />
                </div>
                <select className="form-input" style={{ width: 130, height: 34, fontSize: 13 }}
                  value={auditFilters.action} onChange={e => setAuditFilters({ ...auditFilters, action: e.target.value })}>
                  <option value="all">全部操作</option>
                  <option value="LOGIN">登录</option>
                  <option value="LOGOUT">登出</option>
                  <option value="USER_CREATE">创建用户</option>
                  <option value="USER_UPDATE">更新用户</option>
                  <option value="USER_DELETE">删除用户</option>
                  <option value="USER_ROLE_CHANGE">角色变更</option>
                  <option value="USER_PASSWORD_CHANGE">修改密码</option>
                  <option value="SETTINGS_UPDATE">更新设置</option>
                  <option value="SYNC_SCHEDULE_UPDATE">同步定时配置</option>
                  <option value="DEPT_CREATE">创建部门</option>
                  <option value="DEPT_DELETE">删除部门</option>
                  <option value="EXPORT_CSV">导出CSV</option>
                  <option value="LOG_CLEANUP">日志清理</option>
                </select>
                <select className="form-input" style={{ width: 120, height: 34, fontSize: 13 }}
                  value={auditFilters.resource_type} onChange={e => setAuditFilters({ ...auditFilters, resource_type: e.target.value })}>
                  <option value="all">全部资源</option>
                  <option value="sync">同步</option>
                  <option value="auth">认证</option>
                  <option value="user">用户</option>
                  <option value="app">应用</option>
                  <option value="setting">设置</option>
                  <option value="department">部门</option>
                  <option value="log">日志</option>
                </select>
                <input type="date" className="form-input" style={{ width: 140, height: 34, fontSize: 13 }}
                  value={auditFilters.date_from} onChange={e => setAuditFilters({ ...auditFilters, date_from: e.target.value })} />
                <span style={{ lineHeight: '34px', fontSize: 13, color: 'var(--text-muted)' }}>至</span>
                <input type="date" className="form-input" style={{ width: 140, height: 34, fontSize: 13 }}
                  value={auditFilters.date_to} onChange={e => setAuditFilters({ ...auditFilters, date_to: e.target.value })} />
                <button className="btn btn-secondary btn-sm" onClick={() => { setAuditFilters({ username: '', action: 'all', resource_type: 'all', date_from: '', date_to: '' }); setAuditPage(1) }}>
                  重置
                </button>
              </div>

              <div className="card" style={{ overflow: 'hidden', marginBottom: 16 }}>
                <table className="table">
                  <thead><tr>
                    <th>操作者</th><th>操作</th><th>资源类型</th><th>详情</th><th>IP</th><th>时间</th>
                  </tr></thead>
                  <tbody>
                    {auditLogs.map(log => (
                      <tr key={log.id}>
                        <td style={{ fontWeight: 500 }}>{formatLoginDisplayName(log)}</td>
                        <td><span className={`badge ${log.action?.includes('DELETE') ? 'badge-danger' : log.action?.includes('CREATE') ? 'badge-success' : 'badge-info'}`}>{log.action || '-'}</span></td>
                        <td><span className="badge badge-purple">{log.resource_type || '-'}</span></td>
                        <td style={{ fontSize: 12, color: 'var(--text-secondary)', maxWidth: 250, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {formatCompactLogDetails(log.details)}
                        </td>
                        <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{log.ip || '-'}</td>
                        <td style={{ fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{formatAdminDateTime(log.created_at)}</td>
                      </tr>
                    ))}
                    {!auditLogs.length && (
                      <tr><td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)', padding: 30 }}>暂无审计日志</td></tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>共 {auditTotal} 条记录</span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="btn btn-secondary btn-sm" disabled={auditPage <= 1} onClick={() => setAuditPage(p => p - 1)}><ChevronLeft size={14} /></button>
                  <span style={{ fontSize: 13, padding: '5px 12px' }}>第 {auditPage} 页 / 共 {Math.ceil(auditTotal / 30)} 页</span>
                  <button className="btn btn-secondary btn-sm" disabled={auditPage * 30 >= auditTotal} onClick={() => setAuditPage(p => p + 1)}><ChevronRight size={14} /></button>
                </div>
              </div>
            </div>
          )}
          {activeTab === 'settings' && (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
                <h2 style={{ fontSize: 18, fontWeight: 700 }}>系统设置</h2>
                <button className="btn btn-primary" onClick={handleSaveSettings}><Save size={14} />保存配置</button>
              </div>

              {settingsError && <div className="alert alert-error" style={{ marginBottom: 12 }}>{settingsError}</div>}
              {settingsSaved && <div className="alert alert-success" style={{ marginBottom: 12 }}>✓ 设置已保存</div>}

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>

                {/* 基础设置 */}
                <div className="card" style={{ padding: 20 }}>
                  <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Globe size={15} color="var(--primary)" />基础设置
                  </h3>
                  <div className="form-group">
                    <label className="form-label">系统名称</label>
                    <input className="form-input" value={settings.site_name || ''} onChange={e => setSettings({ ...settings, site_name: e.target.value })} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">允许用户自主注册</label>
                    <select className="form-input" value={settings.allow_register || '1'} onChange={e => setSettings({ ...settings, allow_register: e.target.value })}>
                      <option value="1">允许</option>
                      <option value="0">禁止（仅管理员创建）</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">强制注册邮箱验证</label>
                    <select className="form-input" value={settings.register_email_verification_required || '1'} onChange={e => setSettings({ ...settings, register_email_verification_required: e.target.value })}>
                      <option value="1">开启（注册必须验证邮箱）</option>
                      <option value="0">关闭（注册时可不验证邮箱）</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">第三方同步用户是否允许修改联系方式</label>
                    <select
                      className="form-input"
                      value={settings.allow_profile_contact_edit ?? settings.allow_profile_email_edit ?? '1'}
                      onChange={e => setSettings({
                        ...settings,
                        allow_profile_contact_edit: e.target.value,
                        allow_profile_email_edit: e.target.value,
                        allow_profile_phone_edit: e.target.value
                      })}
                    >
                      <option value="1">允许修改邮箱和手机号</option>
                      <option value="0">禁止修改邮箱和手机号（由第三方同步管理）</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">强制要求 MFA</label>
                    <select className="form-input" value={settings.mfa_required || '0'} onChange={e => setSettings({ ...settings, mfa_required: e.target.value })}>
                      <option value="0">可选</option>
                      <option value="1">强制要求所有用户开启</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">会话超时时间（秒）</label>
                    <input className="form-input" type="number" value={settings.session_timeout || '7200'} onChange={e => setSettings({ ...settings, session_timeout: e.target.value })} />
                  </div>
                </div>

                {/* 服务地址配置 */}
                <div className="card" style={{ padding: 20 }}>
                  <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Globe size={15} color="var(--primary)" />服务地址配置
                    <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 400 }}>(修改后需重启服务)</span>
                  </h3>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <div className="form-group">
                      <label className="form-label">SSO 服务器协议</label>
                      <select className="form-input" value={settings.server_protocol || 'http'} onChange={e => setSettings({ ...settings, server_protocol: e.target.value })}>
                        <option value="http">http</option>
                        <option value="https">https</option>
                      </select>
                    </div>
                    <div className="form-group">
                      <label className="form-label">SSO 服务器地址</label>
                      <input className="form-input" placeholder="localhost" value={settings.server_host || ''} onChange={e => setSettings({ ...settings, server_host: e.target.value })} />
                      <small style={{ color: '#9ca3af', fontSize: 12 }}>如: sso.example.com，不要带 http/https</small>
                    </div>
                    <div className="form-group">
                      <label className="form-label">SSO 服务器端口</label>
                      <input className="form-input" type="number" placeholder="443" value={settings.server_port || ''} onChange={e => setSettings({ ...settings, server_port: e.target.value })} />
                    </div>
                    <div className="form-group">
                      <label className="form-label">管理后台协议</label>
                      <select className="form-input" value={settings.client_protocol || 'http'} onChange={e => setSettings({ ...settings, client_protocol: e.target.value })}>
                        <option value="http">http</option>
                        <option value="https">https</option>
                      </select>
                    </div>
                    <div className="form-group">
                      <label className="form-label">管理后台地址</label>
                      <input className="form-input" placeholder="localhost" value={settings.client_host || ''} onChange={e => setSettings({ ...settings, client_host: e.target.value })} />
                      <small style={{ color: '#9ca3af', fontSize: 12 }}>如: sso.example.com，不要带 http/https</small>
                    </div>
                    <div className="form-group">
                      <label className="form-label">管理后台端口</label>
                      <input className="form-input" type="number" placeholder="443" value={settings.client_port || ''} onChange={e => setSettings({ ...settings, client_port: e.target.value })} />
                    </div>
                  </div>
                  <div style={{ marginTop: 12, padding: '10px 12px', background: 'var(--info-bg, #f0f9ff)', borderRadius: 6, fontSize: 12, color: 'var(--info, #0369a1)' }}>
                    <strong>提示：</strong>修改地址配置后需要重启 SSO 服务器才能生效。当前配置的服务器地址为：{settings.server_host || 'localhost'}:{settings.server_port || '3001'}
                  </div>
                </div>

                {/* 密码策略 */}
                <div className="card" style={{ padding: 20 }}>
                  <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Lock size={15} color="var(--primary)" />密码策略
                  </h3>
                  <div className="form-group">
                    <label className="form-label">最小密码长度</label>
                    <input className="form-input" type="number" min={6} max={32} value={settings.password_min_length || '8'} onChange={e => setSettings({ ...settings, password_min_length: e.target.value })} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">要求特殊字符</label>
                    <select className="form-input" value={settings.password_require_special || '1'} onChange={e => setSettings({ ...settings, password_require_special: e.target.value })}>
                      <option value="1">是</option>
                      <option value="0">否</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">最大登录失败次数</label>
                    <input className="form-input" type="number" min={1} max={20} value={settings.max_login_attempts || '5'} onChange={e => setSettings({ ...settings, max_login_attempts: e.target.value })} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">账号锁定时长（秒）</label>
                    <input className="form-input" type="number" min={60} value={settings.lockout_duration || '300'} onChange={e => setSettings({ ...settings, lockout_duration: e.target.value })} />
                  </div>
                </div>

                {/* 日志保留策略 */}
                <div className="card" style={{ padding: 20 }}>
                  <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <ClipboardList size={15} color="var(--primary)" />日志保留策略
                  </h3>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <div className="form-group">
                      <label className="form-label">审计日志保留天数</label>
                      <input
                        className="form-input"
                        type="number"
                        min={0}
                        placeholder="90"
                        value={settings.audit_log_retention_days ?? '90'}
                        onChange={e => setSettings({ ...settings, audit_log_retention_days: e.target.value })}
                      />
                      <small style={{ color: '#9ca3af', fontSize: 12 }}>0 表示永不自动清理</small>
                    </div>
                    <div className="form-group">
                      <label className="form-label">登录日志保留天数</label>
                      <input
                        className="form-input"
                        type="number"
                        min={0}
                        placeholder="180"
                        value={settings.login_log_retention_days ?? '180'}
                        onChange={e => setSettings({ ...settings, login_log_retention_days: e.target.value })}
                      />
                      <small style={{ color: '#9ca3af', fontSize: 12 }}>0 表示永不自动清理</small>
                    </div>
                    <div className="form-group">
                      <label className="form-label">自动清理</label>
                      <select
                        className="form-input"
                        value={settings.log_cleanup_enabled || '1'}
                        onChange={e => setSettings({ ...settings, log_cleanup_enabled: e.target.value })}
                      >
                        <option value="1">启用</option>
                        <option value="0">禁用</option>
                      </select>
                    </div>
                    <div className="form-group">
                      <label className="form-label">清理计划 Cron</label>
                      <input
                        className="form-input"
                        placeholder="0 3 * * *"
                        value={settings.log_cleanup_cron ?? '0 3 * * *'}
                        onChange={e => setSettings({ ...settings, log_cleanup_cron: e.target.value })}
                      />
                      <small style={{ color: '#9ca3af', fontSize: 12 }}>默认每天凌晨 3 点执行</small>
                    </div>
                  </div>
                  <div style={{ marginTop: 12, padding: '10px 12px', background: 'var(--warning-bg, #fffbeb)', borderRadius: 6, fontSize: 12, color: 'var(--warning, #92400e)' }}>
                    <strong>说明：</strong>修改后点击右上角“保存配置”生效；定时任务计划变更后建议重启后端服务。当前统计：审计日志 {logStats?.auditLogs?.total ?? '-'} 条，登录日志 {logStats?.loginLogs?.total ?? '-'} 条。
                  </div>
                </div>

                {/* 邮件配置 */}
                <div className="card" style={{ padding: 20, gridColumn: '1 / -1' }}>
                  <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <Mail size={15} color="var(--primary)" />SMTP 邮件配置
                    <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 400 }}>(用于密码找回、安全通知等)</span>
                  </h3>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
                    <div className="form-group">
                      <label className="form-label">启用邮件功能</label>
                      <select className="form-input" value={settings.smtp_enabled || '0'} onChange={e => setSettings({ ...settings, smtp_enabled: e.target.value })}>
                        <option value="0">禁用</option>
                        <option value="1">启用</option>
                      </select>
                    </div>
                    <div className="form-group">
                      <label className="form-label">SMTP 服务器</label>
                      <input className="form-input" placeholder="smtp.example.com" value={settings.smtp_host || ''} onChange={e => setSettings({ ...settings, smtp_host: e.target.value })} />
                    </div>
                    <div className="form-group">
                      <label className="form-label">端口</label>
                      <input className="form-input" type="number" placeholder="465" value={settings.smtp_port || ''} onChange={e => setSettings({ ...settings, smtp_port: e.target.value })} />
                    </div>
                    <div className="form-group">
                      <label className="form-label">加密方式</label>
                      <select className="form-input" value={settings.smtp_secure || '1'} onChange={e => setSettings({ ...settings, smtp_secure: e.target.value })}>
                        <option value="1">SSL/TLS（465）</option>
                        <option value="0">STARTTLS/普通（587/25）</option>
                      </select>
                    </div>
                    <div className="form-group">
                      <label className="form-label">发件人地址</label>
                      <input className="form-input" placeholder="noreply@example.com" value={settings.smtp_from || ''} onChange={e => setSettings({ ...settings, smtp_from: e.target.value })} />
                    </div>
                    <div className="form-group">
                      <label className="form-label">发件人名称</label>
                      <input className="form-input" placeholder="SSO 安全通知" value={settings.smtp_from_name || ''} onChange={e => setSettings({ ...settings, smtp_from_name: e.target.value })} />
                    </div>
                    <div className="form-group">
                      <label className="form-label">账号</label>
                      <input className="form-input" placeholder="SMTP 用户名" value={settings.smtp_user || ''} onChange={e => setSettings({ ...settings, smtp_user: e.target.value })} />
                    </div>
                    <div className="form-group">
                      <label className="form-label">授权码/密码</label>
                      <input className="form-input" type="password" placeholder="SMTP 授权码（已保存则显示******）" value={settings.smtp_pass || ''} onChange={e => setSettings({ ...settings, smtp_pass: e.target.value })} />
                    </div>
                    <div className="form-group">
                      <label className="form-label">回复地址</label>
                      <input className="form-input" placeholder="可选，如 support@example.com" value={settings.smtp_reply_to || ''} onChange={e => setSettings({ ...settings, smtp_reply_to: e.target.value })} />
                    </div>
                  </div>
                  <div style={{ marginTop: 14, padding: 12, background: '#f9fafb', border: '1px solid var(--border)', borderRadius: 8 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 10, alignItems: 'end' }}>
                      <div className="form-group" style={{ marginBottom: 0 }}>
                        <label className="form-label">测试收件邮箱</label>
                        <input className="form-input" type="email" placeholder="输入邮箱后先保存配置，再发送测试邮件" value={smtpTestEmail} onChange={e => setSmtpTestEmail(e.target.value)} />
                      </div>
                      <button className="btn btn-secondary" onClick={handleSmtpTest} disabled={smtpTestLoading || settings.smtp_enabled !== '1'}>
                        {smtpTestLoading ? '发送中...' : '发送测试邮件'}
                      </button>
                    </div>
                    {smtpTestResult && <div style={{ marginTop: 8, color: 'var(--success)', fontSize: 12 }}>{smtpTestResult}</div>}
                    <p style={{ marginTop: 8, color: 'var(--text-muted)', fontSize: 12 }}>
                      说明：密码找回链接有效期 30 分钟；重置成功后会撤销该用户已有登录令牌，并发送安全通知。
                    </p>
                  </div>
                </div>

                {/* 企业微信配置 */}
                <div className="card" style={{ padding: 20 }}>
                  <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="#07C160"><path d="M9.5 3C6.46 3 4 5.46 4 8.5c0 2.21 1.3 4.12 3.22 5.12L6 18c0-.5.3-.92.8-1.1l.9 1.1c.2.25.53.35.83.25l.87-.3 1.5 1.7c.25.28.65.3.93.08.28-.22.33-.63.11-.92l-1.27-1.7.57-.8C14.5 16.1 17 14.1 17 11.5 17 7.91 14.09 5 10.5 5h-1z"/></svg>
                    企业微信登录配置
                  </h3>
                  <div className="form-group">
                    <label className="form-label">启用企业微信</label>
                    <select className="form-input" value={settings.wechat_work_enabled || '0'} onChange={e => setSettings({ ...settings, wechat_work_enabled: e.target.value })}>
                      <option value="0">禁用</option>
                      <option value="1">启用</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">企业 ID (Corp ID)</label>
                    <input className="form-input" placeholder="wwxxxxxxxxxxxx" value={settings.wechat_work_corp_id || ''} onChange={e => setSettings({ ...settings, wechat_work_corp_id: e.target.value })} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">应用 AgentId</label>
                    <input className="form-input" placeholder="1000001（如 1000001）" value={settings.wechat_work_agent_id || ''} onChange={e => setSettings({ ...settings, wechat_work_agent_id: e.target.value })} />
                    <small style={{ color: '#9ca3af', fontSize: 12 }}>企业微信应用管理中的 AgentId</small>
                  </div>
                  <div className="form-group">
                    <label className="form-label">应用 Secret</label>
                    <input className="form-input" type="password" placeholder="用于 OAuth 登录的应用 Secret（已保存则显示******）" value={settings.wechat_work_client_secret || ''} onChange={e => setSettings({ ...settings, wechat_work_client_secret: e.target.value })} />
                    <small style={{ color: '#9ca3af', fontSize: 12 }}>用于企业微信扫码登录；如需从企业微信读取部门/成员/手机号/邮箱，请给这个自建应用开通通讯录读取权限，并配置可见范围</small>
                  </div>
                  <div className="form-group">
                    <label className="form-label">通讯录同步 Secret（仅写入）</label>
                    <input className="form-input" type="password" placeholder="仅用于向企业微信写入/更新通讯录，可选（已保存则显示******）" value={settings.wechat_work_sync_secret || ''} onChange={e => setSettings({ ...settings, wechat_work_sync_secret: e.target.value })} />
                    <small style={{ color: '#9ca3af', fontSize: 12 }}>企业微信已限制通讯录同步 Secret 读取详情；从企业微信拉取请使用上面的自建应用 Secret</small>
                  </div>
                </div>

                {/* 飞书配置 */}
                <div className="card" style={{ padding: 20 }}>
                  <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="#3370FF"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 3c.83 0 1.5.67 1.5 1.5S12.83 8 12 8s-1.5-.67-1.5-1.5S11.17 5 12 5zm-5 5.5c0-1.1.9-2 2-2h6c1.1 0 2 .9 2 2s-.9 2-2 2H9c-1.1 0-2-.9-2-2z"/></svg>
                    飞书登录配置
                  </h3>
                  <div className="form-group">
                    <label className="form-label">启用飞书</label>
                    <select className="form-input" value={settings.feishu_enabled || '0'} onChange={e => setSettings({ ...settings, feishu_enabled: e.target.value })}>
                      <option value="0">禁用</option>
                      <option value="1">启用</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">App ID</label>
                    <input className="form-input" placeholder="飞书应用 App ID" value={settings.feishu_app_id || ''} onChange={e => setSettings({ ...settings, feishu_app_id: e.target.value })} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">App Secret</label>
                    <input className="form-input" type="password" placeholder="飞书应用 App Secret（已保存则显示******）" value={settings.feishu_app_secret || ''} onChange={e => setSettings({ ...settings, feishu_app_secret: e.target.value })} />
                  </div>
                  <p style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                    在 <a href="https://open.feishu.cn/" target="_blank" rel="noopener noreferrer">飞书开放平台</a> 创建应用后，启用「网页应用」并配置重定向 URL：<code>{window.location.origin}/oauth/feishu/callback</code>
                  </p>
                </div>

                {/* 钉钉配置 */}
                <div className="card" style={{ padding: 20 }}>
                  <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="#1677FF"><circle cx="12" cy="12" r="12" fill="#1677FF"/><path d="M8 12h8M12 8v8" stroke="white" strokeWidth="2" strokeLinecap="round"/></svg>
                    钉钉登录配置
                  </h3>
                  <div className="form-group">
                    <label className="form-label">启用钉钉</label>
                    <select className="form-input" value={settings.dingtalk_enabled || '0'} onChange={e => setSettings({ ...settings, dingtalk_enabled: e.target.value })}>
                      <option value="0">禁用</option>
                      <option value="1">启用</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label className="form-label">App Key</label>
                    <input className="form-input" placeholder="钉钉企业内部应用 AppKey" value={settings.dingtalk_app_key || ''} onChange={e => setSettings({ ...settings, dingtalk_app_key: e.target.value })} />
                  </div>
                  <div className="form-group">
                    <label className="form-label">App Secret</label>
                    <input className="form-input" type="password" placeholder="钉钉企业内部应用 AppSecret（已保存则显示******）" value={settings.dingtalk_app_secret || ''} onChange={e => setSettings({ ...settings, dingtalk_app_secret: e.target.value })} />
                  </div>
                  <p style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 4 }}>
                    在钉钉开放平台 → 应用开发 → 企业内部开发 创建应用，获取 AppKey 和 AppSecret。
                  </p>
                </div>

                {/* ─────────── 企业同步区块 ─────────── */}
                <div className="card" style={{ padding: 20, gridColumn: '1 / -1', border: '1px solid var(--border)' }}>
                  <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
                    <RefreshCw size={15} color="var(--primary)" />企业通讯录同步
                    <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 400 }}>将企业与本地账号进行双向同步</span>
                  </h3>

                  {/* 同步历史记录 */}
                  {syncHistory.length > 0 && (
                    <div style={{ marginBottom: 16 }}>
                      <p style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 6 }}>最近同步记录：</p>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {syncHistory.slice(0, 5).map(log => (
                          <div key={log.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                            <span style={{
                              padding: '1px 6px', borderRadius: 3, fontSize: 10, fontWeight: 600,
                              background: log.status === 'success' ? '#D1FAE5' : '#FEE2E2',
                              color: log.status === 'success' ? '#065F46' : '#991B1B'
                            }}>{log.status === 'success' ? '成功' : '失败'}</span>
                            <span style={{ color: 'var(--text-secondary)' }}>{formatSyncHistoryLabel(log.login_type)}</span>
                            <span style={{ color: 'var(--text-muted)' }}>IP：{log.ip || '-'}</span>
                            <span style={{ color: 'var(--text-muted)' }}>{formatAdminDateTime(log.created_at)}</span>
                            {formatCompactLogDetails(log.error_msg)}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 16 }}>

                    {/* 企业微信同步 */}
                    <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 16 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="#07C160"><path d="M9.5 3C6.46 3 4 5.46 4 8.5c0 2.21 1.3 4.12 3.22 5.12L6 18c0-.5.3-.92.8-1.1l.9 1.1c.2.25.53.35.83.25l.87-.3 1.5 1.7c.25.28.65.3.93.08.28-.22.33-.63.11-.92l-1.27-1.7.57-.8C14.5 16.1 17 14.1 17 11.5 17 7.91 14.09 5 10.5 5h-1z"/></svg>
                        <span style={{ fontWeight: 600, fontSize: 14 }}>企业微信</span>
                        {isWechatReadConfigured ? (
                          <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 3, background: '#D1FAE5', color: '#065F46' }}>已配置</span>
                        ) : (
                          <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 3, background: '#FEF3C7', color: '#92400E' }}>未配置</span>
                        )}
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <button
                          className="btn btn-primary btn-sm"
                          onClick={() => doSync('from-wechat')}
                          disabled={syncLoading || !isWechatReadConfigured}
                          style={{ width: '100%' }}
                        >
                          {syncLoading ? <RefreshCw size={13} className="spin" /> : <Download size={13} />}
                          从企业微信拉取
                        </button>
                        <button
                          className="btn btn-warning btn-sm"
                          onClick={() => doSync('to-wechat')}
                          disabled={syncLoading || !isWechatReadConfigured}
                          style={{ width: '100%' }}
                        >
                          {syncLoading ? <RefreshCw size={13} className="spin" /> : <Upload size={13} />}
                          同步到企业微信
                        </button>
                      </div>
                      <p style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 8 }}>
                        拉取：使用自建应用 Secret 读取企业微信通讯录（同时同步部门结构并关联用户）<br />
                        推送：优先使用通讯录同步 Secret 写入，未填时使用自建应用 Secret
                      </p>
                    </div>

                    {/* 钉钉同步 */}
                    <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 16 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="#1677FF"><circle cx="12" cy="12" r="12" fill="#1677FF"/><path d="M8 12h8M12 8v8" stroke="white" strokeWidth="2" strokeLinecap="round"/></svg>
                        <span style={{ fontWeight: 600, fontSize: 14 }}>钉钉</span>
                        {settings.dingtalk_app_key && settings.dingtalk_app_secret ? (
                          <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 3, background: '#D1FAE5', color: '#065F46' }}>已配置</span>
                        ) : (
                          <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 3, background: '#FEF3C7', color: '#92400E' }}>未配置</span>
                        )}
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <button
                          className="btn btn-primary btn-sm"
                          onClick={() => doSync('from-dingtalk')}
                          disabled={syncLoading || !settings.dingtalk_app_key || !settings.dingtalk_app_secret}
                          style={{ width: '100%' }}
                        >
                          {syncLoading ? <RefreshCw size={13} className="spin" /> : <Download size={13} />}
                          从钉钉拉取
                        </button>
                        <button
                          className="btn btn-warning btn-sm"
                          onClick={() => doSync('to-dingtalk')}
                          disabled={syncLoading || !settings.dingtalk_app_key || !settings.dingtalk_app_secret}
                          style={{ width: '100%' }}
                        >
                          {syncLoading ? <RefreshCw size={13} className="spin" /> : <Upload size={13} />}
                          同步到钉钉
                        </button>
                      </div>
                      <p style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 8 }}>
                        拉取：将钉钉通讯录导入本地账号<br />
                        推送：将本地账号信息同步至钉钉
                      </p>
                    </div>

                    {/* 飞书同步 */}
                    <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 16 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                        <svg width="16" height="16" viewBox="0 0 24 24" fill="#3370FF"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 3c.83 0 1.5.67 1.5 1.5S12.83 8 12 8s-1.5-.67-1.5-1.5S11.17 5 12 5zm-5 5.5c0-1.1.9-2 2-2h6c1.1 0 2 .9 2 2s-.9 2-2 2H9c-1.1 0-2-.9-2-2z"/></svg>
                        <span style={{ fontWeight: 600, fontSize: 14 }}>飞书</span>
                        {settings.feishu_app_id && settings.feishu_app_secret ? (
                          <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 3, background: '#D1FAE5', color: '#065F46' }}>已配置</span>
                        ) : (
                          <span style={{ fontSize: 10, padding: '1px 6px', borderRadius: 3, background: '#FEF3C7', color: '#92400E' }}>未配置</span>
                        )}
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                        <button
                          className="btn btn-primary btn-sm"
                          onClick={() => doSync('from-feishu')}
                          disabled={syncLoading || !settings.feishu_app_id || !settings.feishu_app_secret}
                          style={{ width: '100%' }}
                        >
                          {syncLoading ? <RefreshCw size={13} className="spin" /> : <Download size={13} />}
                          从飞书拉取
                        </button>
                        <button
                          className="btn btn-warning btn-sm"
                          onClick={() => doSync('to-feishu')}
                          disabled={syncLoading || !settings.feishu_app_id || !settings.feishu_app_secret}
                          style={{ width: '100%' }}
                        >
                          {syncLoading ? <RefreshCw size={13} className="spin" /> : <Upload size={13} />}
                          同步到飞书
                        </button>
                      </div>
                      <p style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 8 }}>
                        拉取：将飞书通讯录导入本地账号<br />
                        推送：将本地账号信息同步至飞书
                      </p>
                    </div>
                  </div>

                  {syncResult && (
                    <div style={{ marginTop: 12, padding: '10px 14px', borderRadius: 6, background: syncResult.error ? '#FEE2E2' : '#D1FAE5', color: syncResult.error ? '#991B1B' : '#065F46', fontSize: 13 }}>
                      {syncResult.error ? `同步失败: ${syncResult.error}` : (
                        <>
                          同步完成 — 企业: {syncResult.result?.provider} | 拉取: {syncResult.result?.total_fetched ?? '-'} 人 | 新增: {syncResult.result?.created ?? '-'} | 更新: {syncResult.result?.updated ?? syncResult.result?.pushed ?? '-'} | 未匹配: {syncResult.result?.no_match ?? '-'}{syncResult.result?.departments != null ? ` | 部门: ${syncResult.result.departments}` : ''}{syncResult.result?.deptLinked != null ? ` | 部门关联: ${syncResult.result.deptLinked} 人次` : ''}
                        </>
                      )}
                    </div>
                  )}

                  {/* ── 定时同步配置 ── */}
                  <div style={{ marginTop: 16, padding: 16, border: '1px solid var(--border)', borderRadius: 8 }}>
                    <h4 style={{ fontSize: 14, fontWeight: 600, marginBottom: 12 }}>⏰ 定时同步配置</h4>
                    <p style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 12 }}>设置后系统将按指定时间自动执行同步，Cron 格式：分 时 日 月 周（如 0 2 * * * 表示每天凌晨2点）</p>

                    {/* 企业微信定时 */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12, flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 500, fontSize: 13, minWidth: 80 }}>🟢 企业微信</span>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, cursor: 'pointer' }}>
                        <input type="checkbox" checked={scheduleCfg?.wechat?.enabled || false} onChange={e => setScheduleCfg(prev => ({ ...prev, wechat: { ...prev?.wechat, enabled: e.target.checked } }))} />
                        启用定时
                      </label>
                      <select
                        className="form-input"
                        style={{ width: 140, padding: '4px 8px', fontSize: 12 }}
                        value={scheduleCfg?.wechat?.direction || 'from'}
                        onChange={e => setScheduleCfg(prev => ({ ...prev, wechat: { ...prev?.wechat, direction: e.target.value } }))}
                      >
                        <option value="from">仅拉取（企微→本地）</option>
                        <option value="to">仅推送（本地→企微）</option>
                        <option value="both">双向同步</option>
                      </select>
                      <input
                        className="form-input"
                        style={{ width: 120, padding: '4px 8px', fontSize: 12 }}
                        placeholder="0 2 * * *"
                        value={scheduleCfg?.wechat?.cron || '0 2 * * *'}
                        onChange={e => setScheduleCfg(prev => ({ ...prev, wechat: { ...prev?.wechat, cron: e.target.value } }))}
                      />
                      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Cron 表达式</span>
                    </div>

                    {/* 钉钉定时 */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 500, fontSize: 13, minWidth: 80 }}>🔵 钉钉</span>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, cursor: 'pointer' }}>
                        <input type="checkbox" checked={scheduleCfg?.dingtalk?.enabled || false} onChange={e => setScheduleCfg(prev => ({ ...prev, dingtalk: { ...prev?.dingtalk, enabled: e.target.checked } }))} />
                        启用定时
                      </label>
                      <select
                        className="form-input"
                        style={{ width: 140, padding: '4px 8px', fontSize: 12 }}
                        value={scheduleCfg?.dingtalk?.direction || 'from'}
                        onChange={e => setScheduleCfg(prev => ({ ...prev, dingtalk: { ...prev?.dingtalk, direction: e.target.value } }))}
                      >
                        <option value="from">仅拉取（钉钉→本地）</option>
                        <option value="to">仅推送（本地→钉钉）</option>
                        <option value="both">双向同步</option>
                      </select>
                      <input
                        className="form-input"
                        style={{ width: 120, padding: '4px 8px', fontSize: 12 }}
                        placeholder="0 3 * * *"
                        value={scheduleCfg?.dingtalk?.cron || '0 3 * * *'}
                        onChange={e => setScheduleCfg(prev => ({ ...prev, dingtalk: { ...prev?.dingtalk, cron: e.target.value } }))}
                      />
                      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Cron 表达式</span>
                    </div>

                    {/* 飞书定时 */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 16, flexWrap: 'wrap' }}>
                      <span style={{ fontWeight: 500, fontSize: 13, minWidth: 80 }}>🔷 飞书</span>
                      <label style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 13, cursor: 'pointer' }}>
                        <input type="checkbox" checked={scheduleCfg?.feishu?.enabled || false} onChange={e => setScheduleCfg(prev => ({ ...prev, feishu: { ...prev?.feishu, enabled: e.target.checked } }))} />
                        启用定时
                      </label>
                      <select
                        className="form-input"
                        style={{ width: 140, padding: '4px 8px', fontSize: 12 }}
                        value={scheduleCfg?.feishu?.direction || 'from'}
                        onChange={e => setScheduleCfg(prev => ({ ...prev, feishu: { ...prev?.feishu, direction: e.target.value } }))}
                      >
                        <option value="from">仅拉取（飞书→本地）</option>
                        <option value="to">仅推送（本地→飞书）</option>
                        <option value="both">双向同步</option>
                      </select>
                      <input
                        className="form-input"
                        style={{ width: 120, padding: '4px 8px', fontSize: 12 }}
                        placeholder="0 4 * * *"
                        value={scheduleCfg?.feishu?.cron || '0 4 * * *'}
                        onChange={e => setScheduleCfg(prev => ({ ...prev, feishu: { ...prev?.feishu, cron: e.target.value } }))}
                      />
                      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Cron 表达式</span>
                    </div>

                    <button className="btn btn-primary btn-sm" onClick={saveSchedule}>💾 保存定时配置</button>
                    <p style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>保存后系统将立即按新配置重启定时任务。常用：0 2 * * *（每天凌晨2点）、0 */6 * * *（每6小时）、0 0 * * 0（每周日）</p>
                  </div>
                </div>

              </div>

              <div className="alert alert-info" style={{ marginTop: 20 }}>
                <strong>提示：</strong>部分设置（如密码策略、MFA强制）需要重启服务才能完全生效。
              </div>
            </div>
          )}

          {/* ══════ 界面管理 ══════ */}
          {activeTab === 'appearance' && (
            <div>
              <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 20 }}>界面管理</h2>

              {/* 登录背景样式配置 */}
              <div className="card" style={{ padding: 24, marginBottom: 20 }}>
                <h3 style={{ fontSize: 15, fontWeight: 600, marginBottom: 16, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Palette size={15} color="var(--primary)" />登录页背景样式
                </h3>

                {/* 背景类型选择 */}
                <div style={{ display: 'flex', gap: 12, marginBottom: 20 }}>
                  <label
                    onClick={() => setLoginStyle({ ...loginStyle, bg_type: 'gradient' })}
                    style={{
                      flex: 1, padding: '16px', border: `2px solid ${loginStyle.bg_type === 'gradient' ? 'var(--primary)' : 'var(--border)'}`,
                      borderRadius: 8, cursor: 'pointer', background: loginStyle.bg_type === 'gradient' ? 'var(--primary-light)' : 'transparent',
                      textAlign: 'center'
                    }}
                  >
                    <div style={{ width: '100%', height: 40, borderRadius: 4, background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)', marginBottom: 8 }} />
                    <span style={{ fontSize: 13, fontWeight: loginStyle.bg_type === 'gradient' ? 600 : 400 }}>渐变色背景</span>
                  </label>

                  <label
                    onClick={() => setLoginStyle({ ...loginStyle, bg_type: 'color' })}
                    style={{
                      flex: 1, padding: '16px', border: `2px solid ${loginStyle.bg_type === 'color' ? 'var(--primary)' : 'var(--border)'}`,
                      borderRadius: 8, cursor: 'pointer', background: loginStyle.bg_type === 'color' ? 'var(--primary-light)' : 'transparent',
                      textAlign: 'center'
                    }}
                  >
                    <div style={{ width: '100%', height: 40, borderRadius: 4, background: loginStyle.bg_color, marginBottom: 8 }} />
                    <span style={{ fontSize: 13, fontWeight: loginStyle.bg_type === 'color' ? 600 : 400 }}>纯色背景</span>
                  </label>

                  <label
                    onClick={() => setLoginStyle({ ...loginStyle, bg_type: 'image' })}
                    style={{
                      flex: 1, padding: '16px', border: `2px solid ${loginStyle.bg_type === 'image' ? 'var(--primary)' : 'var(--border)'}`,
                      borderRadius: 8, cursor: 'pointer', background: loginStyle.bg_type === 'image' ? 'var(--primary-light)' : 'transparent',
                      textAlign: 'center'
                    }}
                  >
                    <div style={{ width: '100%', height: 40, borderRadius: 4, background: loginStyle.bg_image ? `url(${loginStyle.bg_image}) center/cover` : 'var(--border)', marginBottom: 8, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                      {!loginStyle.bg_image && <Image size={20} color="var(--text-muted)" />}
                    </div>
                    <span style={{ fontSize: 13, fontWeight: loginStyle.bg_type === 'image' ? 600 : 400 }}>图片背景</span>
                  </label>
                </div>

                {/* 纯色选择器 */}
                {loginStyle.bg_type === 'color' && (
                  <div className="form-group">
                    <label className="form-label">选择背景颜色</label>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                      <input
                        type="color"
                        value={loginStyle.bg_color}
                        onChange={e => setLoginStyle({ ...loginStyle, bg_color: e.target.value })}
                        style={{ width: 50, height: 36, border: '1px solid var(--border)', borderRadius: 4, cursor: 'pointer' }}
                      />
                      <input
                        className="form-input"
                        value={loginStyle.bg_color}
                        onChange={e => setLoginStyle({ ...loginStyle, bg_color: e.target.value })}
                        style={{ width: 120 }}
                        placeholder="#667eea"
                      />
                      <div style={{ display: 'flex', gap: 8 }}>
                        {['#667eea', '#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#1F2937'].map(c => (
                          <div
                            key={c}
                            onClick={() => setLoginStyle({ ...loginStyle, bg_color: c })}
                            style={{ width: 28, height: 28, borderRadius: 4, background: c, cursor: 'pointer', border: loginStyle.bg_color === c ? '2px solid #000' : '1px solid var(--border)' }}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {/* 图片上传 */}
                {loginStyle.bg_type === 'image' && (
                  <div>
                    <div className="form-group">
                      <label className="form-label">背景图片</label>
                      {loginStyle.bg_image ? (
                        <div style={{ position: 'relative', display: 'inline-block' }}>
                          <img src={loginStyle.bg_image} alt="背景预览" style={{ maxWidth: 300, maxHeight: 150, borderRadius: 8, border: '1px solid var(--border)' }} />
                          <button
                            onClick={deleteLoginBgImage}
                            style={{ position: 'absolute', top: -8, right: -8, background: 'var(--danger)', color: '#fff', border: 'none', borderRadius: '50%', width: 24, height: 24, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                          >
                            <Trash size={12} />
                          </button>
                        </div>
                      ) : (
                        <div
                          onClick={() => fileInputRef.current?.click()}
                          style={{ border: '2px dashed var(--border)', borderRadius: 8, padding: '32px', textAlign: 'center', cursor: 'pointer', color: 'var(--text-muted)' }}
                        >
                          <Image size={32} style={{ marginBottom: 8 }} />
                          <p style={{ fontSize: 13 }}>点击上传图片（建议 1920x1080，JPG/PNG，最大 2MB）</p>
                        </div>
                      )}
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept="image/*"
                        onChange={handleImageUpload}
                        style={{ display: 'none' }}
                      />
                    </div>

                    {/* 图片位置 */}
                    {loginStyle.bg_image && (
                      <div className="form-group">
                        <label className="form-label">图片显示位置</label>
                        <div style={{ display: 'flex', gap: 12 }}>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                            <input
                              type="radio"
                              name="bg_image_side"
                              checked={loginStyle.bg_image_side === 'left'}
                              onChange={() => setLoginStyle({ ...loginStyle, bg_image_side: 'left' })}
                            />
                            <span>左侧</span>
                          </label>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                            <input
                              type="radio"
                              name="bg_image_side"
                              checked={loginStyle.bg_image_side === 'right'}
                              onChange={() => setLoginStyle({ ...loginStyle, bg_image_side: 'right' })}
                            />
                            <span>右侧</span>
                          </label>
                        </div>
                        <p style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 4 }}>
                          登录卡片将显示在另一侧，背景为纯白色
                        </p>
                      </div>
                    )}
                  </div>
                )}

                <button className="btn btn-primary" onClick={saveLoginStyle} style={{ marginTop: 16 }}>
                  <Save size={14} /> 保存样式设置
                </button>

                {/* 预览 */}
                <div style={{ marginTop: 24, padding: 16, border: '1px solid var(--border)', borderRadius: 8 }}>
                  <p style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 12 }}>📱 完整预览效果（背景、Logo、表单和展示区都会显示）</p>
                  <div style={{
                    height: 360,
                    borderRadius: 12,
                    overflow: 'hidden',
                    border: '1px solid var(--border)',
                    boxShadow: '0 10px 24px rgba(15,23,42,0.12)',
                    background: loginStyle.bg_type === 'gradient'
                      ? 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)'
                      : loginStyle.bg_type === 'color'
                        ? loginStyle.bg_color
                        : '#ffffff',
                    padding: loginStyle.bg_type === 'image' ? 0 : 28,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center'
                  }}>
                    {loginStyle.bg_type === 'image' && loginStyle.bg_image ? (
                      <div style={{ display: 'flex', width: '100%', height: '100%', background: '#fff' }}>
                        {loginStyle.bg_image_side === 'left' && (
                          <div style={{ flex: 1.35, minWidth: 0, overflow: 'hidden', background: '#e5e7eb' }}>
                            <img src={loginStyle.bg_image} alt="登录背景预览" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                          </div>
                        )}
                        <div style={{ width: 260, padding: '28px 26px', background: '#fff', display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                          <div style={{ textAlign: 'center', marginBottom: 18 }}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 44, height: 44, marginBottom: 8 }}>
                              <BrandLogo size={44} />
                            </div>
                            <div style={{ fontSize: 16, fontWeight: 700, color: '#1f2937' }}>企业 SSO 统一登录</div>
                            <div style={{ fontSize: 11, color: '#6b7280', marginTop: 4 }}>一次登录，畅行所有系统</div>
                          </div>
                          <div style={{ fontSize: 11, color: '#374151', marginBottom: 5 }}>用户名 / 邮箱</div>
                          <div style={{ height: 34, border: '1px solid #d1d5db', borderRadius: 8, background: '#f9fafb', marginBottom: 12, display: 'flex', alignItems: 'center', padding: '0 12px', color: '#9ca3af', fontSize: 12 }}>请输入用户名或邮箱</div>
                          <div style={{ fontSize: 11, color: '#374151', marginBottom: 5 }}>密码</div>
                          <div style={{ height: 34, border: '1px solid #d1d5db', borderRadius: 8, background: '#f9fafb', marginBottom: 14, display: 'flex', alignItems: 'center', padding: '0 12px', color: '#9ca3af', fontSize: 12 }}>请输入密码</div>
                          <div style={{ height: 36, borderRadius: 8, background: '#4f46e5', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 600 }}>登录</div>
                        </div>
                        {loginStyle.bg_image_side === 'right' && (
                          <div style={{ flex: 1.35, minWidth: 0, overflow: 'hidden', background: '#e5e7eb' }}>
                            <img src={loginStyle.bg_image} alt="登录背景预览" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                          </div>
                        )}
                      </div>
                    ) : (
                      <div style={{ width: 300 }}>
                        <div style={{ textAlign: 'center', marginBottom: 18 }}>
                          <div style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 52, height: 52, marginBottom: 8 }}>
                            <BrandLogo size={52} variant="light" />
                          </div>
                          <div style={{ fontSize: 18, fontWeight: 700, color: '#fff' }}>企业 SSO 统一登录</div>
                          <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.82)', marginTop: 4 }}>一次登录，畅行所有系统</div>
                        </div>
                        <div style={{ background: '#fff', borderRadius: 16, padding: 22, boxShadow: '0 14px 28px rgba(0,0,0,0.16)' }}>
                          <div style={{ textAlign: 'center', marginBottom: 14 }}>
                            <BrandLogo size={40} />
                            <div style={{ fontSize: 14, fontWeight: 700, color: '#1f2937', marginTop: 6 }}>企业 SSO 统一登录</div>
                          </div>
                          <div style={{ fontSize: 11, color: '#374151', marginBottom: 5 }}>用户名 / 邮箱</div>
                          <div style={{ height: 32, border: '1px solid #d1d5db', borderRadius: 8, background: '#f9fafb', marginBottom: 10 }} />
                          <div style={{ fontSize: 11, color: '#374151', marginBottom: 5 }}>密码</div>
                          <div style={{ height: 32, border: '1px solid #d1d5db', borderRadius: 8, background: '#f9fafb', marginBottom: 12 }} />
                          <div style={{ height: 34, borderRadius: 8, background: '#4f46e5', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 600 }}>登录</div>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

        </main>
      </div>

      {/* 添加用户 */}
      {showAddUser && (
        <AddUserModal
          onClose={() => setShowAddUser(false)}
          onSuccess={() => {
            setShowAddUser(false)
            fetchUsers(userPage, searchUser, userRoleFilter, userStatusFilter)
            fetchStats()
          }}
        />
      )}

      {/* 编辑模态框 */}
      {editingUser && (
        <EditUserModal
          user={editingUser}
          allUsers={allUsers}
          settings={settings}
          onClose={() => setEditingUser(null)}
          onSave={() => {
            setEditingUser(null)
            fetchUsers(userPage, searchUser, userRoleFilter, userStatusFilter)
            fetchStats()
          }}
        />
      )}

      {editingApp && (
        <EditAppModal
          app={editingApp}
          onClose={() => setEditingApp(null)}
          onSave={() => {
            setEditingApp(null)
            fetchApps()
          }}
        />
      )}
    </div>
  )
}
