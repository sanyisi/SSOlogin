import React, { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import axios from 'axios'
import { useAuth } from '../hooks/useAuth'

export default function WechatWorkCallback() {
  const [searchParams] = useSearchParams()
  const [status, setStatus] = useState('处理中...')
  const { login } = useAuth()

  useEffect(() => {
    const code = searchParams.get('code')
    const error = searchParams.get('error')

    if (error) {
      setStatus('授权失败，请重试')
      setTimeout(() => window.close(), 3000)
      return
    }

    if (!code) {
      setStatus('未收到授权码，登录失败')
      setTimeout(() => window.close(), 3000)
      return
    }

    // 将 code 发给后端，换取 JWT token
    axios.get(`/auth/oauth-callback?code=${code}&provider=wechat-work`)
      .then(async res => {
        if (res.data.token) {
          await login(res.data.token, res.data.user, res.data.refreshToken)
          setStatus('登录成功！即将跳转...')
          if (window.opener) {
            window.opener.location.reload()
            window.close()
            return
          }
          window.location.href = '/dashboard'
        } else {
          throw new Error('未返回 token')
        }
      })
      .catch(err => {
        console.error('[WechatWorkCallback]', err)
        setStatus('登录失败，请重试')
        setTimeout(() => window.close(), 3000)
      })
  }, [])

  return (
    <div style={{
      minHeight: '100vh',
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      background: '#f0f2f5',
      margin: 0
    }}>
      <div style={{
        background: 'white',
        borderRadius: 16,
        padding: '40px 48px',
        textAlign: 'center',
        boxShadow: '0 8px 24px rgba(0,0,0,0.1)'
      }}>
        <div style={{ marginBottom: 16 }}>
          <svg width="48" height="48" viewBox="0 0 24 24" fill="#07C160">
            <path d="M4.5 4.5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h15a1 1 0 0 0 1-1v-13a1 1 0 0 0-1-1h-15zm6.75 4.125c-.621 0-1.125.504-1.125 1.125v4.125h2.25c.621 0 1.125.504 1.125 1.125s-.504 1.125-1.125 1.125H8.625c-.621 0-1.125-.504-1.125-1.125V9.75c0-.621.504-1.125 1.125-1.125h2.625zm2.25 0H15c.621 0 1.125.504 1.125 1.125v2.625h1.125c.621 0 1.125.504 1.125 1.125s-.504 1.125-1.125 1.125H15c-.621 0-1.125-.504-1.125-1.125v-4.875c0-.621.504-1.125 1.125-1.125z"/>
          </svg>
        </div>
        <h2 style={{ margin: '0 0 12px', color: '#1f2937', fontSize: 20 }}>企业微信登录处理中</h2>
        <p style={{ margin: 0, color: '#6b7280', fontSize: 14 }}>{status}</p>
      </div>
    </div>
  )
}
