const express = require('express');
const speakeasy = require('speakeasy');
const QRCode = require('qrcode');
const { getDb } = require('../models/db');
const { authMiddleware } = require('../middleware/auth');
const { logAudit, getAuditContext, ACTIONS } = require('../models/audit');

const router = express.Router();

// 生成 TOTP 密钥和二维码
router.post('/setup', authMiddleware, async (req, res) => {
  const db = getDb();
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.sub);

  if (!user) {
    return res.status(404).json({ error: '用户不存在' });
  }

  const secret = speakeasy.generateSecret({
    name: `SSO (${user.email})`,
    issuer: '企业 SSO 登录中心',
    length: 20
  });

  // 暂存 secret（未验证前不启用）
  await db.prepare('UPDATE users SET mfa_secret = ?, mfa_enabled = 0, totp_verified = 0 WHERE id = ?')
    .run(secret.base32, user.id);

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.MFA_SETUP,
    resourceType: 'mfa',
    resourceId: user.id,
    details: { username: user.username }
  });

  const qrCodeDataUrl = await QRCode.toDataURL(secret.otpauth_url);

  res.json({
    secret: secret.base32,
    qrCode: qrCodeDataUrl,
    otpauthUrl: secret.otpauth_url,
    message: '请使用 Google Authenticator 或 Microsoft Authenticator 扫码'
  });
});

// 验证并启用 MFA
router.post('/enable', authMiddleware, async (req, res) => {
  const { token } = req.body;
  const db = getDb();
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.sub);

  if (!user || !user.mfa_secret) {
    return res.status(400).json({ error: '请先设置 MFA', code: 'MFA_NOT_SETUP' });
  }

  const verified = speakeasy.totp.verify({
    secret: user.mfa_secret,
    encoding: 'base32',
    token,
    window: 2
  });

  if (!verified) {
    return res.status(401).json({ error: '验证码错误，请重新输入', code: 'INVALID_TOKEN' });
  }

  await db.prepare('UPDATE users SET mfa_enabled = 1, totp_verified = 1 WHERE id = ?').run(user.id);

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.MFA_ENABLE,
    resourceType: 'mfa',
    resourceId: user.id,
    details: { username: user.username }
  });

  res.json({ success: true, message: 'MFA 已成功启用' });
});

// 禁用 MFA
router.post('/disable', authMiddleware, async (req, res) => {
  const { token } = req.body;
  const db = getDb();
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.sub);

  if (!user || !user.mfa_enabled) {
    return res.status(400).json({ error: 'MFA 未启用' });
  }

  const verified = speakeasy.totp.verify({
    secret: user.mfa_secret,
    encoding: 'base32',
    token,
    window: 2
  });

  if (!verified) {
    return res.status(401).json({ error: '验证码错误', code: 'INVALID_TOKEN' });
  }

  await db.prepare('UPDATE users SET mfa_enabled = 0, totp_verified = 0, mfa_secret = NULL WHERE id = ?').run(user.id);

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.MFA_DISABLE,
    resourceType: 'mfa',
    resourceId: user.id,
    details: { username: user.username }
  });

  res.json({ success: true, message: 'MFA 已禁用' });
});

// 查询 MFA 状态
router.get('/status', authMiddleware, async (req, res) => {
  const db = getDb();
  const user = await db.prepare('SELECT mfa_enabled, totp_verified FROM users WHERE id = ?').get(req.user.sub);
  res.json({
    mfaEnabled: !!(user && user.mfa_enabled),
    totpVerified: !!(user && user.totp_verified)
  });
});

module.exports = router;
