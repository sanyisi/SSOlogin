require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const cookieParser = require('cookie-parser');
const session = require('express-session');
const RedisStore = require('connect-redis').default;
const path = require('path');
const https = require('https');
const http = require('http');
const fs = require('fs');

const { initDb, getDb } = require('./models/db');
const { getRedisClient, getRedisStatus, isRedisEnabled, isRedisRequired } = require('./models/redis');
const { ensureSettingsTable, getSetting, getServerUrl, getClientUrl } = require('./models/settings');
const authRoutes = require('./routes/auth');
const samlRoutes = require('./routes/saml');
const userRoutes = require('./routes/users');
const appsRoutes = require('./routes/apps');
const mfaRoutes = require('./routes/mfa');
const oauthRoutes = require('./routes/oauth');
const settingsRoutes = require('./routes/settings');
const { router: syncRoutes, startScheduledSync } = require('./routes/sync');
const { startLogCleanupSchedule } = require('./models/logCleanup');
const { getClientIp } = require('./models/requestIp');

const app = express();
app.set('trust proxy', process.env.TRUST_PROXY || 'loopback, linklocal, uniquelocal');
const PORT = process.env.PORT || 3001;
const HTTPS_PORT = process.env.HTTPS_PORT || 3443;
const ENABLE_HTTPS = String(process.env.ENABLE_HTTPS || 'false').toLowerCase() === 'true';

// ─── 全局 API 限流（Redis）───
const GLOBAL_RATE_LIMIT_MAX = parseInt(process.env.GLOBAL_RATE_LIMIT_MAX || '100', 10);
const GLOBAL_RATE_LIMIT_WINDOW = parseInt(process.env.GLOBAL_RATE_LIMIT_WINDOW || '60', 10); // 60秒

async function globalRateLimit(req, res, next) {
  const redis = getRedisClient();
  if (!redis) return next();

  // 跳过健康检查和静态文件
  if (req.path === '/health' || req.path.startsWith('/uploads/')) {
    return next();
  }

  const ip = getClientIp(req);
  const key = `ratelimit:global:${ip}`;

  try {
    const current = await redis.incr(key);
    if (current === 1) {
      await redis.expire(key, GLOBAL_RATE_LIMIT_WINDOW);
    }

    const ttl = await redis.ttl(key);

    res.set('X-RateLimit-Limit', String(GLOBAL_RATE_LIMIT_MAX));
    res.set('X-RateLimit-Remaining', String(Math.max(0, GLOBAL_RATE_LIMIT_MAX - current)));
    res.set('X-RateLimit-Reset', String(Math.floor(Date.now() / 1000) + ttl));

    if (current > GLOBAL_RATE_LIMIT_MAX) {
      res.set('Retry-After', String(ttl));
      return res.status(429).json({
        error: `请求过于频繁，请 ${ttl} 秒后重试`,
        code: 'RATE_LIMIT_EXCEEDED',
        retryAfter: ttl
      });
    }

    next();
  } catch (err) {
    console.warn('[GlobalRateLimit] Redis error, skipping:', err.message);
    next();
  }
}

// 启动期密钥安全检查：禁止生产环境使用默认值
const DEFAULT_JWT_SECRET = 'sso-jwt-secret';
const DEFAULT_SESSION_SECRET = 'sso-secret';
const isProd = process.env.NODE_ENV === 'production';
const jwtSecret = process.env.JWT_SECRET;
const sessionSecret = process.env.SESSION_SECRET;
if (isProd) {
  if (!jwtSecret || jwtSecret === DEFAULT_JWT_SECRET) {
    console.error('[SSO Security] 生产环境必须设置非默认的 JWT_SECRET');
    process.exit(1);
  }
  if (!sessionSecret || sessionSecret === DEFAULT_SESSION_SECRET) {
    console.error('[SSO Security] 生产环境必须设置非默认的 SESSION_SECRET');
    process.exit(1);
  }
} else {
  if (!jwtSecret) console.warn('[SSO Security] 未设置 JWT_SECRET，正在使用开发默认值，请勿用于生产环境。');
  if (!sessionSecret) console.warn('[SSO Security] 未设置 SESSION_SECRET，正在使用开发默认值，请勿用于生产环境。');
}

