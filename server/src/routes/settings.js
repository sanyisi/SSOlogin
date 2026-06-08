const express = require('express');
const path = require('path');
const fs = require('fs');
const { getDb } = require('../models/db');
const { DEFAULT_SETTINGS, ensureSettingsTable, getSetting, getSettingsKeyColumn } = require('../models/settings');
const { authMiddleware, adminMiddleware } = require('../middleware/auth');
const { logAudit, getAuditContext, ACTIONS } = require('../models/audit');
const { sendMail, verifySmtp } = require('../models/mailer');
const { enforceRateLimit, setRateLimitHeaders, sendRateLimitError } = require('../models/rateLimit');
const { getClientIp } = require('../models/requestIp');

let invalidateAllowedOriginsCache = null;
try {
  const idx = require('../index');
  invalidateAllowedOriginsCache = idx.invalidateAllowedOriginsCache;
} catch (e) { /* index.js may not be available during testing */ }

const router = express.Router();
const SMTP_TEST_RATE_LIMIT_WINDOW = parseInt(process.env.SMTP_TEST_RATE_LIMIT_WINDOW || '300', 10);
const SMTP_TEST_RATE_LIMIT_MAX = parseInt(process.env.SMTP_TEST_RATE_LIMIT_MAX || '3', 10);

// 简单内存缓存（TTL 毫秒）
const _cache = new Map();
async function getCached(key, ttlMs, fn) {
  const entry = _cache.get(key);
  if (entry && Date.now() - entry.time < ttlMs) return entry.data;
  const data = await fn();
  _cache.set(key, { data, time: Date.now() });
  return data;
}
function invalidateCache(prefix) {
  for (const k of _cache.keys()) {
    if (!prefix || k.startsWith(prefix)) _cache.delete(k);
  }
}

// 图片上传目录
const uploadsDir = path.join(__dirname, '../../uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// 获取所有系统设置
router.get('/', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  await ensureSettingsTable(db);
  const keyCol = getSettingsKeyColumn(db);

  const rows = await db.prepare(`SELECT ${keyCol} AS setting_key, value FROM system_settings`).all();
  const settings = { ...DEFAULT_SETTINGS };
  rows.forEach(r => { settings[r.setting_key] = r.value; });

  // 隐藏密码和密钥
  const secretKeys = ['smtp_pass', 'wechat_work_client_secret', 'wechat_work_sync_secret', 'feishu_app_secret', 'dingtalk_app_secret'];
  secretKeys.forEach(k => { if (settings[k]) settings[k] = '******'; });

  res.json({ settings });
});

// 更新系统设置（批量）
router.put('/', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  await ensureSettingsTable(db);

  const allowed = Object.keys(DEFAULT_SETTINGS);
  const incomingSettings = { ...req.body };
  if (incomingSettings.allow_profile_contact_edit !== undefined) {
    const contactEditValue = incomingSettings.allow_profile_contact_edit == null ? '' : String(incomingSettings.allow_profile_contact_edit).trim();
    incomingSettings.allow_profile_email_edit = contactEditValue;
    incomingSettings.allow_profile_phone_edit = contactEditValue;
  }
  const upsertSql = db.type === 'mysql'
    ? 'INSERT INTO system_settings (`key`, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON DUPLICATE KEY UPDATE value=VALUES(value), updated_at=CURRENT_TIMESTAMP'
    : `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`;

  await db.transaction(async (txDb) => {
    const upsert = txDb.prepare(upsertSql);
    for (const [k, v] of Object.entries(incomingSettings)) {
      if (!allowed.includes(k)) continue;

      const value = v == null ? '' : String(v).trim();
      if (value === '******') continue;

      await upsert.run(k, value);
    }
  });

  invalidateCache(); // 设置变更，清空所有缓存

  // 清除 CORS 缓存（服务地址变更后需要立即生效）
  if (invalidateAllowedOriginsCache) {
    invalidateAllowedOriginsCache();
  }

  // 服务地址变更后，同步更新 .env 中的对应值（可选）
  const addressKeys = ['server_protocol', 'server_host', 'server_port', 'client_protocol', 'client_host', 'client_port'];
  const changedAddressKeys = Object.keys(req.body).filter(k => addressKeys.includes(k) && req.body[k] !== '******');
  if (changedAddressKeys.length > 0) {
    console.log('[Settings] 服务地址配置已更新:', changedAddressKeys.join(', '));
  }

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.SETTINGS_UPDATE,
    resourceType: 'setting',
    details: { keys: Object.keys(incomingSettings).filter(k => incomingSettings[k] !== '******') }
  });

  res.json({ success: true });
});

