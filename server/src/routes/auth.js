const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const { getDb, hasUserSetPassword } = require('../models/db');
const { ensureSettingsTable, getSetting, getServerUrl, getClientUrl } = require('../models/settings');
const { safeRedis, getRedisClient, isRedisEnabled } = require('../models/redis');
const { logAudit, getAuditContext, ACTIONS } = require('../models/audit');
const { sendPasswordResetMail, sendSecurityNoticeMail, sendEmailVerificationCodeMail } = require('../models/mailer');
const { getClientIp } = require('../models/requestIp');
const { blacklistToken, blacklistAllUserTokens } = require('../models/tokenBlacklist');
const { enforceRateLimit, setRateLimitHeaders, sendRateLimitError } = require('../models/rateLimit');

const router = express.Router();

// Token 配置
const ACCESS_TOKEN_EXPIRES = process.env.JWT_EXPIRES_IN || '1h';
const REFRESH_TOKEN_EXPIRES_DAYS = parseInt(process.env.REFRESH_TOKEN_EXPIRES_DAYS || '30', 10);

// ─── Redis 限流（替代 express-rate-limit）───
const RATE_LIMIT_MAX = parseInt(process.env.LOGIN_RATE_LIMIT_MAX || '20', 10);
const RATE_LIMIT_WINDOW = parseInt(process.env.LOGIN_RATE_LIMIT_WINDOW || '900', 10); // 15分钟
const MAIL_RATE_LIMIT_WINDOW = parseInt(process.env.MAIL_RATE_LIMIT_WINDOW || '300', 10); // 5分钟
const MAIL_RATE_LIMIT_MAX = parseInt(process.env.MAIL_RATE_LIMIT_MAX || '1', 10);
const MAIL_IP_RATE_LIMIT_MAX = parseInt(process.env.MAIL_IP_RATE_LIMIT_MAX || '10', 10);

async function redisRateLimit(req, res, next) {
  const redis = getRedisClient();
  if (!redis) return next(); // 无 Redis 时跳过限流

  const ip = getClientIp(req);
  const key = `ratelimit:login:${ip}`;

  try {
    const current = await redis.incr(key);
    if (current === 1) {
      await redis.expire(key, RATE_LIMIT_WINDOW);
    }

    const ttl = await redis.ttl(key);

    // 设置限流响应头
    res.set('X-RateLimit-Limit', String(RATE_LIMIT_MAX));
    res.set('X-RateLimit-Remaining', String(Math.max(0, RATE_LIMIT_MAX - current)));
    res.set('X-RateLimit-Reset', String(Math.floor(Date.now() / 1000) + ttl));

    if (current > RATE_LIMIT_MAX) {
      res.set('Retry-After', String(ttl));
      return res.status(429).json({
        error: `登录尝试次数过多，请 ${ttl} 秒后重试`,
        code: 'TOO_MANY_REQUESTS',
        retryAfter: ttl
      });
    }

    next();
  } catch (err) {
    console.warn('[RateLimit] Redis error, skipping:', err.message);
    next(); // Redis 错误时不阻塞请求
  }
}

function getRequestIp(req) {
  return getClientIp(req);
}

function getLoginPolicy() {
  return {
    max: parseInt(process.env.LOGIN_FAIL_MAX || '5', 10),
    windowSeconds: parseInt(process.env.LOGIN_FAIL_WINDOW_SECONDS || '300', 10),
    lockSeconds: parseInt(process.env.LOGIN_LOCK_SECONDS || '300', 10)
  };
}

function normalizeLoginKey(value) {
  return String(value || 'unknown').toLowerCase().replace(/[^a-z0-9_.:@-]/gi, '_').slice(0, 120);
}

async function checkRedisLoginLock(req, username) {
  const policy = getLoginPolicy();
  const ip = normalizeLoginKey(getRequestIp(req));
  const user = normalizeLoginKey(username);
  return safeRedis(async (redis) => {
    const keys = [`login:lock:ip:${ip}`, `login:lock:user:${user}`];
    for (const key of keys) {
      const ttl = await redis.ttl(key);
      if (ttl > 0) {
        return { locked: true, retryAfter: ttl };
      }
    }
    return { locked: false, retryAfter: 0, policy };
  }, { locked: false, retryAfter: 0, policy });
}

async function recordRedisLoginFailure(req, username) {
  const policy = getLoginPolicy();
  const ip = normalizeLoginKey(getRequestIp(req));
  const user = normalizeLoginKey(username);
  await safeRedis(async (redis) => {
    const targets = [
      { countKey: `login:fail:ip:${ip}`, lockKey: `login:lock:ip:${ip}` },
      { countKey: `login:fail:user:${user}`, lockKey: `login:lock:user:${user}` }
    ];
    for (const target of targets) {
      const count = await redis.incr(target.countKey);
      if (count === 1) await redis.expire(target.countKey, policy.windowSeconds);
      if (count >= policy.max) {
        await redis.set(target.lockKey, '1', 'EX', policy.lockSeconds);
        await redis.del(target.countKey);
      }
    }
  });
}

async function clearRedisLoginFailure(req, username) {
  const ip = normalizeLoginKey(getRequestIp(req));
  const user = normalizeLoginKey(username);
  await safeRedis(async (redis) => {
    await redis.del(`login:fail:ip:${ip}`, `login:fail:user:${user}`, `login:lock:user:${user}`);
  });
}

function createToken(user) {
  return jwt.sign(
    {
      sub: user.id,
      username: user.username,
      email: user.email,
      displayName: user.display_name,
      role: user.role,
      mfaEnabled: !!user.mfa_enabled,
      type: 'access'
    },
    process.env.JWT_SECRET || 'sso-jwt-secret',
    { expiresIn: ACCESS_TOKEN_EXPIRES }
  );
}

function isValidEmail(email) {
  return /^([A-Za-z0-9_.\-\u4e00-\u9fa5])+@([A-Za-z0-9_.-])+\.([A-Za-z]{2,8})$/.test(String(email || '').trim());
}

function normalizePhone(phone) {
  const digits = String(phone || '').trim().replace(/\D/g, '');
  if (digits.length === 13 && digits.startsWith('86')) return digits.slice(2);
  return digits.slice(0, 30);
}

function isValidPhone(phone) {
  const value = normalizePhone(phone);
  return !value || /^1[3-9]\d{9}$/.test(value);
}

function isThirdPartyManagedUser(user) {
  const source = String(user?.source || '').trim().toLowerCase();
  return !!source && source !== 'local';
}

async function hasThirdPartyManagedBinding(db, user) {
  if (isThirdPartyManagedUser(user)) return true;
  if (user?.wechat_userid || user?.dingtalk_userid) return true;
  if (!user?.id) return false;
  try {
    const row = await db.prepare('SELECT COUNT(*) as count FROM oauth_connections WHERE user_id = ?').get(user.id);
    return Number(row?.count || 0) > 0;
  } catch (e) {
    console.warn('[Auth] 检查第三方绑定失败:', e.message);
    return false;
  }
}

function isSameContactValue(a, b) {
  return String(a || '').trim() === String(b || '').trim();
}

async function getContactEditPolicy(db) {
  await ensureSettingsTable(db);
  const allowContactEdit = await getSetting(db, 'allow_profile_contact_edit');
  const allowEdit = allowContactEdit !== '0';
  return {
    allowEmailEdit: allowEdit,
    allowPhoneEdit: allowEdit
  };
}

