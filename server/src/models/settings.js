// 默认系统配置（与 settings.js 保持同步）
const DEFAULT_SETTINGS = {
  site_name: 'SSO 统一登录系统',
  site_logo: '',
  login_bg: '',
  allow_register: '1',
  register_email_verification_required: '1',
  allow_profile_contact_edit: '1',
  allow_profile_email_edit: '1',
  allow_profile_phone_edit: '1',
  mfa_required: '0',
  session_timeout: '7200',
  password_min_length: '8',
  password_require_special: '1',
  max_login_attempts: '5',
  lockout_duration: '300',
  smtp_host: '',
  smtp_port: '465',
  smtp_secure: '1',
  smtp_user: '',
  smtp_pass: '',
  smtp_from: '',
  smtp_from_name: 'SSO 安全通知',
  smtp_reply_to: '',
  smtp_enabled: '0',

  // ─── 登录界面样式 ───
  login_bg_type: 'gradient',     // 'gradient' | 'color' | 'image'
  login_bg_color: '#667eea',     // 纯色背景色
  login_bg_image: '',            // 图片URL或base64
  login_bg_image_side: 'right',  // 'left' | 'right' 图片显示在哪侧

  // ─── 服务地址配置 ───
  server_protocol: 'http',
  server_host: 'localhost',
  server_port: '3001',
  client_protocol: 'http',
  client_host: 'localhost',
  client_port: '5173',

  // ─── 第三方 OAuth 配置 ───
  // 企业微信
  wechat_work_enabled: '0',
  wechat_work_corp_id: '',
  wechat_work_agent_id: '',
  wechat_work_client_id: '',
  wechat_work_client_secret: '',
  wechat_work_sync_secret: '',

  // 飞书
  feishu_enabled: '0',
  feishu_app_id: '',
  feishu_app_secret: '',

  // 钉钉
  dingtalk_enabled: '0',
  dingtalk_app_key: '',
  dingtalk_app_secret: '',

  // ─── 日志保留策略 ───
  audit_log_retention_days: '90',      // 审计日志保留天数（0=永不过期）
  login_log_retention_days: '180',     // 登录日志保留天数（0=永不过期）
  log_cleanup_enabled: '1',            // 是否启用自动清理
  log_cleanup_cron: '0 3 * * *',       // 清理定时任务（默认每天凌晨3点）
};

const ENV_FALLBACKS = {
  wechat_work_enabled: () => process.env.WECHAT_WORK_ENABLED,
  wechat_work_corp_id: () => process.env.WECHAT_WORK_CORP_ID,
  wechat_work_agent_id: () => process.env.WECHAT_WORK_AGENT_ID,
  wechat_work_client_id: () => process.env.WECHAT_WORK_CLIENT_ID,
  wechat_work_client_secret: () => process.env.WECHAT_WORK_CLIENT_SECRET || process.env.WECHAT_WORK_SECRET,
  wechat_work_sync_secret: () => process.env.WECHAT_WORK_SYNC_SECRET,
  feishu_app_id: () => process.env.FEISHU_APP_ID,
  feishu_app_secret: () => process.env.FEISHU_APP_SECRET,
  dingtalk_app_key: () => process.env.DINGTALK_APP_KEY,
  dingtalk_app_secret: () => process.env.DINGTALK_APP_SECRET
};

function normalizeSettingValue(value) {
  if (value === null || value === undefined) return '';
  const normalized = String(value).trim();
  if (!normalized) return '';
  if (normalized === 'null' || normalized === 'undefined') return '';
  // 忽略示例占位符，避免 .env 里的 your_secret / your_corp_id 误入正式流程
  if (/^your[_-][a-z0-9_\-]+$/i.test(normalized)) return '';
  return normalized;
}

async function ensureSettingsTable(db) {
  if (db.type === 'mysql') {
    await db.exec(`
      CREATE TABLE IF NOT EXISTS system_settings (
        \`key\` VARCHAR(255) PRIMARY KEY,
        value TEXT,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);
    return;
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS system_settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
}

function getSettingsKeyColumn(db) {
  return db.type === 'mysql' ? '`key`' : 'key';
}

async function getSettingsMap(db, whereClause = '', params = []) {
  const keyColumn = getSettingsKeyColumn(db);
  const rows = await db.prepare(`SELECT ${keyColumn} AS setting_key, value FROM system_settings${whereClause}`).all(...params);
  const settings = {};
  rows.forEach(r => { settings[r.setting_key] = r.value; });
  return settings;
}

// 从数据库获取单项设置（带默认值回退）
async function getSetting(db, key) {
  const keyColumn = getSettingsKeyColumn(db);
  const row = await db.prepare(`SELECT value FROM system_settings WHERE ${keyColumn} = ?`).get(key);
  const dbValue = row ? normalizeSettingValue(row.value) : '';
  if (dbValue) return dbValue;

  const envValue = ENV_FALLBACKS[key] ? normalizeSettingValue(ENV_FALLBACKS[key]()) : '';
  if (envValue) return envValue;

  const defaultValue = DEFAULT_SETTINGS[key];
  return defaultValue ?? null;
}

function buildUrl(protocol, host, port) {
  const normalizedProtocol = protocol || 'http';
  const normalizedHost = host || 'localhost';
  const normalizedPort = String(port || '').trim();

  if (!normalizedPort ||
      (normalizedProtocol === 'http' && normalizedPort === '80') ||
      (normalizedProtocol === 'https' && normalizedPort === '443')) {
    return `${normalizedProtocol}://${normalizedHost}`;
  }

  return `${normalizedProtocol}://${normalizedHost}:${normalizedPort}`;
}

// 获取 SSO 服务器地址（如 http://localhost:3001 或 https://sso.example.com）
async function getServerUrl(db) {
  const protocol = await getSetting(db, 'server_protocol') || (process.env.ENABLE_HTTPS === 'true' ? 'https' : 'http');
  const host = await getSetting(db, 'server_host') || 'localhost';
  const port = await getSetting(db, 'server_port') || (protocol === 'https' ? (process.env.HTTPS_PORT || '3443') : '3001');
  return buildUrl(protocol, host, port);
}

// 获取前端客户端地址（如 http://localhost:5173 或 https://sso.example.com）
async function getClientUrl(db) {
  const protocol = await getSetting(db, 'client_protocol') || 'http';
  const host = await getSetting(db, 'client_host') || 'localhost';
  const port = await getSetting(db, 'client_port') || '5173';
  return buildUrl(protocol, host, port);
}

module.exports = { DEFAULT_SETTINGS, ensureSettingsTable, getSetting, getServerUrl, getClientUrl, getSettingsKeyColumn, getSettingsMap };