const localDevOrigins = [
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:5175',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:5174',
  'http://127.0.0.1:5175',
  'http://localhost:3001',
  'http://localhost:3002',
  'http://localhost:3003',
  'http://127.0.0.1:3001',
  'http://127.0.0.1:3002',
  'http://127.0.0.1:3003',
  // HTTPS 端口
  'https://localhost:5173',
  'https://localhost:5174',
  'https://localhost:5175',
  'https://127.0.0.1:5173',
  'https://127.0.0.1:5174',
  'https://127.0.0.1:5175',
  'https://localhost:3443',
  'https://localhost:3444',
  'https://localhost:3445',
  'https://127.0.0.1:3443',
  'https://127.0.0.1:3444',
  'https://127.0.0.1:3445',
];

let cachedAllowedOrigins = null;
let cachedAllowedOriginsAt = 0;

function normalizeOrigin(origin) {
  if (!origin) return '';
  try {
    const url = new URL(String(origin).trim());
    const isDefaultPort = (url.protocol === 'https:' && url.port === '443') ||
      (url.protocol === 'http:' && url.port === '80');
    return `${url.protocol}//${url.hostname}${url.port && !isDefaultPort ? `:${url.port}` : ''}`;
  } catch (e) {
    return String(origin).trim().replace(/\/$/, '');
  }
}

function expandOriginVariants(origin) {
  const normalized = normalizeOrigin(origin);
  const variants = new Set();
  if (!normalized) return variants;

  variants.add(normalized);

  try {
    const url = new URL(normalized);
    if (url.protocol === 'https:' && !url.port) variants.add(`https://${url.hostname}:443`);
    if (url.protocol === 'http:' && !url.port) variants.add(`http://${url.hostname}:80`);
    if (url.protocol === 'https:' && url.port === '443') variants.add(`https://${url.hostname}`);
    if (url.protocol === 'http:' && url.port === '80') variants.add(`http://${url.hostname}`);
  } catch (e) {}

  return variants;
}

function parseEnvAllowedOrigins() {
  const raw = process.env.CORS_ORIGINS || process.env.ALLOWED_ORIGINS || '';
  return raw.split(',').map(item => item.trim()).filter(Boolean);
}

function getRequestHosts(req) {
  const hosts = new Set();
  const headerValues = [
    req.headers.host,
    req.headers['x-forwarded-host'],
  ];

  headerValues.forEach(value => {
    if (!value) return;
    String(value).split(',').forEach(item => {
      const host = item.trim().toLowerCase();
      if (host) hosts.add(host);
    });
  });

  return hosts;
}

function isSameSiteRequestOrigin(origin, req) {
  try {
    const originUrl = new URL(normalizeOrigin(origin));
    const requestHosts = getRequestHosts(req);
    const originHost = originUrl.host.toLowerCase();
    const originHostname = originUrl.hostname.toLowerCase();

    if (requestHosts.has(originHost) || requestHosts.has(originHostname)) {
      return true;
    }

    for (const host of requestHosts) {
      const hostWithoutDefaultPort = host
        .replace(/:443$/, '')
        .replace(/:80$/, '');
      if (hostWithoutDefaultPort === originHostname) {
        return true;
      }
    }
  } catch (e) {}

  return false;
}

async function getAllowedOrigins() {
  const now = Date.now();
  if (cachedAllowedOrigins && now - cachedAllowedOriginsAt < 60000) {
    return cachedAllowedOrigins;
  }

  const originSet = new Set();
  const addOrigin = (origin) => {
    for (const variant of expandOriginVariants(origin)) {
      originSet.add(variant);
    }
  };

  try {
    const db = getDb();
    await ensureSettingsTable(db);
    addOrigin(await getClientUrl(db));
    addOrigin(await getServerUrl(db));
  } catch (e) {}

  parseEnvAllowedOrigins().forEach(addOrigin);
  localDevOrigins.forEach(addOrigin);

  // 部署兜底：允许当前生产域名通过环境变量直接配置，避免数据库设置未生效时登录被 CORS 拦截。
  if (process.env.PUBLIC_ORIGIN) addOrigin(process.env.PUBLIC_ORIGIN);

  cachedAllowedOrigins = Array.from(originSet);
  cachedAllowedOriginsAt = now;
  return cachedAllowedOrigins;
}

// 清除 CORS 缓存（设置变更时调用）
function invalidateAllowedOriginsCache() {
  cachedAllowedOrigins = null;
  cachedAllowedOriginsAt = 0;
}

// 安全中间件
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false
}));
app.use(morgan('dev'));

