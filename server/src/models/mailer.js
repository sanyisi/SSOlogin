const nodemailer = require('nodemailer');
const { getDb } = require('./db');
const { ensureSettingsTable, getSetting, getClientUrl } = require('./settings');

function normalizeBoolean(value, defaultValue = false) {
  if (value === undefined || value === null || value === '') return defaultValue;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

async function getMailSettings(db = getDb()) {
  await ensureSettingsTable(db);
  const keys = [
    'smtp_host', 'smtp_port', 'smtp_secure', 'smtp_user', 'smtp_pass',
    'smtp_from', 'smtp_from_name', 'smtp_reply_to', 'smtp_enabled'
  ];
  const settings = {};
  for (const key of keys) {
    settings[key] = await getSetting(db, key);
  }
  return settings;
}

function assertMailConfigured(settings) {
  if (settings.smtp_enabled === '0') {
    throw new Error('SMTP 邮件功能未启用');
  }
  if (!settings.smtp_host || !settings.smtp_port || !settings.smtp_from) {
    throw new Error('SMTP 配置不完整，请填写服务器、端口和发件人地址');
  }
}

function createTransport(settings) {
  assertMailConfigured(settings);
  const port = parseInt(settings.smtp_port || '465', 10);
  const secure = settings.smtp_secure
    ? normalizeBoolean(settings.smtp_secure, port === 465)
    : port === 465;

  const auth = settings.smtp_user || settings.smtp_pass
    ? { user: settings.smtp_user || settings.smtp_from, pass: settings.smtp_pass || '' }
    : undefined;

  return nodemailer.createTransport({
    host: settings.smtp_host,
    port,
    secure,
    auth,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000
  });
}

function getFromAddress(settings) {
  const from = settings.smtp_from || settings.smtp_user;
  const name = settings.smtp_from_name || 'SSO 安全通知';
  return name ? `"${String(name).replace(/"/g, '')}" <${from}>` : from;
}

async function sendMail({ to, subject, html, text, replyTo }) {
  const db = getDb();
  const settings = await getMailSettings(db);
  const transporter = createTransport(settings);
  const info = await transporter.sendMail({
    from: getFromAddress(settings),
    to,
    subject,
    html,
    text,
    replyTo: replyTo || settings.smtp_reply_to || undefined
  });
  return info;
}

async function verifySmtp() {
  const settings = await getMailSettings();
  const transporter = createTransport(settings);
  await transporter.verify();
  return true;
}

async function buildPasswordResetMail(user, resetToken) {
  const db = getDb();
  const clientUrl = await getClientUrl(db);
  const resetUrl = `${clientUrl.replace(/\/$/, '')}/reset-password?token=${encodeURIComponent(resetToken)}`;
  const displayName = user.display_name || user.username;
  return {
    subject: 'SSO 账号密码重置',
    text: `你好 ${displayName}，请在 30 分钟内打开以下链接重置密码：${resetUrl}。如果不是你本人操作，请忽略此邮件。`,
    html: `
      <div style="font-family:Arial,'Microsoft YaHei',sans-serif;line-height:1.7;color:#1f2937;max-width:640px;margin:0 auto;padding:24px">
        <h2 style="margin:0 0 16px;color:#111827">SSO 账号密码重置</h2>
        <p>你好，${displayName}：</p>
        <p>我们收到了你的密码重置请求。请点击下面的按钮在 <strong>30 分钟</strong> 内完成重置。</p>
        <p style="margin:24px 0">
          <a href="${resetUrl}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600">重置密码</a>
        </p>
        <p style="font-size:13px;color:#6b7280">如果按钮无法打开，请复制以下链接到浏览器：</p>
        <p style="font-size:13px;color:#4f46e5;word-break:break-all">${resetUrl}</p>
        <p style="font-size:13px;color:#991b1b">如果不是你本人操作，请忽略此邮件，并及时联系管理员。</p>
      </div>
    `
  };
}

async function sendPasswordResetMail(user, resetToken) {
  const mail = await buildPasswordResetMail(user, resetToken);
  return sendMail({ to: user.email, ...mail });
}

async function sendSecurityNoticeMail(user, { subject, message, ip, userAgent }) {
  const displayName = user.display_name || user.username;
  return sendMail({
    to: user.email,
    subject,
    text: `${displayName}，${message}\nIP：${ip || 'unknown'}\n设备：${userAgent || 'unknown'}`,
    html: `
      <div style="font-family:Arial,'Microsoft YaHei',sans-serif;line-height:1.7;color:#1f2937;max-width:640px;margin:0 auto;padding:24px">
        <h2 style="margin:0 0 16px;color:#111827">${subject}</h2>
        <p>你好，${displayName}：</p>
        <p>${message}</p>
        <div style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:8px;padding:12px 14px;font-size:13px;color:#4b5563">
          <div><strong>IP：</strong>${ip || 'unknown'}</div>
          <div><strong>设备：</strong>${userAgent || 'unknown'}</div>
          <div><strong>时间：</strong>${new Date().toLocaleString('zh-CN', { hour12: false })}</div>
        </div>
      </div>
    `
  });
}

async function sendEmailVerificationCodeMail(user, email, code, options = {}) {
  const displayName = user.display_name || user.username;
  const scene = options.scene === 'register' ? 'register' : 'default';
  const subject = scene === 'register' ? '注册账号验证' : 'SSO 邮箱验证码';
  const title = scene === 'register' ? '注册账号验证' : 'SSO 邮箱验证码';
  const introText = scene === 'register'
    ? '你正在注册 SSO 账号，请在页面中输入以下验证码完成验证：'
    : '你正在设置 SSO 账号邮箱，请在页面中输入以下验证码完成确认：';

  return sendMail({
    to: email,
    subject,
    text: `${displayName}，你的验证码是：${code}。验证码 10 分钟内有效，如果不是你本人操作，请忽略此邮件。`,
    html: `
      <div style="font-family:Arial,'Microsoft YaHei',sans-serif;line-height:1.7;color:#1f2937;max-width:640px;margin:0 auto;padding:24px">
        <h2 style="margin:0 0 16px;color:#111827">${title}</h2>
        <p>你好，${displayName}：</p>
        <p>${introText}</p>
        <div style="font-size:28px;font-weight:700;letter-spacing:6px;color:#4f46e5;background:#f5f7ff;border:1px solid #dbe2ff;border-radius:10px;padding:14px 18px;text-align:center;margin:20px 0">${code}</div>
        <p style="font-size:13px;color:#6b7280">验证码 <strong>10 分钟</strong> 内有效。</p>
        <p style="font-size:13px;color:#991b1b">如果不是你本人操作，请忽略此邮件，并及时联系管理员。</p>
      </div>
    `
  });
}

module.exports = {
  getMailSettings,
  assertMailConfigured,
  sendMail,
  verifySmtp,
  sendPasswordResetMail,
  sendSecurityNoticeMail,
  sendEmailVerificationCodeMail
};