async function enforceContactEditPolicy(db, user, { email, phone }) {
  if (!await hasThirdPartyManagedBinding(db, user)) return null;
  const policy = await getContactEditPolicy(db);

  if (email !== undefined && !policy.allowEmailEdit && !isSameContactValue(String(user.email || '').toLowerCase(), String(email || '').toLowerCase())) {
    return { status: 403, error: '当前账号由第三方同步管理，不允许修改邮箱', code: 'EMAIL_EDIT_DISABLED' };
  }
  if (phone !== undefined && !policy.allowPhoneEdit && !isSameContactValue(normalizePhone(user.phone), normalizePhone(phone))) {
    return { status: 403, error: '当前账号由第三方同步管理，不允许修改手机号', code: 'PHONE_EDIT_DISABLED' };
  }

  return null;
}

async function enforceMailSendLimit(req, res, { type, identity, userId }) {
  const ip = getRequestIp(req);
  const identityInfo = await enforceRateLimit({
    namespace: `mail:${type}:identity`,
    keyParts: [identity || userId || ip],
    limit: MAIL_RATE_LIMIT_MAX,
    windowSeconds: MAIL_RATE_LIMIT_WINDOW
  });
  const ipInfo = await enforceRateLimit({
    namespace: `mail:${type}:ip`,
    keyParts: [ip],
    limit: MAIL_IP_RATE_LIMIT_MAX,
    windowSeconds: MAIL_RATE_LIMIT_WINDOW
  });
  setRateLimitHeaders(res, identityInfo);
  return { identityInfo, ipInfo };
}

function generateEmailCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

function buildRegisterEmailVerificationUserId(email) {
  return `register:${hashToken(String(email || '').trim().toLowerCase()).slice(0, 27)}`;
}

function parseDbDateValue(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  const raw = String(value).trim();
  if (!raw) return null;

  let date;
  if (/[zZ]$/.test(raw) || /[+-]\d{2}:?\d{2}$/.test(raw)) {
    date = new Date(raw);
  } else if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw)) {
    date = new Date(raw.replace(' ', 'T'));
  } else {
    date = new Date(raw);
  }
  return Number.isNaN(date.getTime()) ? null : date;
}

function isEmailCodeExpired(row) {
  const expiresAt = parseDbDateValue(row?.expires_at);
  return !expiresAt || expiresAt.getTime() <= Date.now();
}

async function getLatestEmailCodeRow(db, userId, email) {
  return db.prepare(`
    SELECT * FROM email_verification_codes
    WHERE user_id = ? AND email = ? AND used = 0
    ORDER BY created_at DESC LIMIT 1
  `).get(userId, email);
}

async function getAuthUser(req) {
  const token = req.headers.authorization?.replace('Bearer ', '');

  // 优先尝试 JWT Bearer token
  if (token) {
    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET || 'sso-jwt-secret');
      const db = getDb();
      const user = await db.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').get(decoded.sub);
      if (!user) {
        const err = new Error('用户不存在或已禁用');
        err.status = 404;
        err.code = 'USER_NOT_FOUND';
        throw err;
      }
      return { user, token };
    } catch (e) {
      if (e.status) throw e;
      // JWT 无效，继续尝试 SSO session
    }
  }

  // fallback：尝试 SSO session cookie
  const sessionId = req.cookies?.sso_session;
  if (sessionId) {
    const db = getDb();
    return new Promise((resolve, reject) => {
      req.sessionStore.get(sessionId, async (err, session) => {
        if (err || !session || !session.userId) {
          const e = new Error('未登录');
          e.status = 401;
          e.code = 'UNAUTHORIZED';
          return reject(e);
        }
        try {
          const user = await db.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').get(session.userId);
          if (!user) {
            const e = new Error('用户不存在或已禁用');
            e.status = 404;
            e.code = 'USER_NOT_FOUND';
            return reject(e);
          }
          resolve({ user, token: null });
        } catch (dbErr) {
          const e = new Error('数据库查询失败');
          e.status = 500;
          e.code = 'DB_ERROR';
          reject(e);
        }
      });
    });
  }

  const err = new Error('未登录');
  err.status = 401;
  err.code = 'UNAUTHORIZED';
  throw err;
}

function handleAuthError(res, err) {
  return res.status(err.status || 401).json({ error: err.message || '未登录', code: err.code || 'UNAUTHORIZED' });
}

async function getUserOauthConnections(db, userId) {
  const rows = await db.prepare('SELECT provider, provider_id, profile_data, created_at FROM oauth_connections WHERE user_id = ? ORDER BY created_at ASC').all(userId);
  return (rows || []).map(row => {
    let profile = null;
    try {
      profile = row.profile_data ? JSON.parse(row.profile_data) : null;
    } catch {
      profile = null;
    }
    return {
      provider: row.provider,
      providerId: row.provider_id,
      createdAt: row.created_at,
      profile
    };
  });
}

function getThirdPartyAccounts(user, connections = []) {
  const list = [];
  const pushAccount = (provider, providerId, profile = null) => {
    if (!providerId) return;
    if (list.some(item => item.provider === provider && item.providerId === providerId)) return;
    list.push({ provider, providerId, profile });
  };

  pushAccount('wechat', user.wechat_userid, user.wechat_profile_data ? safeJsonParse(user.wechat_profile_data) : null);
  pushAccount('dingtalk', user.dingtalk_userid, null);

  for (const connection of connections) {
    pushAccount(connection.provider, connection.providerId, connection.profile);
  }

  return list;
}

function safeJsonParse(value) {
  try {
    return value ? JSON.parse(value) : null;
  } catch {
    return null;
  }
}

function buildUserPayload(user, options = {}) {
  const thirdPartyAccounts = Array.isArray(options.thirdPartyAccounts) ? options.thirdPartyAccounts : [];
  return {
    id: user.id,
    username: user.username,
    email: user.email,
    phone: user.phone,
    displayName: user.display_name,
    avatar: user.avatar,
    role: user.role,
    department: user.department,
    jobTitle: user.job_title,
    employeeId: user.employee_id,
    wechatUserid: user.wechat_userid,
    dingtalkUserid: user.dingtalk_userid,
    source: user.source,
    thirdPartyAccounts,
    createdAt: user.created_at,
    updatedAt: user.updated_at,
    mfaEnabled: !!user.mfa_enabled,
    lastLogin: user.last_login,
    emailManual: !!user.email_manual,
    phoneManual: !!user.phone_manual,
    passwordSet: hasUserSetPassword(user),
    managerId: user.manager_id || null,
    managerUsername: user.manager_username || null,
    managerDisplayName: user.manager_display_name || null
  };
}

async function updateSessionUser(req, user) {
  if (!req.session) return;
  req.session.userId = user.id;
  req.session.username = user.username;
  req.session.role = user.role;
}

// 生成 refresh token（随机字符串，存储在 Redis 或内存中）
function generateRefreshToken() {
  return crypto.randomBytes(40).toString('hex');
}

function generatePasswordResetToken() {
  return crypto.randomBytes(32).toString('hex');
}