// 获取已启用的 OAuth 提供商列表（公开 API，60秒缓存）
router.get('/oauth/enabled', async (req, res) => {
  const result = await getCached('oauth-enabled', 60000, async () => {
    const db = getDb();
    await ensureSettingsTable(db);
    const keyCol = getSettingsKeyColumn(db);

    const rows = await db.prepare(`SELECT ${keyCol} AS setting_key, value FROM system_settings WHERE ${keyCol} LIKE 'feishu_%' OR ${keyCol} LIKE 'wechat_work_%' OR ${keyCol} LIKE 'dingtalk_%'`).all();
    const settings = {};
    rows.forEach(r => { settings[r.setting_key] = r.value; });

    const enabledProviders = [];
    if (settings.feishu_enabled === '1' && settings.feishu_app_id && settings.feishu_app_secret) {
      enabledProviders.push({ id: 'feishu', name: '飞书', icon: 'feishu' });
    }
    if (settings.wechat_work_enabled === '1' && settings.wechat_work_corp_id && settings.wechat_work_agent_id) {
      enabledProviders.push({ id: 'wechat-work', name: '企业微信', icon: 'wechat' });
    }
    if (settings.dingtalk_enabled === '1' && settings.dingtalk_app_key && settings.dingtalk_app_secret) {
      enabledProviders.push({ id: 'dingtalk', name: '钉钉', icon: 'dingtalk' });
    }

    return { providers: enabledProviders };
  });

  res.set('Cache-Control', 'public, max-age=60');
  res.json(result);
});

// 获取服务器地址信息（公开 API，60秒缓存）
router.get('/server-info', async (req, res) => {
  const result = await getCached('server-info', 60000, async () => {
    const db = getDb();
    await ensureSettingsTable(db);
    const keyCol = getSettingsKeyColumn(db);

    const rows = await db.prepare(`SELECT ${keyCol} AS setting_key, value FROM system_settings WHERE ${keyCol} IN (?, ?, ?, ?, ?, ?)`).all('server_protocol', 'server_host', 'server_port', 'client_protocol', 'client_host', 'client_port');
    const s = {};
    rows.forEach(r => { s[r.setting_key] = r.value; });

    const serverProtocol = s.server_protocol || DEFAULT_SETTINGS.server_protocol;
    const serverHost = s.server_host || DEFAULT_SETTINGS.server_host;
    const serverPort = s.server_port || DEFAULT_SETTINGS.server_port;
    const clientProtocol = s.client_protocol || DEFAULT_SETTINGS.client_protocol;
    const clientHost = s.client_host || DEFAULT_SETTINGS.client_host;
    const clientPort = s.client_port || DEFAULT_SETTINGS.client_port;
    const buildUrl = (protocol, host, port) => {
      const normalizedPort = String(port || '').trim();
      if (!normalizedPort ||
          (protocol === 'http' && normalizedPort === '80') ||
          (protocol === 'https' && normalizedPort === '443')) {
        return `${protocol}://${host}`;
      }
      return `${protocol}://${host}:${normalizedPort}`;
    };

    return {
      server_url: buildUrl(serverProtocol, serverHost, serverPort),
      client_url: buildUrl(clientProtocol, clientHost, clientPort),
      server_protocol: serverProtocol,
      server_host: serverHost,
      server_port: serverPort,
      client_protocol: clientProtocol,
      client_host: clientHost,
      client_port: clientPort
    };
  });

  res.set('Cache-Control', 'public, max-age=60');
  res.json(result);
});

