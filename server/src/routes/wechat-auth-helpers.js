const { v4: uuidv4 } = require('uuid');
const jwt = require('jsonwebtoken');
const { getDb } = require('../models/db');
const { ensureSettingsTable, getSetting, getServerUrl, getClientUrl } = require('../models/settings');
const { logAudit, getAuditContext, ACTIONS } = require('../models/audit');

async function logWechatLoginSuccess(db, req, user, extraDetails = {}) {
  await db.prepare(`
    INSERT INTO login_logs (id, user_id, username, ip, user_agent, login_type, status, app_id, error_msg)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    uuidv4(),
    user.id,
    user.username,
    req.ip || req.headers['x-forwarded-for'] || 'unknown',
    req.get('user-agent'),
    'oauth_wechat',
    'success',
    null,
    null
  );

  await logAudit({
    ...getAuditContext(req),
    userId: user.id,
    username: user.display_name,
    action: ACTIONS.LOGIN,
    resourceType: 'auth',
    resourceId: user.id,
    details: { method: 'wechat', loginType: 'oauth_wechat', ...extraDetails }
  });
}

function isRealContactEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  if (!email) return false;
  if (email.endsWith('@wecom.noemail') || email.endsWith('@sso-wecom.local') || email.endsWith('@wechat.local')) return false;
  return /^([A-Za-z0-9_.\-\u4e00-\u9fa5])+@([A-Za-z0-9_.-])+\.([A-Za-z]{2,8})$/.test(email);
}

function normalizePhoneNumber(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 13 && digits.startsWith('86')) return digits.slice(2);
  return digits;
}

function isValidPhoneNumber(value) {
  const phoneReg = /^1(?:3\d|4[014-9]|5[0-35-9]|6[257]|7[0-8]|8\d|9[0-35-9])\d{8}$/;
  return phoneReg.test(normalizePhoneNumber(value));
}

// 检查用户是否同时有邮箱和手机号
async function userHasContactInfo(db, userId) {
  const user = await db.prepare('SELECT email, phone, display_name, username, wechat_userid FROM users WHERE wechat_userid = ? OR id = ? LIMIT 1').get(userId, userId);
  if (!user) {
    console.log('[WeChat Contact] user not found', { userId });
    return false;
  }
  const hasEmail = isRealContactEmail(user.email);
  const hasPhone = isValidPhoneNumber(user.phone);
  console.log('[WeChat Contact] check result', {
    userId,
    wechat_userid: user.wechat_userid || null,
    username: user.username || null,
    display_name: user.display_name || null,
    email: user.email || null,
    phone: user.phone || null,
    hasEmail,
    hasPhone,
    readyForLogin: hasEmail && hasPhone
  });
  return hasEmail && hasPhone;
}

// 发送企业微信应用消息给用户
async function sendWechatAuthMessage(db, userId, authUrl) {
  try {
    const corpId = await getSetting(db, 'wechat_work_corp_id');
    const secret = await getSetting(db, 'wechat_work_client_secret');
    const agentId = await getSetting(db, 'wechat_work_agent_id');

    const tokenRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${corpId}&corpsecret=${secret}`);
    const tokenData = await tokenRes.json();
    if (tokenData.errcode !== 0) {
      console.error('[WeChat Message] gettoken failed:', tokenData);
      return false;
    }

    const msgRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=${tokenData.access_token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        touser: userId,
        msgtype: 'text',
        agentid: parseInt(agentId),
        text: { content: `【SSO登录授权】请点击完成邮箱/手机号授权，完成后将自动登录：\n${authUrl}` }
      })
    });
    const msgData = await msgRes.json();
    console.log('[WeChat Message] send result:', JSON.stringify(msgData));
    return msgData.errcode === 0;
  } catch (e) {
    console.error('[WeChat Message] send failed:', e.message);
    return false;
  }
}