function generatePasswordResetNonce() {
  return crypto.randomBytes(32).toString('hex');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function getDateAfterMinutes(minutes) {
  return new Date(Date.now() + minutes * 60 * 1000);
}

function formatDateForDb(db, date) {
  if (db.type !== 'mysql') return date.toISOString();
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// 存储 refresh token 到 Redis
async function storeRefreshToken(userId, refreshToken, ip, userAgent) {
  const key = `refresh:${refreshToken}`;
  const data = JSON.stringify({
    userId,
    ip: ip || 'unknown',
    userAgent: userAgent || 'unknown',
    createdAt: Date.now()
  });
  const ttlSeconds = REFRESH_TOKEN_EXPIRES_DAYS * 24 * 60 * 60;

  await safeRedis(async (redis) => {
    await redis.set(key, data, 'EX', ttlSeconds);
    // 同时维护用户的 refresh token 列表（用于撤销所有 token）
    await redis.sadd(`user_refresh_tokens:${userId}`, refreshToken);
  });
}

// 验证 refresh token
async function verifyRefreshToken(refreshToken) {
  const key = `refresh:${refreshToken}`;
  return safeRedis(async (redis) => {
    const data = await redis.get(key);
    if (!data) return null;
    try {
      return JSON.parse(data);
    } catch {
      return null;
    }
  }, null);
}

// 撤销单个 refresh token
async function revokeRefreshToken(refreshToken) {
  const key = `refresh:${refreshToken}`;
  await safeRedis(async (redis) => {
    const data = await redis.get(key);
    if (data) {
      try {
        const parsed = JSON.parse(data);
        await redis.srem(`user_refresh_tokens:${parsed.userId}`, refreshToken);
      } catch {}
    }
    await redis.del(key);
  });
}

// 撤销用户所有 refresh token
async function revokeAllUserRefreshTokens(userId) {
  await safeRedis(async (redis) => {
    const tokens = await redis.smembers(`user_refresh_tokens:${userId}`);
    if (tokens && tokens.length > 0) {
      const pipeline = redis.pipeline();
      for (const token of tokens) {
        pipeline.del(`refresh:${token}`);
      }
      pipeline.del(`user_refresh_tokens:${userId}`);
      await pipeline.exec();
    }
  });
}

async function isAllowedRedirectUrl(db, redirectUrl) {
  if (!redirectUrl || typeof redirectUrl !== 'string') return false;
  let target;
  try {
    target = new URL(redirectUrl);
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(target.protocol)) return false;

  const clientUrl = await getClientUrl(db);
  const serverUrl = await getServerUrl(db);
  const allowedOrigins = new Set();

  try { allowedOrigins.add(new URL(clientUrl).origin); } catch {}
  try { allowedOrigins.add(new URL(serverUrl).origin); } catch {}

  const apps = await db.prepare('SELECT acs_url, entity_id FROM sso_apps WHERE is_active = 1').all();
  for (const app of apps) {
    try { if (app.acs_url) allowedOrigins.add(new URL(app.acs_url).origin); } catch {}
    try { if (app.entity_id) allowedOrigins.add(new URL(app.entity_id).origin); } catch {}
  }

  return allowedOrigins.has(target.origin);
}

async function logLogin(db, data) {
  try {
    await db.prepare(`
      INSERT INTO login_logs (id, user_id, username, ip, user_agent, login_type, status, app_id, error_msg)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      uuidv4(),
      data.userId || null,
      data.username || null,
      data.ip || 'unknown',
      data.userAgent || 'unknown',
      data.loginType || 'password',
      data.status || 'success',
      data.appId || null,
      data.errorMsg || null
    );
  } catch (e) {
    console.error('记录日志失败:', e.message);
  }
}

function buildSsoCookieOptions(req, maxAge) {
  const options = {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: process.env.NODE_ENV === 'production' ? 'None' : 'Lax',
    maxAge,
    path: '/'
  };

  const host = req.hostname;
  if (process.env.NODE_ENV === 'production' && host && !['localhost', '127.0.0.1'].includes(host)) {
    options.domain = host;
  }

  return options;
}

// 账号密码登录
router.post('/login', redisRateLimit, async (req, res) => {
  const { username, password, mfaCode } = req.body;
  const db = getDb();
  await ensureSettingsTable(db);

  if (!username || !password) {
    return res.status(400).json({ error: '用户名和密码不能为空', code: 'MISSING_FIELDS' });
  }

  const lockState = await checkRedisLoginLock(req, username);
  if (lockState.locked) {
    res.setHeader('Retry-After', String(lockState.retryAfter));
    return res.status(429).json({
      error: `登录失败次数过多，请 ${lockState.retryAfter} 秒后重试`,
      code: 'LOGIN_LOCKED',
      retryAfter: lockState.retryAfter
    });
  }

  const user = await db.prepare(
    'SELECT * FROM users WHERE (username = ? OR email = ?) AND is_active = 1'
  ).get(username, username);

  if (!user) {
    await logLogin(db, {
      username, ip: getRequestIp(req), userAgent: req.get('user-agent'),
      loginType: 'password', status: 'failed', errorMsg: '用户不存在'
    });
    await recordRedisLoginFailure(req, username);
    return res.status(401).json({ error: '用户名或密码错误', code: 'INVALID_CREDENTIALS' });
  }

  if (!hasUserSetPassword(user)) {
    await logLogin(db, {
      userId: user.id,
      username: String(username).trim(),
      ip: getRequestIp(req),
      userAgent: req.get('user-agent'),
      loginType: 'password',
      status: 'failed',
      errorMsg: '本地密码未设置'
    });
    await recordRedisLoginFailure(req, username);
    return res.status(401).json({ error: '用户名或密码错误', code: 'INVALID_CREDENTIALS' });
  }

  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) {
    await logLogin(db, {
      userId: user.id, username: String(username).trim(), ip: getRequestIp(req),
      userAgent: req.get('user-agent'), loginType: 'password',
      status: 'failed', errorMsg: '密码错误'
    });
    await recordRedisLoginFailure(req, username);
    return res.status(401).json({ error: '用户名或密码错误', code: 'INVALID_CREDENTIALS' });
  }

  // MFA 验证
  if (user.mfa_enabled && user.totp_verified) {
    if (!mfaCode) {
      // 标记待 MFA 验证的用户，供 /mfa/verify 使用
      req.session.pendingMfaUserId = user.id;
      return res.status(200).json({
        requireMfa: true,
        userId: user.id,
        message: '请输入 MFA 验证码'
      });
    }

    const speakeasy = require('speakeasy');
    const verified = speakeasy.totp.verify({
      secret: user.mfa_secret,
      encoding: 'base32',
      token: mfaCode,
      window: 2
    });

    if (!verified) {
      await logLogin(db, {
        userId: user.id, username: user.username, ip: getRequestIp(req),
        userAgent: req.get('user-agent'), loginType: 'password',
        status: 'failed', errorMsg: 'MFA 验证码错误'
      });
      await recordRedisLoginFailure(req, username);
      return res.status(401).json({ error: 'MFA 验证码错误或已过期', code: 'INVALID_MFA' });
    }
  }

  // 更新最后登录时间
  await db.prepare('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?').run(user.id);

  // 设置 session
  req.session.userId = user.id;
  req.session.username = user.username;
  req.session.role = user.role;

  // 设置跨域可读的 SSO session cookie（用于真正 SSO）
  res.cookie('sso_session', req.session.id, buildSsoCookieOptions(req, 7 * 24 * 60 * 60 * 1000));

  const token = createToken(user);
  const refreshToken = generateRefreshToken();
  await storeRefreshToken(user.id, refreshToken, getRequestIp(req), req.get('user-agent'));

  await clearRedisLoginFailure(req, username);

  await logLogin(db, {
    userId: user.id, username: user.username, ip: getRequestIp(req),
    userAgent: req.get('user-agent'), loginType: 'password', status: 'success'
  });

  // 审计日志
  await logAudit({
    ...getAuditContext(req),
    userId: user.id,
    username: user.display_name,
    action: ACTIONS.LOGIN,
    resourceType: 'auth',
    resourceId: user.id,
    details: { method: 'password' }
  });

  const now = new Date().toISOString();
  res.json({
    success: true,
    token,
    refreshToken,
    expiresIn: ACCESS_TOKEN_EXPIRES,
    user: buildUserPayload({ ...user, last_login: now })
  });
});

// 简单的重定向登录（供测试 SP 使用）
router.get('/login', async (req, res) => {
  const { redirect: redirectUrl, provider } = req.query;
  const { username, password } = req.query;

  const db = getDb();
  await ensureSettingsTable(db);
  const clientUrl = await getClientUrl(db);

  if (!redirectUrl) {
    return res.status(400).json({ error: '缺少 redirect 参数' });
  }
  if (!await isAllowedRedirectUrl(db, redirectUrl)) {
    return res.status(400).json({ error: '非法 redirect 地址', code: 'INVALID_REDIRECT' });
  }

  // 如果没有提供用户名密码，显示登录表单（作为备用）
  if (!username || !password) {
    return res.redirect(`${clientUrl}/login${redirectUrl ? `?redirect=${encodeURIComponent(redirectUrl)}` : ''}`);
  }

  const user = await db.prepare(
    'SELECT * FROM users WHERE (username = ? OR email = ?) AND is_active = 1'
  ).get(username, username);

  if (!user || !hasUserSetPassword(user)) {
    const errorUrl = `${redirectUrl}${redirectUrl.includes('?') ? '&' : '?'}error=invalid_credentials`;
    return res.redirect(errorUrl);
  }

  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) {
    const errorUrl = `${redirectUrl}${redirectUrl.includes('?') ? '&' : '?'}error=invalid_credentials`;
    return res.redirect(errorUrl);
  }

  // 检查是否启用了 MFA
  if (user.mfa_enabled && user.totp_verified) {
    // MFA 用户不支持这种简单登录方式，重定向到登录页面
    return res.redirect(`${clientUrl}/login?mfa=true&redirect=${encodeURIComponent(redirectUrl)}`);
  }

  const token = createToken(user);
  await db.prepare('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?').run(user.id);

  await logLogin(db, {
    userId: user.id, username: user.username, ip: getRequestIp(req),
    userAgent: req.get('user-agent'), loginType: 'simple_redirect', status: 'success'
  });

  // 重定向到 SP，带上 token
  const tokenUrl = `${redirectUrl}${redirectUrl.includes('?') ? '&' : '?'}token=${token}&provider=${provider || 'simple'}`;
  res.redirect(tokenUrl);
});

// MFA 单独验证（已知 userId 的情况）
// 安全要求：必须先通过密码认证，userId 从 session 获取
router.post('/mfa/verify', redisRateLimit, async (req, res) => {
  const { mfaCode } = req.body;
  const db = getDb();
  const speakeasy = require('speakeasy');

  // 从 session 获取待验证 MFA 的用户 ID（在密码认证成功后设置）
  const userId = req.session?.pendingMfaUserId;
  if (!userId) {
    return res.status(403).json({ error: '请先完成密码认证', code: 'MFA_NOT_ALLOWED' });
  }

  if (!mfaCode) {
    return res.status(400).json({ error: '参数缺失', code: 'MISSING_FIELDS' });
  }

  const user = await db.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').get(userId);
  if (!user || !user.mfa_enabled) {
    return res.status(404).json({ error: '用户不存在或未启用 MFA', code: 'USER_NOT_FOUND' });
  }

  const verified = speakeasy.totp.verify({
    secret: user.mfa_secret,
    encoding: 'base32',
    token: mfaCode,
    window: 2
  });

  if (!verified) {
    return res.status(401).json({ error: 'MFA 验证码错误', code: 'INVALID_MFA' });
  }

  await db.prepare('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?').run(user.id);
  req.session.userId = user.id;
  req.session.username = user.username;
  req.session.role = user.role;
  // 清除 pendingMfaUserId
  delete req.session.pendingMfaUserId;

  const token = createToken(user);
  const now = new Date().toISOString();
  res.json({
    success: true,
    token,
    user: buildUserPayload(user)
  });
});

// 请求密码找回邮件
router.post('/forgot-password', redisRateLimit, async (req, res) => {
  const { email } = req.body;
  const targetEmail = String(email || '').trim().toLowerCase();
  const db = getDb();
  await ensureSettingsTable(db);

  if (!targetEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(targetEmail)) {
    return res.status(400).json({ error: '请输入有效的邮箱地址', code: 'INVALID_EMAIL' });
  }

  try {
    await enforceMailSendLimit(req, res, { type: 'password-reset', identity: targetEmail });
  } catch (e) {
    if (e.status === 429) {
      return sendRateLimitError(res, e, `密码重置邮件发送过于频繁，请 ${e.retryAfter} 秒后再试`);
    }
    console.error('[ForgotPasswordRateLimit]', e.message);
    return res.status(500).json({ error: '邮件发送频率校验失败，请稍后重试', code: 'MAIL_RATE_LIMIT_FAILED' });
  }

  const safeMessage = '如果该邮箱存在，密码重置邮件已发送，请在 30 分钟内完成操作';
  const user = await db.prepare('SELECT id, username, email, display_name FROM users WHERE email = ? AND is_active = 1').get(targetEmail);
  if (!user) {
    await logAudit({
      action: ACTIONS.PASSWORD_RESET_REQUEST,
      resourceType: 'auth',
      details: { email: targetEmail, exists: false },
      ip: getRequestIp(req),
      userAgent: req.get('user-agent'),
      status: 'success'
    });
    return res.json({ success: true, message: safeMessage });
  }

  try {
    const token = generatePasswordResetToken();
    const tokenHash = hashToken(token);
    const expiresAt = formatDateForDb(db, getDateAfterMinutes(30));
    await db.prepare('UPDATE password_reset_tokens SET used = 1, used_at = CURRENT_TIMESTAMP WHERE user_id = ? AND used = 0').run(user.id);
    await db.prepare('INSERT INTO password_reset_tokens (id, user_id, token_hash, ip, user_agent, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(uuidv4(), user.id, tokenHash, getRequestIp(req), req.get('user-agent') || 'unknown', expiresAt);
    await sendPasswordResetMail(user, token);

    await logAudit({
      action: ACTIONS.PASSWORD_RESET_REQUEST,
      resourceType: 'auth',
      resourceId: user.id,
      details: { email: targetEmail, exists: true },
      ip: getRequestIp(req),
      userAgent: req.get('user-agent')
    });

    res.json({ success: true, message: safeMessage });
  } catch (e) {
    console.error('[ForgotPassword]', e.message);
    res.status(500).json({ error: e.message || '密码重置邮件发送失败', code: 'MAIL_SEND_FAILED' });
  }
});

// 校验密码重置链接：仅做有效性检查，不在打开页面时消耗链接，避免被邮箱客户端预取误伤
router.post('/reset-password/consume-link', redisRateLimit, async (req, res) => {
  const { token } = req.body;
  const resetToken = String(token || '').trim();
  const db = getDb();
  await ensureSettingsTable(db);

  if (!resetToken) {
    return res.status(400).json({ error: '缺少重置令牌', code: 'MISSING_TOKEN' });
  }

  try {
    const tokenHash = hashToken(resetToken);
    const row = await db.prepare(`
      SELECT *
      FROM password_reset_tokens
      WHERE BINARY token_hash = BINARY ? AND used = 0 AND expires_at > CURRENT_TIMESTAMP
    `).get(tokenHash);

    if (!row) {
      return res.status(400).json({ error: '重置链接无效或已过期', code: 'INVALID_RESET_TOKEN' });
    }

    const user = await db.prepare('SELECT id, username, email, display_name FROM users WHERE BINARY id = BINARY ? AND is_active = 1').get(row.user_id);
    if (!user) {
      return res.status(400).json({ error: '重置链接无效或已过期', code: 'INVALID_RESET_TOKEN' });
    }

    res.json({
      success: true,
      user: {
        username: user.username,
        email: user.email,
        displayName: user.display_name
      }
    });
  } catch (e) {
    console.error('[ResetPasswordConsumeLink]', e.message);
    res.status(500).json({ error: '重置链接校验失败，请稍后重试', code: 'RESET_LINK_CHECK_FAILED' });
  }
});

// 重置密码
router.post('/reset-password', redisRateLimit, async (req, res) => {
  const { token, password } = req.body;
  const resetToken = String(token || '').trim();
  const newPassword = String(password || '');
  const db = getDb();
  await ensureSettingsTable(db);

  if (!resetToken) {
    return res.status(400).json({ error: '缺少重置令牌', code: 'MISSING_TOKEN' });
  }
  if (newPassword.length < 8) {
    return res.status(400).json({ error: '新密码至少 8 位', code: 'WEAK_PASSWORD' });
  }

  try {
    const tokenHash = hashToken(resetToken);
    const row = await db.prepare(`
      SELECT *
      FROM password_reset_tokens
      WHERE BINARY token_hash = BINARY ?
        AND used = 0
        AND expires_at > CURRENT_TIMESTAMP
    `).get(tokenHash);

    if (!row) {
      return res.status(400).json({ error: '重置链接无效、已使用或已过期', code: 'INVALID_RESET_TOKEN' });
    }

    const userRow = await db.prepare('SELECT id, username, email, display_name FROM users WHERE BINARY id = BINARY ? AND is_active = 1').get(row.user_id);
    if (!userRow) {
      return res.status(400).json({ error: '重置链接无效或已过期', code: 'INVALID_RESET_TOKEN' });
    }

    const hash = await bcrypt.hash(newPassword, 12);
    await db.transaction(async (txDb) => {
      await txDb.prepare('UPDATE users SET password_hash = ?, password_manual = 1, updated_at = CURRENT_TIMESTAMP WHERE BINARY id = BINARY ?').run(hash, row.user_id);
      await txDb.prepare('UPDATE password_reset_tokens SET used = 1, used_at = CURRENT_TIMESTAMP, link_opened = 1, opened_at = COALESCE(opened_at, CURRENT_TIMESTAMP), reset_nonce_hash = NULL WHERE BINARY id = BINARY ?').run(row.id);
    });

    await revokeAllUserRefreshTokens(row.user_id);
    await blacklistAllUserTokens(row.user_id);

    const user = { id: userRow.id, username: userRow.username, email: userRow.email, display_name: userRow.display_name };
    sendSecurityNoticeMail(user, {
      subject: 'SSO 密码已重置',
      message: '你的 SSO 账号密码已被重置。如果不是你本人操作，请立即联系管理员。',
      ip: getRequestIp(req),
      userAgent: req.get('user-agent')
    }).catch(e => console.warn('[ResetPassword] security mail failed:', e.message));

    await logAudit({
      action: ACTIONS.PASSWORD_RESET_COMPLETE,
      resourceType: 'auth',
      resourceId: row.user_id,
      details: { username: userRow.username },
      ip: getRequestIp(req),
      userAgent: req.get('user-agent')
    });

    res.json({ success: true, message: '密码已重置，请使用新密码登录' });
  } catch (e) {
    console.error('[ResetPassword]', e.message);
    res.status(500).json({ error: '密码重置失败，请稍后重试', code: 'RESET_PASSWORD_FAILED' });
  }
});

// 注册发送邮箱验证码
router.post('/register/email-code', async (req, res) => {
  try {
    const db = getDb();
    await ensureSettingsTable(db);

    const allowRegister = await getSetting(db, 'allow_register');
    if (allowRegister !== undefined && String(allowRegister) !== '1') {
      return res.status(403).json({ error: '当前已关闭用户注册', code: 'REGISTER_DISABLED' });
    }

    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) {
      return res.status(400).json({ error: '邮箱不能为空', code: 'MISSING_EMAIL' });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: '邮箱格式不正确', code: 'INVALID_EMAIL' });
    }

    const duplicated = await db.prepare('SELECT id FROM users WHERE email = ? LIMIT 1').get(email);
    if (duplicated) {
      return res.status(409).json({ error: '该邮箱已被注册', code: 'DUPLICATE_EMAIL' });
    }

    const registerUserId = buildRegisterEmailVerificationUserId(email);

    try {
      await enforceMailSendLimit(req, res, { type: 'register-email-code', identity: email, userId: registerUserId });
    } catch (e) {
      if (e.status === 429) {
        return sendRateLimitError(res, e, `邮箱验证码发送过于频繁，请 ${e.retryAfter} 秒后再试`);
      }
      console.error('[SendRegisterEmailCodeRateLimit]', e.message);
      return res.status(500).json({ error: '邮件发送频率校验失败，请稍后重试', code: 'MAIL_RATE_LIMIT_FAILED' });
    }

    const code = generateEmailCode();
    await db.prepare('UPDATE email_verification_codes SET used = 1, used_at = CURRENT_TIMESTAMP WHERE user_id = ? AND email = ? AND used = 0')
      .run(registerUserId, email);
    await db.prepare('INSERT INTO email_verification_codes (id, user_id, email, code_hash, ip, user_agent, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(uuidv4(), registerUserId, email, hashToken(code), getRequestIp(req), req.get('user-agent') || 'unknown', formatDateForDb(db, getDateAfterMinutes(10)));

    await sendEmailVerificationCodeMail({ display_name: '注册用户', username: '注册用户' }, email, code, { scene: 'register' });

    res.json({ success: true, message: '验证码已发送，请查收邮箱。', expiresIn: MAIL_RATE_LIMIT_WINDOW });
  } catch (e) {
    console.error('[SendRegisterEmailCode]', e.message);
    res.status(500).json({ error: e.message || '验证码发送失败', code: 'EMAIL_CODE_SEND_FAILED' });
  }
});

// 注册
router.post('/register', async (req, res) => {
  const { username, email, password, displayName, emailCode } = req.body;
  const db = getDb();
  await ensureSettingsTable(db);

  // 注册开关：管理员可在系统设置中关闭
  const allowRegister = await getSetting(db, 'allow_register');
  if (allowRegister !== undefined && String(allowRegister) !== '1') {
    return res.status(403).json({ error: '当前已关闭用户注册', code: 'REGISTER_DISABLED' });
  }

  const requireRegisterEmailVerification = String(await getSetting(db, 'register_email_verification_required') ?? '1') === '1';

  if (!username || !email || !password) {
    return res.status(400).json({ error: '用户名、邮箱和密码不能为空', code: 'MISSING_FIELDS' });
  }
  if (username.length < 3) {
    return res.status(400).json({ error: '用户名至少 3 位', code: 'INVALID_USERNAME' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: '邮箱格式不正确', code: 'INVALID_EMAIL' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: '密码至少 8 位', code: 'WEAK_PASSWORD' });
  }
  if (requireRegisterEmailVerification && !emailCode) {
    return res.status(400).json({ error: '请先输入邮箱验证码', code: 'MISSING_EMAIL_CODE' });
  }
  if (requireRegisterEmailVerification && !/^\d{6}$/.test(String(emailCode).trim())) {
    return res.status(400).json({ error: '邮箱验证码必须为 6 位数字', code: 'INVALID_EMAIL_CODE' });
  }

  const existing = await db.prepare('SELECT id FROM users WHERE username = ? OR email = ?').get(username, email);
  if (existing) {
    return res.status(409).json({ error: '用户名或邮箱已被注册', code: 'DUPLICATE_USER' });
  }

  const normalizedEmail = String(email).trim().toLowerCase();

  if (requireRegisterEmailVerification) {
    const registerUserId = buildRegisterEmailVerificationUserId(normalizedEmail);
    const codeRow = await getLatestEmailCodeRow(db, registerUserId, normalizedEmail);
    const submittedEmailCodeHash = hashToken(String(emailCode).trim());
    if (!codeRow || isEmailCodeExpired(codeRow) || codeRow.code_hash !== submittedEmailCodeHash) {
      console.warn('[RegisterEmailCode] invalid code', {
        email: normalizedEmail,
        hasCodeRow: !!codeRow,
        expired: codeRow ? isEmailCodeExpired(codeRow) : null,
        expiresAt: codeRow?.expires_at || null,
        hashMatched: codeRow ? codeRow.code_hash === submittedEmailCodeHash : false
      });
      return res.status(400).json({ error: '邮箱验证码错误或已过期', code: 'EMAIL_CODE_INVALID' });
    }

    const hash = await bcrypt.hash(password, 12);
    const id = uuidv4();
    await db.transaction(async (txDb) => {
      await txDb.prepare(`
        INSERT INTO users (id, username, email, password_hash, password_manual, display_name, source)
        VALUES (?, ?, ?, ?, 1, ?, 'local')
      `).run(id, username, normalizedEmail, hash, displayName || username);
      await txDb.prepare('UPDATE email_verification_codes SET used = 1, used_at = CURRENT_TIMESTAMP WHERE id = ?').run(codeRow.id);
    });

    const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    const token = createToken(user);

    return res.status(201).json({
      success: true,
      token,
      user: buildUserPayload(user)
    });
  }

  const hash = await bcrypt.hash(password, 12);
  const id = uuidv4();
  await db.prepare(`
    INSERT INTO users (id, username, email, password_hash, password_manual, display_name)
    VALUES (?, ?, ?, ?, 1, ?)
  `).run(id, username, normalizedEmail, hash, displayName || username);

  const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  const token = createToken(user);

  return res.status(201).json({
    success: true,
    token,
    user: buildUserPayload(user)
  });
});

// SSO 统一入口：登录后设置 session cookie 并重定向到 SP
// GET /auth/sso-login?redirect=http://localhost:3002/
router.get('/sso-login', redisRateLimit, async (req, res) => {
  const { redirect: redirectUrl, username, password } = req.query;
  const db = getDb();
  await ensureSettingsTable(db);
  const serverUrl = await getServerUrl(db);

  const safeRedirectUrl = redirectUrl ? String(redirectUrl) : '';
  if (safeRedirectUrl && !await isAllowedRedirectUrl(db, safeRedirectUrl)) {
    return res.status(400).json({ error: '非法 redirect 地址', code: 'INVALID_REDIRECT' });
  }

  // 如果没提供账号密码，显示 SSO 登录页
  if (!username || !password) {
    return res.redirect(`${serverUrl}/test-login?redirect=${encodeURIComponent(safeRedirectUrl)}`);
  }

  const user = await db.prepare(
    'SELECT * FROM users WHERE (username = ? OR email = ?) AND is_active = 1'
  ).get(username, username);

  if (!user) {
    return res.redirect(`${serverUrl}/test-login?redirect=${encodeURIComponent(safeRedirectUrl)}&error=invalid_credentials`);
  }

  if (!hasUserSetPassword(user)) {
    return res.redirect(`${serverUrl}/test-login?redirect=${encodeURIComponent(safeRedirectUrl)}&error=invalid_credentials`);
  }

  const valid = await bcrypt.compare(password, user.password_hash);
  if (!valid) {
    return res.redirect(`${serverUrl}/test-login?redirect=${encodeURIComponent(safeRedirectUrl)}&error=invalid_credentials`);
  }

  // MFA 用户不支持简单登录
  if (user.mfa_enabled && user.totp_verified) {
    return res.redirect(`${serverUrl}/login?mfa=true&redirect=${encodeURIComponent(safeRedirectUrl)}`);
  }

  // 设置 express-session
  req.session.userId = user.id;
  req.session.username = user.username;
  req.session.role = user.role;
  await db.prepare('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?').run(user.id);

  // 设置跨域可读的 sso_session cookie（Domain 让同域下不同端口都能访问）
  res.cookie('sso_session', req.session.id, buildSsoCookieOptions(req, 7 * 24 * 60 * 60 * 1000));

  await logLogin(db, {
    userId: user.id, username: user.username, ip: getRequestIp(req),
    userAgent: req.get('user-agent'), loginType: 'sso_redirect', status: 'success'
  });

  // 重定向回 SP，SP 会通过 /auth/session-check 验证
  const clientUrl = await getClientUrl(db);
  const sp = safeRedirectUrl || `${clientUrl}/`;
  res.redirect(sp);
});

// SSO 全局 session 检查（供所有 SP 调用，实现真正 SSO）
// SP 读取浏览器的 sso_session cookie 后调此接口验证
router.get('/session-check', (req, res) => {
  const sessionId = req.cookies?.sso_session;
  if (!sessionId) {
    return res.status(401).json({ loggedIn: false, error: 'no_session' });
  }

  // 从 express-session store 中查找
  req.sessionStore.get(sessionId, async (err, session) => {
    if (err || !session || !session.userId) {
      return res.status(401).json({ loggedIn: false, error: 'invalid_session' });
    }

    const db = getDb();
    const user = await db.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').get(session.userId);
    if (!user) {
      return res.status(401).json({ loggedIn: false, error: 'user_not_found' });
    }

    const connections = await getUserOauthConnections(db, user.id);
    res.json({
      loggedIn: true,
      user: buildUserPayload(user, { thirdPartyAccounts: getThirdPartyAccounts(user, connections) })
    });
  });
});

// 登出
router.post('/logout', async (req, res) => {
  // 撤销 refresh token
  const refreshToken = req.body?.refreshToken || req.headers['x-refresh-token'];
  if (refreshToken) {
    await revokeRefreshToken(refreshToken);
  }

  // 审计日志
  const ctx = getAuditContext(req);
  const db = getDb();
  const sessionUserId = req.session?.userId || ctx.userId;
  const sessionUser = sessionUserId ? await db.prepare('SELECT id, display_name FROM users WHERE id = ? LIMIT 1').get(sessionUserId) : null;
  await logAudit({
    ...ctx,
    userId: sessionUser?.id || ctx.userId,
    username: sessionUser?.display_name || req.user?.displayName,
    action: ACTIONS.LOGOUT,
    resourceType: 'auth'
  });

  req.session.destroy((err) => {
    if (err) console.error('[Logout] session destroy failed:', err);
    res.clearCookie('sso.sid');
    res.clearCookie('sso_session');
    res.json({ success: true, message: '已安全退出' });
  });
});

// 刷新 Token
router.post('/refresh', async (req, res) => {
  const { refreshToken } = req.body;
  if (!refreshToken) {
    return res.status(400).json({ error: '缺少 refreshToken', code: 'MISSING_REFRESH_TOKEN' });
  }

  const db = getDb();
  const tokenData = await verifyRefreshToken(refreshToken);
  if (!tokenData) {
    return res.status(401).json({ error: 'refreshToken 无效或已过期', code: 'INVALID_REFRESH_TOKEN' });
  }

  // 验证用户是否仍然有效
  const user = await db.prepare('SELECT * FROM users WHERE id = ? AND is_active = 1').get(tokenData.userId);
  if (!user) {
    await revokeRefreshToken(refreshToken);
    return res.status(401).json({ error: '用户不存在或已禁用', code: 'USER_INACTIVE' });
  }

  // 轮换 refresh token（旧的失效，签发新的）
  await revokeRefreshToken(refreshToken);
  const newAccessToken = createToken(user);
  const newRefreshToken = generateRefreshToken();
  await storeRefreshToken(user.id, newRefreshToken, getRequestIp(req), req.get('user-agent'));

  res.json({
    success: true,
    token: newAccessToken,
    refreshToken: newRefreshToken,
    expiresIn: ACCESS_TOKEN_EXPIRES,
    user: buildUserPayload(user)
  });
});

// 撤销所有 refresh token（用于修改密码后、管理员操作等）
router.post('/revoke-all-tokens', async (req, res) => {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) {
    return res.status(401).json({ error: '未登录', code: 'UNAUTHORIZED' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'sso-jwt-secret');
    await revokeAllUserRefreshTokens(decoded.sub);
    await blacklistAllUserTokens(decoded.sub);

    await logAudit({
      ...getAuditContext(req),
      action: ACTIONS.TOKEN_REVOKE_ALL,
      resourceType: 'auth',
      resourceId: decoded.sub
    });

    res.json({ success: true, message: '所有 refresh token 已撤销' });
  } catch (e) {
    res.status(401).json({ error: 'Token 无效', code: 'INVALID_TOKEN' });
  }
});

// 验证 Token
router.get('/verify', (req, res) => {
  const token = req.headers.authorization?.replace('Bearer ', '') || req.cookies?.sso_token;
  if (!token) {
    return res.status(401).json({ error: '未提供 Token', code: 'NO_TOKEN' });
  }
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'sso-jwt-secret');
    res.json({ valid: true, user: decoded });
  } catch (e) {
    res.status(401).json({ error: 'Token 无效或已过期', code: 'INVALID_TOKEN' });
  }
});

// 获取当前用户信息
router.get('/me', async (req, res) => {
  try {
    const { user } = await getAuthUser(req);
    const db = getDb();
    await ensureSettingsTable(db);
    const connections = await getUserOauthConnections(db, user.id);
    const payload = buildUserPayload(user, { thirdPartyAccounts: getThirdPartyAccounts(user, connections) });

    // 第三方同步用户的邮箱/手机号编辑限制
    if (await hasThirdPartyManagedBinding(db, user)) {
      const policy = await getContactEditPolicy(db);
      payload.emailEditDisabled = !policy.allowEmailEdit;
      payload.phoneEditDisabled = !policy.allowPhoneEdit;
    }

    res.json(payload);
  } catch (e) {
    handleAuthError(res, e);
  }
});

// 第三方平台授权获取用户完整资料
// 第三方平台在登录回跳拿到 token 后，可使用：
// GET /auth/profile
// Authorization: Bearer <token>
router.get('/profile', async (req, res) => {
  try {
    const { user } = await getAuthUser(req);
    const db = getDb();
    await ensureSettingsTable(db);
    const connections = await getUserOauthConnections(db, user.id);
    const payload = buildUserPayload(user, { thirdPartyAccounts: getThirdPartyAccounts(user, connections) });

    res.json({
      success: true,
      authorized: true,
      scope: 'full',
      scopes: [
        'profile:read',
        'contact:read',
        'organization:read',
        'third_party_accounts:read',
        'security_status:read'
      ],
      user: payload
    });
  } catch (e) {
    handleAuthError(res, e);
  }
});

// 设置或修改当前用户密码
router.put('/me/password', async (req, res) => {
  try {
    const { user } = await getAuthUser(req);
    const db = getDb();
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    const confirmPassword = String(req.body?.confirmPassword || '');
    const hasPassword = hasUserSetPassword(user);

    if (!newPassword || newPassword.length < 8) {
      return res.status(400).json({ error: '新密码至少 8 位', code: 'WEAK_PASSWORD' });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ error: '两次输入的新密码不一致', code: 'PASSWORD_NOT_MATCH' });
    }
    if (hasPassword) {
      if (!currentPassword) {
        return res.status(400).json({ error: '请输入当前密码', code: 'MISSING_CURRENT_PASSWORD' });
      }
      const valid = await bcrypt.compare(currentPassword, user.password_hash);
      if (!valid) {
        return res.status(401).json({ error: '当前密码错误', code: 'INVALID_CURRENT_PASSWORD' });
      }
      if (currentPassword === newPassword) {
        return res.status(400).json({ error: '新密码不能和当前密码相同', code: 'SAME_PASSWORD' });
      }
    }

    const hash = await bcrypt.hash(newPassword, 12);
    await db.prepare('UPDATE users SET password_hash = ?, password_manual = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(hash, user.id);

    await logAudit({
      userId: user.id,
      username: user.username,
      ip: getRequestIp(req),
      userAgent: req.get('user-agent') || 'unknown',
      action: hasPassword ? ACTIONS.USER_PASSWORD_CHANGE : ACTIONS.USER_PASSWORD_RESET,
      resourceType: 'user',
      resourceId: user.id,
      details: { mode: hasPassword ? 'change' : 'set' }
    });

    sendSecurityNoticeMail({ ...user, email: user.email }, {
      subject: hasPassword ? 'SSO 密码已修改' : 'SSO 密码已设置',
      message: hasPassword ? '你的 SSO 账号密码已被修改。如果不是你本人操作，请立即联系管理员。' : '你的 SSO 账号已设置登录密码。如果不是你本人操作，请立即联系管理员。',
      ip: getRequestIp(req),
      userAgent: req.get('user-agent')
    }).catch(e => console.warn('[SetPassword] security mail failed:', e.message));

    const updated = await db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    const connections = await getUserOauthConnections(db, updated.id);
    res.json({ success: true, message: hasPassword ? '密码已修改' : '密码已设置', user: buildUserPayload(updated, { thirdPartyAccounts: getThirdPartyAccounts(updated, connections) }) });
  } catch (e) {
    if (e.status) return handleAuthError(res, e);
    console.error('[SetPassword]', e.message);
    res.status(500).json({ error: '密码设置失败', code: 'PASSWORD_UPDATE_FAILED' });
  }
});

// 发送个人邮箱验证码
router.post('/me/email-code', async (req, res) => {
  try {
    const { user } = await getAuthUser(req);
    const db = getDb();
    await ensureSettingsTable(db);
    const email = String(req.body?.email || '').trim().toLowerCase();

    // 检查第三方同步用户是否允许修改邮箱
    const policyError = await enforceContactEditPolicy(db, user, { email });
    if (policyError) {
      return res.status(policyError.status).json({ error: policyError.error, code: policyError.code });
    }

    if (!email) {
      return res.status(400).json({ error: '邮箱不能为空', code: 'MISSING_EMAIL' });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: '邮箱格式不正确', code: 'INVALID_EMAIL' });
    }

    const duplicated = await db.prepare('SELECT id FROM users WHERE email = ? AND id != ? LIMIT 1').get(email, user.id);
    if (duplicated) {
      return res.status(409).json({ error: '该邮箱已被其他账号使用', code: 'DUPLICATE_EMAIL' });
    }

    try {
      await enforceMailSendLimit(req, res, { type: 'email-code', identity: email, userId: user.id });
    } catch (e) {
      if (e.status === 429) {
        return sendRateLimitError(res, e, `邮箱验证码发送过于频繁，请 ${e.retryAfter} 秒后再试`);
      }
      console.error('[SendEmailCodeRateLimit]', e.message);
      return res.status(500).json({ error: '邮件发送频率校验失败，请稍后重试', code: 'MAIL_RATE_LIMIT_FAILED' });
    }

    const code = generateEmailCode();
    await db.prepare('UPDATE email_verification_codes SET used = 1, used_at = CURRENT_TIMESTAMP WHERE user_id = ? AND email = ? AND used = 0')
      .run(user.id, email);
    await db.prepare('INSERT INTO email_verification_codes (id, user_id, email, code_hash, ip, user_agent, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(uuidv4(), user.id, email, hashToken(code), getRequestIp(req), req.get('user-agent') || 'unknown', formatDateForDb(db, getDateAfterMinutes(10)));

    await sendEmailVerificationCodeMail(user, email, code);

    res.json({ success: true, message: '验证码已发送，请查收邮箱。', expiresIn: MAIL_RATE_LIMIT_WINDOW });
  } catch (e) {
    if (e.status) return handleAuthError(res, e);
    console.error('[SendEmailCode]', e.message);
    res.status(500).json({ error: e.message || '验证码发送失败', code: 'EMAIL_CODE_SEND_FAILED' });
  }
});

// 更新当前用户个人资料
router.put('/me', async (req, res) => {
  try {
    const { user: current } = await getAuthUser(req);
    const db = getDb();
    await ensureSettingsTable(db);

    const email = String(req.body?.email || '').trim().toLowerCase();
    const emailCode = String(req.body?.emailCode || '').trim();
    const phone = normalizePhone(req.body?.phone);

    // 检查第三方同步用户是否允许修改邮箱/手机号
    const policyError = await enforceContactEditPolicy(db, current, { email, phone });
    if (policyError) {
      return res.status(policyError.status).json({ error: policyError.error, code: policyError.code });
    }

    if (!email) {
      return res.status(400).json({ error: '邮箱不能为空', code: 'MISSING_EMAIL' });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: '邮箱格式不正确', code: 'INVALID_EMAIL' });
    }
    if (!emailCode) {
      return res.status(400).json({ error: '请先输入邮箱验证码', code: 'MISSING_EMAIL_CODE' });
    }
    if (!/^\d{6}$/.test(emailCode)) {
      return res.status(400).json({ error: '邮箱验证码必须为 6 位数字', code: 'INVALID_EMAIL_CODE' });
    }
    if (!isValidPhone(phone)) {
      return res.status(400).json({ error: '手机号必须为 11 位有效号码', code: 'INVALID_PHONE' });
    }

    const duplicated = await db.prepare('SELECT id FROM users WHERE email = ? AND id != ? LIMIT 1').get(email, current.id);
    if (duplicated) {
      return res.status(409).json({ error: '该邮箱已被其他账号使用', code: 'DUPLICATE_EMAIL' });
    }

    const codeRow = await db.prepare(`
      SELECT * FROM email_verification_codes
      WHERE user_id = ? AND email = ? AND used = 0
      ORDER BY created_at DESC LIMIT 1
    `).get(current.id, email);
    if (!codeRow || isEmailCodeExpired(codeRow) || codeRow.code_hash !== hashToken(emailCode)) {
      return res.status(400).json({ error: '邮箱验证码错误或已过期', code: 'EMAIL_CODE_INVALID' });
    }

    await db.prepare('UPDATE email_verification_codes SET used = 1, used_at = CURRENT_TIMESTAMP WHERE id = ?').run(codeRow.id);

    await db.prepare(`
      UPDATE users
      SET email = ?, email_manual = 1, phone = ?, phone_manual = CASE WHEN ? = '' THEN phone_manual ELSE 1 END, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(email, phone, phone, current.id);

    const updated = await db.prepare('SELECT * FROM users WHERE id = ?').get(current.id);
    const connections = await getUserOauthConnections(db, updated.id);
    await updateSessionUser(req, updated);

    await logAudit({
      userId: updated.id,
      username: updated.username,
      ip: getRequestIp(req),
      userAgent: req.get('user-agent') || 'unknown',
      action: ACTIONS.USER_PROFILE_UPDATE,
      resourceType: 'user',
      resourceId: updated.id,
      details: {
        changedFields: ['email'].concat(phone !== (current.phone || '') ? ['phone'] : []),
        oldEmail: current.email,
        newEmail: updated.email,
        oldPhone: current.phone,
        newPhone: updated.phone
      }
    });

    res.json({
      success: true,
      user: buildUserPayload(updated, { thirdPartyAccounts: getThirdPartyAccounts(updated, connections) }),
      token: createToken(updated)
    });
  } catch (e) {
    if (e.status) return handleAuthError(res, e);
    console.error('[Update Profile]', e.message);
    res.status(500).json({ error: '个人资料更新失败', code: 'PROFILE_UPDATE_FAILED' });
  }
});

// 供前端 OAuth 回调页调用的统一接口（接收 code，换 token）
router.get('/oauth-callback', async (req, res) => {
  const { code, provider, state } = req.query;
  if (!code || !provider) {
    return res.status(400).json({ error: '缺少 code 或 provider 参数' });
  }

  const db = getDb();
  await ensureSettingsTable(db);

  // 校验 state，防止 CSRF（企业微信扫码登录通过弹窗回调，无 state，跳过校验）
  if (provider !== 'wechat-work') {
    if (!state || state !== req.session.oauth_state) {
      console.warn('[OAuth Callback] state mismatch, possible CSRF');
      return res.status(403).json({ error: 'state 验证失败，可能存在 CSRF 攻击' });
    }
    delete req.session.oauth_state;
  }

  try {
    let userInfo = null;

    if (provider === 'wechat-work') {
      const keyCol = db.type === 'mysql' ? '`key`' : 'key';
      const corpId = (await db.prepare(`SELECT value FROM system_settings WHERE ${keyCol} = ?`).get('wechat_work_corp_id'))?.value;
      const secret = (await db.prepare(`SELECT value FROM system_settings WHERE ${keyCol} = ?`).get('wechat_work_client_secret'))?.value;
      if (!corpId || !secret) throw new Error('企业微信未配置');

      const tokenRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${corpId}&corpsecret=${secret}`);
      const tokenData = await tokenRes.json();
      if (tokenData.errcode !== 0) throw new Error('获取 access_token 失败');

      const userRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/auth/getuserinfo?access_token=${tokenData.access_token}&code=${code}`);
      const userData = await userRes.json();
      if (!userData.UserId) throw new Error('换取用户身份失败');

      let name = '企业微信用户', avatar = '', email = '';
      try {
        const detailRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/user/get?access_token=${tokenData.access_token}&userid=${userData.UserId}`);
        const detailData = await detailRes.json();
        if (detailData.name) name = detailData.name;
        if (detailData.avatar) avatar = detailData.avatar;
        const bizMail = String(detailData.biz_mail || '').trim().toLowerCase();
        const personalEmail = String(detailData.email || '').trim().toLowerCase();
        const finalEmail = isValidEmail(bizMail) ? bizMail : (isValidEmail(personalEmail) ? personalEmail : '');
        if (finalEmail) email = finalEmail;
      } catch (e) { /* optional */ }

      let user = await db.prepare('SELECT * FROM users WHERE username = ?').get(`wechat_${userData.UserId}`);
      if (!user) {
        const newId = uuidv4();
        await db.prepare(`INSERT INTO users (id, username, email, display_name, avatar, source, password_manual) VALUES (?, ?, ?, ?, ?, 'wechat', 0)`)
          .run(newId, `wechat_${userData.UserId}`, email || `wechat_${userData.UserId}@wecom.noemail`, name, avatar);
        user = await db.prepare('SELECT * FROM users WHERE id = ?').get(newId);
      }
      await db.prepare('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?').run(user.id);
      userInfo = { id: user.id, username: user.username, email: user.email, displayName: user.display_name, role: user.role };
    } else {
      return res.status(400).json({ error: '不支持的 provider' });
    }

    // 设置跨域 SSO session（用 express-session 的 req.session，domain 让同域下不同端口共享）
    req.session.userId = userInfo.id;
    req.session.username = userInfo.username;
    // 同时设置独立的 sso_session cookie（仅服务端可读，供 /auth/session-check 验证）
    res.cookie('sso_session', req.session.id, buildSsoCookieOptions(req, 7 * 24 * 60 * 60 * 1000));

    const token = jwt.sign(
      { sub: userInfo.id, username: userInfo.username, email: userInfo.email, displayName: userInfo.displayName, role: userInfo.role },
      process.env.JWT_SECRET || 'sso-jwt-secret',
      { expiresIn: '24h' }
    );
    const now = new Date().toISOString();
    res.json({ token, user: { ...userInfo, lastLogin: now } });
  } catch (err) {
    console.error('[oauth-callback]', err.message);
    res.status(401).json({ error: err.message || 'OAuth 回调处理失败' });
  }
});

module.exports = router;