// 获取注册配置（公开 API，60秒缓存）
router.get('/register-options', async (req, res) => {
  const result = await getCached('register-options', 60000, async () => {
    const db = getDb();
    await ensureSettingsTable(db);

    const allowRegister = String(await getSetting(db, 'allow_register') ?? DEFAULT_SETTINGS.allow_register) === '1';
    const registerEmailVerificationRequired = String(await getSetting(db, 'register_email_verification_required') ?? DEFAULT_SETTINGS.register_email_verification_required) === '1';

    return {
      allow_register: allowRegister,
      register_email_verification_required: registerEmailVerificationRequired
    };
  });

  res.set('Cache-Control', 'public, max-age=60');
  res.json(result);
});

// 获取登录界面配置（公开 API，30秒缓存）
router.get('/login-style', async (req, res) => {
  const result = await getCached('login-style', 30000, async () => {
    const db = getDb();
    await ensureSettingsTable(db);
    const keyCol = getSettingsKeyColumn(db);

    // 使用 IN 查询指定 key（排除大字段 login_bg_image）
    const loginKeys = ['login_bg_type', 'login_bg_color', 'login_bg_image_side'];
    const placeholders = loginKeys.map(() => '?').join(',');
    const rows = await db.prepare(`SELECT ${keyCol} AS setting_key, value FROM system_settings WHERE ${keyCol} IN (${placeholders})`).all(...loginKeys);
    const settings = {};
    rows.forEach(r => { settings[r.setting_key] = r.value; });

    // 单独查询 login_bg_image（现在存的是文件路径，很小）
    let bgImage = '';
    try {
      const imgRow = await db.prepare(`SELECT value FROM system_settings WHERE ${keyCol} = ?`).get('login_bg_image');
      if (imgRow && imgRow.value) {
        bgImage = imgRow.value;
      }
    } catch (e) {
      console.warn('[Settings] 查询 login_bg_image 失败:', e.message);
    }

    return {
      bg_type: settings.login_bg_type || 'gradient',
      bg_color: settings.login_bg_color || '#667eea',
      bg_image: bgImage,
      bg_image_side: settings.login_bg_image_side || 'right'
    };
  });

  res.set('Cache-Control', 'public, max-age=30');
  res.json(result);
});

// 上传登录背景图片（存储到文件系统，数据库只存路径）
router.post('/login-style/image', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const { image } = req.body; // base64 格式

    if (!image || !image.startsWith('data:image/')) {
      return res.status(400).json({ error: '无效的图片格式' });
    }

    // 检查图片大小（限制 5MB base64）
    if (image.length > 5 * 1024 * 1024) {
      return res.status(400).json({ error: '图片大小不能超过 5MB' });
    }

    // 解析 base64 数据
    const matches = image.match(/^data:image\/(\w+);base64,(.+)$/);
    if (!matches) {
      return res.status(400).json({ error: '无效的 base64 图片格式' });
    }

    const ext = matches[1] === 'jpeg' ? 'jpg' : matches[1];
    const buffer = Buffer.from(matches[2], 'base64');
    const filename = `login-bg-${Date.now()}.${ext}`;
    const filepath = path.join(uploadsDir, filename);

    // 写入文件
    fs.writeFileSync(filepath, buffer);

    // 数据库存储相对路径（通过 /uploads/ 路由访问）
    const dbPath = `/uploads/${filename}`;
    const db = getDb();
    await ensureSettingsTable(db);
    const keyCol = getSettingsKeyColumn(db);

    const upsertSqlImg = db.type === 'mysql'
      ? `INSERT INTO system_settings (${keyCol}, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON DUPLICATE KEY UPDATE value=VALUES(value), updated_at=CURRENT_TIMESTAMP`
      : `INSERT INTO system_settings (${keyCol}, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ON CONFLICT(${keyCol}) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`;
    await db.prepare(upsertSqlImg).run('login_bg_image', dbPath);

    invalidateCache('login-style');

    await logAudit({
      ...getAuditContext(req),
      action: ACTIONS.SETTINGS_IMAGE_UPLOAD,
      resourceType: 'setting',
      details: { filename, url: dbPath }
    });

    res.json({ success: true, url: dbPath });
  } catch (e) {
    console.error('[Settings] 上传图片失败:', e);
    res.status(500).json({ error: '上传失败' });
  }
});