// 查询待登录状态（PC轮询用）
async function handlePendingStatus(req, res) {
  const { token } = req.query;
  if (!token) return res.json({ status: 'invalid' });

  const db = getDb();
  await ensureSettingsTable(db);
  const pending = await db.prepare('SELECT * FROM pending_oauth WHERE token = ? LIMIT 1').get(token);
  if (!pending) return res.json({ status: 'not_found' });

  // 检查是否过期
  if (new Date(pending.expires_at) < new Date()) {
    await db.prepare('UPDATE pending_oauth SET status = ? WHERE id = ?').run('expired', pending.id);
    return res.json({ status: 'expired' });
  }

  // 检查是否已完成
  if (pending.status === 'completed') {
    const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(pending.user_id);
    if (!user) return res.json({ status: 'error' });

    await db.prepare('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?').run(user.id);

    const jwtToken = jwt.sign(
      { sub: user.id, username: user.username, email: user.email, displayName: user.display_name, role: user.role },
      process.env.JWT_SECRET || 'sso-jwt-secret',
      { expiresIn: '24h' }
    );

    // 删除pending记录
    await db.prepare('DELETE FROM pending_oauth WHERE id = ?').run(pending.id);

    return res.json({
      status: 'completed',
      token: jwtToken,
      user: { id: user.id, username: user.username, email: user.email, displayName: user.display_name, role: user.role }
    });
  }

  if (pending.status === 'incomplete') {
    return res.json({ status: 'incomplete', message: '企业微信授权未获取到有效邮箱和手机号，请检查企业微信通讯录字段权限后重新扫码' });
  }

  return res.json({ status: 'pending' });
}


// 手机端OAuth入口（snsapi_privateinfo，获取邮箱/手机号）
async function handleWechatWorkMobile(req, res) {
  const { pending_token } = req.query;
  const db = getDb();
  await ensureSettingsTable(db);
  const corpId = await getSetting(db, 'wechat_work_corp_id');
  const agentId = await getSetting(db, 'wechat_work_agent_id');
  const enabled = await getSetting(db, 'wechat_work_enabled');
  const CLIENT_URL = await getClientUrl(db);
  const SERVER_URL = await getServerUrl(db);

  if (!corpId || !agentId || enabled !== '1') {
    return res.redirect(`${CLIENT_URL}/login?oauth_error=wechat_not_configured`);
  }

  const state = uuidv4();
  if (req.session) {
    req.session.wechat_mobile_oauth_state = state;
  }
  const callbackUrl = encodeURIComponent(`${SERVER_URL}/oauth/wechat-work-mobile/callback?pending_token=${pending_token || ''}`);
  // 手机端OAuth，使用snsapi_privateinfo获取敏感信息
  const oauthUrl = `https://open.weixin.qq.com/connect/oauth2/authorize?appid=${corpId}&redirect_uri=${callbackUrl}&response_type=code&scope=snsapi_privateinfo&agentid=${agentId}&state=${state}#wechat_redirect`;

  res.redirect(oauthUrl);
}

