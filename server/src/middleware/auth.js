const jwt = require('jsonwebtoken');
const { getDb } = require('../models/db');
const { isTokenBlacklisted } = require('../models/tokenBlacklist');

async function loadUserFromSession(req, res, next) {
  const sessionId = req.cookies?.sso_session;
  const currentSession = req.session;

  if (currentSession?.userId) {
    req.user = {
      sub: currentSession.userId,
      username: currentSession.username,
      role: currentSession.role
    };
    return next();
  }

  if (!sessionId || !req.sessionStore) {
    return res.status(401).json({ error: '未提供认证 Token', code: 'UNAUTHORIZED' });
  }

  req.sessionStore.get(sessionId, async (err, session) => {
    if (err || !session?.userId) {
      return res.status(401).json({ error: '未提供认证 Token', code: 'UNAUTHORIZED' });
    }

    try {
      const db = getDb();
      const user = await db.prepare('SELECT id, username, email, display_name, role, mfa_enabled FROM users WHERE id = ? AND is_active = 1').get(session.userId);
      if (!user) {
        return res.status(401).json({ error: '会话用户不存在', code: 'INVALID_SESSION' });
      }

      req.user = {
        sub: user.id,
        username: user.username,
        email: user.email,
        displayName: user.display_name,
        role: user.role,
        mfaEnabled: !!user.mfa_enabled
      };
      return next();
    } catch (e) {
      return res.status(500).json({ error: '会话校验失败', code: 'SESSION_CHECK_FAILED' });
    }
  });
}

async function authMiddleware(req, res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '') ||
                req.cookies?.sso_token;

  if (!token) {
    return loadUserFromSession(req, res, next);
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'sso-jwt-secret');

    // 检查 token 是否在黑名单中
    const blacklisted = await isTokenBlacklisted(token);
    if (blacklisted) {
      return res.status(401).json({ error: 'Token 已被撤销', code: 'TOKEN_REVOKED' });
    }

    req.user = decoded;
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Token 无效或已过期', code: 'INVALID_TOKEN' });
  }
}

function adminMiddleware(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: '权限不足，需要管理员角色', code: 'FORBIDDEN' });
  }
  next();
}

module.exports = { authMiddleware, adminMiddleware };