// CORS - 动态获取允许的源
app.use(cors((req, callback) => {
  const origin = req.headers.origin;
  const corsOptions = {
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With']
  };

  // 生产环境不允许 null origin；开发环境允许 curl/Postman
  if (!origin) {
    if (process.env.NODE_ENV === 'production') {
      callback(new Error('CORS: null origin not allowed in production'));
    } else {
      callback(null, { ...corsOptions, origin: true });
    }
    return;
  }

  getAllowedOrigins().then(allowedOrigins => {
    const normalizedOrigin = normalizeOrigin(origin);
    if (allowedOrigins.includes(normalizedOrigin) || isSameSiteRequestOrigin(origin, req)) {
      callback(null, { ...corsOptions, origin: true });
    } else {
      callback(new Error(`CORS: origin ${origin} not allowed`));
    }
  }).catch((err) => {
    console.error('[CORS] check failed:', err.message);
    callback(new Error('CORS check failed'));
  });
}));

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());

// 全局 API 限流
app.use(globalRateLimit);

if (isRedisRequired() && !process.env.REDIS_URL) {
  console.error('[SSO Security] 生产环境必须配置 REDIS_URL');
  process.exit(1);
}

const sessionOptions = {
  secret: process.env.SESSION_SECRET || 'sso-secret',
  resave: false,
  saveUninitialized: false,
  name: 'sso.sid',
  cookie: {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    maxAge: 24 * 60 * 60 * 1000,
    sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax'
  }
};

if (isRedisEnabled()) {
  const redisClient = getRedisClient();
  const redisStore = new RedisStore({
    client: redisClient,
    prefix: process.env.REDIS_SESSION_PREFIX || 'sess:',
    ttl: 24 * 60 * 60
  });
  const memoryStore = new session.MemoryStore();

  class ResilientSessionStore extends session.Store {
    isRedisReady() {
      return getRedisStatus().status === 'ready';
    }

    get(sid, callback) {
      if (this.isRedisReady()) {
        redisStore.get(sid, (err, sess) => {
          if (!err && sess) return callback(null, sess);
          if (err) console.warn('[Session] Redis get fallback:', err.message);
          return memoryStore.get(sid, callback);
        });
        return;
      }
      memoryStore.get(sid, callback);
    }

    set(sid, sess, callback) {
      memoryStore.set(sid, sess, (memErr) => {
        if (memErr) return callback?.(memErr);

        if (!this.isRedisReady()) {
          return callback?.(null);
        }

        redisStore.set(sid, sess, (err) => {
          if (err) console.warn('[Session] Redis set fallback:', err.message);
          callback?.(null);
        });
      });
    }

    destroy(sid, callback) {
      memoryStore.destroy(sid, (memErr) => {
        if (!this.isRedisReady()) {
          return callback?.(memErr || null);
        }

        redisStore.destroy(sid, (err) => {
          if (err) console.warn('[Session] Redis destroy fallback:', err.message);
          callback?.(memErr || null);
        });
      });
    }

    touch(sid, sess, callback) {
      if (typeof memoryStore.touch === 'function') {
        memoryStore.touch(sid, sess, () => {});
      }

      if (!this.isRedisReady() || typeof redisStore.touch !== 'function') {
        return callback?.(null);
      }

      redisStore.touch(sid, sess, (err) => {
        if (err) console.warn('[Session] Redis touch fallback:', err.message);
        callback?.(null);
      });
    }

    length(callback) {
      if (typeof memoryStore.length === 'function') return memoryStore.length(callback);
      return callback?.(null, 0);
    }

    clear(callback) {
      if (typeof memoryStore.clear === 'function') return memoryStore.clear(callback);
      return callback?.(null);
    }

    all(callback) {
      if (typeof memoryStore.all === 'function') return memoryStore.all(callback);
      return callback?.(null, []);
    }
  }

  sessionOptions.store = new ResilientSessionStore();
  console.log('[Session] Resilient Redis session store enabled');
} else {
  console.warn('[Session] MemoryStore enabled, only suitable for local development');
}

// Session
app.use(session(sessionOptions));

// 静态文件 - 上传的图片（带缓存头）
app.use('/uploads', express.static(path.join(__dirname, '../uploads'), {
  maxAge: '7d',
  etag: true,
  lastModified: true
}));

// 简单内存缓存中间件（用于频繁读取但不常变的数据）
function memoryCache(ttlMs = 30000) {
  const cache = new Map();
  return (req, res, next) => {
    const key = req.originalUrl;
    const cached = cache.get(key);
    if (cached && Date.now() - cached.time < ttlMs) {
      return res.json(cached.data);
    }
    const originalJson = res.json.bind(res);
    res.json = (data) => {
      cache.set(key, { data, time: Date.now() });
      // 定期清理过期项
      if (cache.size > 100) {
        const now = Date.now();
        for (const [k, v] of cache) {
          if (now - v.time > ttlMs * 2) cache.delete(k);
        }
      }
      return originalJson(data);
    };
    next();
  };
}