// 手机端OAuth回调（获取邮箱/手机号）
async function handleWechatWorkMobileCallback(req, res) {
  const { code, pending_token, state } = req.query;
  const db = getDb();
  await ensureSettingsTable(db);
  const CLIENT_URL = await getClientUrl(db);

  if (!code) {
    return res.send('<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="text-align:center;padding:50px;font-family:sans-serif"><h2 style="color:#E53E3E">授权失败</h2><p>请返回重试</p></body></html>');
  }

  if (!state || !req.session || state !== req.session.wechat_mobile_oauth_state) {
    return res.redirect(`${CLIENT_URL}/login?oauth_error=wechat_state_mismatch`);
  }
  delete req.session.wechat_mobile_oauth_state;

  try {
    const corpId = await getSetting(db, 'wechat_work_corp_id');
    const secret = await getSetting(db, 'wechat_work_client_secret');

    const tokenRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${corpId}&corpsecret=${secret}`);
    const tokenData = await tokenRes.json();
    if (tokenData.errcode !== 0) {
      console.error('[WeChat Mobile OAuth] gettoken failed:', tokenData);
      return res.send('<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="text-align:center;padding:50px;font-family:sans-serif"><h2 style="color:#E53E3E">授权失败</h2><p>获取token失败</p></body></html>');
    }

    const userRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/user/getuserinfo?access_token=${tokenData.access_token}&code=${code}`);
    const userData = await userRes.json();
    console.log('[WeChat Mobile OAuth] user_info:', JSON.stringify(userData));

    if (!userData.UserId) {
      return res.send('<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="text-align:center;padding:50px;font-family:sans-serif"><h2 style="color:#E53E3E">授权失败</h2><p>获取用户信息失败</p></body></html>');
    }

    const userId = userData.UserId;
    const userTicket = userData.user_ticket || '';

    // 获取敏感信息
    let sensitiveData = {};
    if (userTicket) {
      const sensitiveRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/auth/getuserdetail?access_token=${tokenData.access_token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user_ticket: userTicket })
      });
      const sensitiveResult = await sensitiveRes.json();
      console.log('[WeChat Mobile OAuth] sensitive detail:', JSON.stringify(sensitiveResult));
      if (sensitiveResult.errcode === 0) {
        sensitiveData = sensitiveResult;
      }
    }

    // 更新用户邮箱/手机号
    const email = String(sensitiveData.biz_mail || '').trim().toLowerCase();
    const phone = String(sensitiveData.mobile || '').trim();

    if (email || phone) {
      const updates = [];
      const params = [];
      if (email) { updates.push('email = ?'); params.push(email); }
      if (phone) { updates.push('phone = ?'); params.push(phone); }
      params.push(userId);
      if (updates.length > 0) {
        await db.prepare(`UPDATE users SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE wechat_userid = ?`).run(...params);
      }
    }

    // 手机授权完成后，再检查邮箱和手机号是否都齐全；不齐全则继续 pending
    const userAfterUpdate = await db.prepare('SELECT email, phone FROM users WHERE wechat_userid = ? OR id = ? LIMIT 1').get(userId, userId);
    const hasEmail = isRealContactEmail(userAfterUpdate?.email);
    const hasPhone = isValidPhoneNumber(userAfterUpdate?.phone);
    const readyForLogin = hasEmail && hasPhone;
    console.log('[WeChat Mobile OAuth] post-verify gate', {
      userId,
      pending_token: pending_token || null,
      email: userAfterUpdate?.email || null,
      phone: userAfterUpdate?.phone || null,
      hasEmail,
      hasPhone,
      readyForLogin
    });

    if (pending_token && readyForLogin) {
      await db.prepare('UPDATE pending_oauth SET status = ? WHERE token = ? AND status = ?').run('completed', pending_token, 'pending');

      const user = await db.prepare('SELECT * FROM users WHERE wechat_userid = ? OR id = ? LIMIT 1').get(userId, userId);
      if (user) {
        await db.prepare('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?').run(user.id);
        await logWechatLoginSuccess(db, req, user, { pendingToken: pending_token });
      }
    } else if (pending_token && !readyForLogin) {
      await db.prepare('UPDATE pending_oauth SET status = ? WHERE token = ? AND status = ?').run('incomplete', pending_token, 'pending');
    }

    const message = readyForLogin ? '邮箱和手机号已获取，请返回电脑完成登录' : '未获取到有效邮箱和手机号，请检查企业微信字段权限后重新扫码';

    res.send(`
      <html>
        <head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
        <body style="text-align:center;padding:50px;font-family:sans-serif">
          <h2 style="color:#07C160">✅ 授权成功</h2>
          <p>${message}</p>
          <p style="color:#999;font-size:14px">此页面可以关闭</p>
        </body>
      </html>
    `);
  } catch (err) {
    console.error('[WeChat Mobile OAuth]', err.message);
    res.send('<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="text-align:center;padding:50px;font-family:sans-serif"><h2 style="color:#E53E3E">授权失败</h2><p>请返回重试</p></body></html>');
  }
}

module.exports = {
  userHasContactInfo,
  sendWechatAuthMessage,
  handlePendingStatus,
  handleWechatWorkMobile,
  handleWechatWorkMobileCallback
};
