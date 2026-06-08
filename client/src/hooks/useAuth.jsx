import React, { createContext, useContext, useState, useEffect } from 'react'
import axios from 'axios'

const AuthContext = createContext(null)

// ─── Token 管理 ───
const TOKEN_KEY = 'sso_token'
const REFRESH_KEY = 'sso_refresh_token'

function getStoredToken() {
  return localStorage.getItem(TOKEN_KEY)
}

function getStoredRefreshToken() {
  return localStorage.getItem(REFRESH_KEY)
}

function storeTokens(token, refreshToken) {
  if (token) localStorage.setItem(TOKEN_KEY, token)
  if (refreshToken) localStorage.setItem(REFRESH_KEY, refreshToken)
}

function clearTokens() {
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(REFRESH_KEY)
  delete axios.defaults.headers.common['Authorization']
}

function setAuthHeader(token) {
  if (token) {
    axios.defaults.headers.common['Authorization'] = `Bearer ${token}`
  } else {
    delete axios.defaults.headers.common['Authorization']
  }
}

// ─── Axios 拦截器（Token 自动刷新）───
let isRefreshing = false
let failedQueue = []

function processQueue(error, token = null) {
  failedQueue.forEach(({ resolve, reject }) => {
    if (error) {
      reject(error)
    } else {
      resolve(token)
    }
  })
  failedQueue = []
}

// 响应拦截器：401 时自动刷新 token
axios.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config

    // 跳过刷新接口本身的 401、登录接口、session-check
    if (
      !originalRequest ||
      originalRequest.url === '/auth/refresh' ||
      originalRequest.url === '/auth/login' ||
      originalRequest.url === '/auth/session-check' ||
      originalRequest._retry
    ) {
      return Promise.reject(error)
    }

    // 只处理 401 错误
    if (error.response?.status !== 401) {
      return Promise.reject(error)
    }

    // 如果正在刷新，将请求加入队列等待
    if (isRefreshing) {
      return new Promise((resolve, reject) => {
        failedQueue.push({ resolve, reject })
      }).then((token) => {
        originalRequest.headers['Authorization'] = `Bearer ${token}`
        return axios(originalRequest)
      }).catch((err) => {
        return Promise.reject(err)
      })
    }

    originalRequest._retry = true
    isRefreshing = true

    const refreshToken = getStoredRefreshToken()
    if (!refreshToken) {
      isRefreshing = false
      processQueue(error)
      clearTokens()
      // 触发页面刷新，让路由守卫处理跳转
      window.dispatchEvent(new CustomEvent('auth:expired'))
      return Promise.reject(error)
    }

    try {
      const res = await axios.post('/auth/refresh', { refreshToken })
      const { token: newToken, refreshToken: newRefreshToken } = res.data

      storeTokens(newToken, newRefreshToken)
      setAuthHeader(newToken)

      processQueue(null, newToken)

      // 重试原始请求
      originalRequest.headers['Authorization'] = `Bearer ${newToken}`
      return axios(originalRequest)
    } catch (refreshError) {
      processQueue(refreshError)
      clearTokens()
      window.dispatchEvent(new CustomEvent('auth:expired'))
      return Promise.reject(refreshError)
    } finally {
      isRefreshing = false
    }
  }
)

// ─── Auth Provider ───
export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    // 监听 token 过期事件
    const handleExpired = () => {
      setUser(null)
      // 如果不在登录页，跳转到登录页
      if (!window.location.pathname.includes('/login')) {
        window.location.href = '/login'
      }
    }
    window.addEventListener('auth:expired', handleExpired)

    // 统一的 session-check fallback
    const trySessionCheck = () => {
      axios.get('/auth/session-check', { withCredentials: true })
        .then(res => {
          if (res.data.loggedIn) {
            setUser(res.data.user)
          }
        })
        .catch(() => {})
        .finally(() => setLoading(false))
    }

    // 初始化：检查本地 token
    const localToken = getStoredToken()
    if (localToken) {
      setAuthHeader(localToken)
      axios.get('/auth/me').then(res => {
        setUser(res.data)
        setLoading(false)
      }).catch(() => {
        // JWT 失败（过期/无效），清除本地 token 后尝试 SSO session
        clearTokens()
        trySessionCheck()
      })
      return
    }

    // 没有本地 token，直接检查 SSO 全局 session
    trySessionCheck()

    return () => {
      window.removeEventListener('auth:expired', handleExpired)
    }
  }, [])

  const login = async (token, userData, refreshToken) => {
    storeTokens(token, refreshToken)
    setAuthHeader(token)
    try {
      const res = await axios.get('/auth/me')
      setUser(res.data)
      return res.data
    } catch (error) {
      if (userData) {
        setUser(userData)
        return userData
      }
      throw error
    }
  }

  const updateUser = (userData, token) => {
    if (token) {
      storeTokens(token)
      setAuthHeader(token)
    }
    setUser(userData)
  }

  const logout = async () => {
    const refreshToken = getStoredRefreshToken()
    try {
      await axios.post('/auth/logout', { refreshToken }, { withCredentials: true })
    } catch {}
    clearTokens()
    setUser(null)
  }

  return (
    <AuthContext.Provider value={{ user, login, logout, loading, updateUser }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
