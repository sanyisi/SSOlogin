import React, { useEffect } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../hooks/useAuth'

function decodeJwtPayload(token) {
  const payload = token.split('.')[1] || ''
  const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
  return JSON.parse(atob(padded))
}

export default function OAuthCallback() {
  const [params] = useSearchParams()
  const { login } = useAuth()
  const navigate = useNavigate()

  useEffect(() => {
    const handleOAuthCallback = async () => {
      const token = params.get('token')
      const oauthError = params.get('oauth_error')

      if (oauthError) {
        navigate(`/login?oauth_error=${oauthError}`)
        return
      }

      if (token) {
        // 解析 JWT 获取用户信息
        try {
          const payload = decodeJwtPayload(token)
          await login(token, {
            id: payload.sub,
            username: payload.username,
            email: payload.email,
            displayName: payload.displayName,
            role: payload.role
          })
          navigate('/dashboard')
        } catch (e) {
          navigate('/login?oauth_error=token_parse_failed')
        }
      } else {
        navigate('/login?oauth_error=no_token')
      }
    }

    handleOAuthCallback()
  }, [])

  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh' }}>
      <div style={{ textAlign: 'center' }}>
        <div className="spinner spinner-dark" style={{ width: 32, height: 32, margin: '0 auto 12px' }}></div>
        <p style={{ color: 'var(--text-secondary)' }}>正在完成第三方登录...</p>
      </div>
    </div>
  )
}