// 路由（对公开只读接口加缓存）
app.use('/auth', authRoutes);
app.use('/saml', samlRoutes);
app.use('/api/users', userRoutes);
app.use('/api/apps', appsRoutes);
app.use('/api/mfa', mfaRoutes);
app.use('/oauth', oauthRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/sync', syncRoutes);

// 根路径 - 重定向到 SSO 客户端
app.get('/', async (req, res) => {
  try {
    const db = getDb();
    await ensureSettingsTable(db);
    const clientUrl = await getClientUrl(db);
    res.redirect(clientUrl);
  } catch (e) {
    res.redirect('http://localhost:5173');
  }
});

// 测试登录页面（简化版，用于测试 SP）
app.get('/test-login', (req, res) => {
  res.sendFile(path.join(__dirname, '../../test-login.html'));
});

// 健康检查
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    time: new Date().toISOString(),
    version: '1.0.0',
    redis: getRedisStatus()
  });
});

// SSO 系统信息
app.get('/api/info', async (req, res) => {
  try {
    const db = getDb();
    await ensureSettingsTable(db);
    const serverUrl = await getServerUrl(db);
    res.json({
      name: '企业 SSO 统一登录中心',
      version: '1.0.0',
      features: ['SAML 2.0', 'OAuth 2.0', 'MFA', '多子系统'],
      entityId: process.env.SAML_ENTITY_ID || `${serverUrl}/saml/metadata`
    });
  } catch (e) {
    res.json({
      name: '企业 SSO 统一登录中心',
      version: '1.0.0',
      features: ['SAML 2.0', 'OAuth 2.0', 'MFA', '多子系统'],
      entityId: process.env.SAML_ENTITY_ID || `http://localhost:${PORT}/saml/metadata`
    });
  }
});

// 错误处理
app.use((err, req, res, next) => {
  if (res.headersSent) {
    return next(err);
  }
  console.error('[SSO Error]', err.message);
  res.status(err.status || 500).json({
    error: err.message || '服务器内部错误',
    code: err.code || 'INTERNAL_ERROR'
  });
});

// 初始化数据库并启动
initDb().then(() => {
  // 启动定时同步任务（读取 system_settings 配置）
  try { startScheduledSync(); } catch (e) { console.warn('[Scheduler] 同步任务启动失败:', e.message); }

  // 启动定时日志清理任务
  try { startLogCleanupSchedule(); } catch (e) { console.warn('[Scheduler] 日志清理启动失败:', e.message); }

  // HTTP 服务器
  http.createServer(app).listen(PORT, () => {
    console.log(`\n[SSO Server] 启动成功`);
    console.log(`  - HTTP  地址: http://localhost:${PORT}`);
    console.log(`  - 健康检查: http://localhost:${PORT}/health`);
    console.log(`  - SAML 元数据: http://localhost:${PORT}/saml/metadata`);
  });

  // HTTPS 服务器（可选）
  if (ENABLE_HTTPS) {
    const certsDir = path.join(__dirname, '../certs');
    const certPath = process.env.SSL_CERT_PATH || path.join(certsDir, 'cert.pem');
    const keyPath = process.env.SSL_KEY_PATH || path.join(certsDir, 'key.pem');

    if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
      const httpsOptions = {
        cert: fs.readFileSync(certPath),
        key: fs.readFileSync(keyPath)
      };
      https.createServer(httpsOptions, app).listen(HTTPS_PORT, () => {
        console.log(`  - HTTPS 地址: https://localhost:${HTTPS_PORT}`);
        console.log(`  - HTTPS 健康检查: https://localhost:${HTTPS_PORT}/health`);
      });
    } else {
      console.warn(`[HTTPS] 证书文件不存在: ${certPath} 或 ${keyPath}`);
      console.warn('[HTTPS] 请运行 node scripts/generate-cert.js 生成证书，或设置 SSL_CERT_PATH/SSL_KEY_PATH 环境变量');
    }
  } else {
    console.log('[HTTPS] 未启用，设置 ENABLE_HTTPS=true 以启用');
  }

  console.log('');
}).catch(err => {
  console.error('数据库初始化失败:', err);
  process.exit(1);
});

module.exports = { app, invalidateAllowedOriginsCache };