// 删除登录背景图片
router.delete('/login-style/image', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const db = getDb();
    await ensureSettingsTable(db);
    const keyCol = getSettingsKeyColumn(db);
    await db.prepare(`DELETE FROM system_settings WHERE ${keyCol} = ?`).run('login_bg_image');
    invalidateCache('login-style');

    await logAudit({
      ...getAuditContext(req),
      action: ACTIONS.SETTINGS_IMAGE_DELETE,
      resourceType: 'setting'
    });

    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: '删除失败' });
  }
});

// 发送 SMTP 测试邮件
router.post('/smtp/test', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const { to } = req.body;
    const target = String(to || '').trim();
    if (!target || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) {
      return res.status(400).json({ error: '请输入有效的测试收件邮箱' });
    }

    try {
      const limitInfo = await enforceRateLimit({
        namespace: 'mail:smtp-test',
        keyParts: [req.user?.sub || getClientIp(req), target],
        limit: SMTP_TEST_RATE_LIMIT_MAX,
        windowSeconds: SMTP_TEST_RATE_LIMIT_WINDOW
      });
      setRateLimitHeaders(res, limitInfo);
    } catch (e) {
      if (e.status === 429) {
        return sendRateLimitError(res, e, `测试邮件发送过于频繁，请 ${e.retryAfter} 秒后再试`);
      }
      console.error('[Settings] SMTP 测试频率校验失败:', e.message);
      return res.status(500).json({ error: '邮件发送频率校验失败，请稍后重试' });
    }

    await verifySmtp();
    const info = await sendMail({
      to: target,
      subject: 'SSO SMTP 测试邮件',
      text: '这是一封来自 SSO 系统的 SMTP 测试邮件。如果你收到此邮件，说明邮件配置可用。',
      html: `
        <div style="font-family:Arial,'Microsoft YaHei',sans-serif;line-height:1.7;color:#1f2937;max-width:640px;margin:0 auto;padding:24px">
          <h2 style="margin:0 0 16px;color:#111827">SSO SMTP 测试邮件</h2>
          <p>如果你收到此邮件，说明 SMTP 邮件配置可用。</p>
          <p style="font-size:13px;color:#6b7280">发送时间：${new Date().toLocaleString('zh-CN', { hour12: false })}</p>
        </div>
      `
    });

    await logAudit({
      ...getAuditContext(req),
      action: ACTIONS.MAIL_TEST,
      resourceType: 'setting',
      details: { to: target, messageId: info.messageId || '' }
    });

    res.json({ success: true, message: '测试邮件已发送', messageId: info.messageId || null });
  } catch (e) {
    console.error('[Settings] SMTP 测试失败:', e.message);
    res.status(500).json({ error: e.message || '测试邮件发送失败' });
  }
});

// 获取单项设置（供其他模块调用）
router.get('/:key', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  await ensureSettingsTable(db);

  // 白名单校验：只允许查询 DEFAULT_SETTINGS 中存在的 key
  if (!(req.params.key in DEFAULT_SETTINGS)) {
    return res.status(404).json({ error: '设置项不存在' });
  }

  const keyCol = getSettingsKeyColumn(db);
  const row = await db.prepare(`SELECT value FROM system_settings WHERE ${keyCol} = ?`).get(req.params.key);
  const value = row ? row.value : (DEFAULT_SETTINGS[req.params.key] ?? null);

  // 隐藏敏感字段
  const secretKeys = ['smtp_pass', 'wechat_work_client_secret', 'wechat_work_sync_secret', 'feishu_app_secret', 'dingtalk_app_secret'];
  const displayValue = secretKeys.includes(req.params.key) && value ? '******' : value;

  res.json({ key: req.params.key, value: displayValue });
});

module.exports = router;
