const express = require('express');
const { v4: uuidv4 } = require('uuid');
const jwt = require('jsonwebtoken');
const { getDb } = require('../models/db');
const { ensureSettingsTable, DEFAULT_SETTINGS, getSetting, getServerUrl, getClientUrl } = require('../models/settings');
const { logAudit, getAuditContext, ACTIONS } = require('../models/audit');
const { userHasContactInfo, sendWechatAuthMessage, handlePendingStatus, handleWechatWorkMobile, handleWechatWorkMobileCallback } = require('./wechat-auth-helpers');

const router = express.Router();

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
      data.loginType || 'oauth',
      data.status || 'success',
      data.appId || null,
      data.errorMsg || null
    );
  } catch (e) {
    console.error('[OAuth] 璁板綍鐧诲綍鏃ュ織澶辫触:', e.message);
  }
}

async function logOAuthFailure(db, req, loginType, username, errorMsg, userId = null) {
  await logLogin(db, {
    userId,
    username,
    ip: req.ip || req.headers['x-forwarded-for'] || 'unknown',
    userAgent: req.get('user-agent'),
    loginType,
    status: 'failed',
    errorMsg
  });
}

async function logOAuthSuccess(db, req, user, loginType, provider, extraDetails = {}) {
  await logLogin(db, {
    userId: user.id,
    username: user.username,
    ip: req.ip || req.headers['x-forwarded-for'] || 'unknown',
    userAgent: req.get('user-agent'),
    loginType,
    status: 'success'
  });

  await logAudit({
    ...getAuditContext(req),
    userId: user.id,
    username: user.display_name,
    action: ACTIONS.LOGIN,
    resourceType: 'auth',
    resourceId: user.id,
    details: { method: provider, loginType, ...extraDetails }
  });
}

function normalizeText(value) {
  return String(value || '').trim();
}

function getWechatExtAttrValue(user, names) {
  const attrs = user?.extattr?.attrs;
  if (!Array.isArray(attrs)) return '';
  const nameSet = new Set(names.map(name => String(name).toLowerCase()));
  const matched = attrs.find(attr => nameSet.has(String(attr.name || '').toLowerCase()));
  if (!matched) return '';
  return matched.text?.value || matched.web?.url || matched.miniprogram?.appid || '';
}

function normalizeWechatEmployeeId(userId, detailData) {
  return getWechatExtAttrValue(detailData, ['学号', '工号', '员工编号', 'employee_id', 'student_id', 'student_no', '学籍号']) || detailData && detailData.userid || userId || '';
}

function normalizePhoneCandidate(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 13 && digits.startsWith('86')) return digits.slice(2);
  return digits;
}

function isValidPhoneCandidate(value) {
  const phone = normalizePhoneCandidate(value);
  return /^1(?:3\d|4[014-9]|5[0-35-9]|6[257]|7[0-8]|8\d|9[0-35-9])\d{8}$/.test(phone);
}

function uniqueValues(values) {
  return [...new Set(values.map(v => normalizeText(v)).filter(Boolean))];
}

function addCandidate(map, user) {
  if (user && user.id && !map.has(user.id)) map.set(user.id, user);
}

async function addUniqueFieldCandidate(db, candidates, field, value, label) {
  const finalValue = normalizeText(value);
  if (!finalValue) return;

  const rows = await db.prepare('SELECT * FROM users WHERE ' + field + ' = ?').all(finalValue);
  if (rows.length > 1) {
    throw new Error('企业微信账号按' + label + '匹配到多个本地用户，拒绝自动绑定。' + label + '=' + finalValue);
  }
  if (rows.length === 1) addCandidate(candidates, rows[0]);
}

async function findWechatLocalUser(db, opts) {
  const userId = opts.userId;
  const employeeId = opts.employeeId;
  const email = opts.email;
  const name = opts.name;
  const phone = opts.phone;

  const candidates = new Map();
  const ids = uniqueValues([userId, employeeId]);
  const finalEmail = normalizeText(email);
  const finalName = normalizeText(name);
  const finalPhone = normalizeText(phone);

  const connection = await db.prepare('SELECT * FROM oauth_connections WHERE provider = ? AND provider_id = ?').get('wechat', userId);
  if (connection) {
    const connectedUser = await db.prepare('SELECT * FROM users WHERE id = ?').get(connection.user_id);
    if (connectedUser) return connectedUser;
  }

  for (const id of ids) {
    await addUniqueFieldCandidate(db, candidates, 'wechat_userid', id, '企业微信UserId');
    await addUniqueFieldCandidate(db, candidates, 'employee_id', id, '工号/学号');
    await addUniqueFieldCandidate(db, candidates, 'username', id, '用户名');
  }

  await addUniqueFieldCandidate(db, candidates, 'email', finalEmail, '邮箱');
  await addUniqueFieldCandidate(db, candidates, 'phone', finalPhone, '手机号');

  if (candidates.size === 1) return [...candidates.values()][0];
  if (candidates.size > 1) {
    const exact = [...candidates.values()].find(u =>
      ids.includes(normalizeText(u.wechat_userid)) ||
      ids.includes(normalizeText(u.employee_id)) ||
      ids.includes(normalizeText(u.username)) ||
      normalizeText(u.email) === finalEmail ||
      normalizeText(u.phone) === finalPhone
    );
    if (exact) return exact;
    throw new Error('企业微信账号匹配到多个本地用户，拒绝自动创建新账号。UserId=' + userId + ', 工号=' + (employeeId || '空') + ', 名称=' + (finalName || '空'));
  }

  if (finalName) {
    const sameNameUsers = await db.prepare('SELECT * FROM users WHERE display_name = ? OR username = ?').all(finalName, finalName);
    if (sameNameUsers.length === 1) return sameNameUsers[0];
    if (sameNameUsers.length > 1) {
      const matchedById = sameNameUsers.find(u =>
        ids.includes(normalizeText(u.employee_id)) ||
        ids.includes(normalizeText(u.username)) ||
        ids.includes(normalizeText(u.wechat_userid))
      );
      if (matchedById) return matchedById;
      throw new Error('企业微信名称“' + finalName + '”匹配到多个本地用户，拒绝自动创建新账号，请先保证名称和工号唯一。');
    }
  }

  return null;
}

async function createUniqueWechatUsername(db, userId, employeeId, name) {
  const base = generateWechatUsername(userId, employeeId, name);
  let username = base;
  let counter = 1;

  while (await db.prepare('SELECT id FROM users WHERE username = ? LIMIT 1').get(username)) {
    const suffix = counter === 1 ? userId : `${userId}_${counter}`;
    username = generateWechatUsername(suffix, `${base}_${counter}`, name);
    counter++;
    if (counter > 20) username = `wechat_${uuidv4().slice(0, 8)}`;
    if (counter > 25) break;
  }

  return username;
}

function generateWechatUsername(userId, employeeId, name) {
  const candidates = uniqueValues([employeeId, userId, name]).map(value => value.replace(/[^a-zA-Z0-9._@-]/g, ''));
  return candidates.find(Boolean) || `wechat_${uuidv4().slice(0, 8)}`;
}

function buildWechatProfile(userData, detailData, extra = {}) {
  const profile = {
    oauth: userData,
    detail: detailData || null,
    contact: extra.contact || null,
    resolvedContact: extra.resolvedContact || null
  };

  return JSON.stringify(profile);
}

function isValidEmailCandidate(value) {
  const email = String(value || '').trim().toLowerCase();
  if (!email) return false;
  if (email.endsWith('@wecom.noemail') || email.endsWith('@sso-wecom.local') || email.endsWith('@wechat.local')) return false;
  return /^([A-Za-z0-9_.\-\u4e00-\u9fa5])+@([A-Za-z0-9_.-])+\.([A-Za-z]{2,8})$/.test(email);
}

function pickValidEmail(...values) {
  for (const value of values) {
    const email = String(value || '').trim().toLowerCase();
    if (isValidEmailCandidate(email)) return email;
  }
  return '';
}

function resolveWecomContact(detailData, fallbackUserId) {
  const raw = detailData || {};
  const sanitize = (value) => String(value || '').trim().replace(/^<|>$/g, '');
  const normalize = (value) => sanitize(value).toLowerCase();

  const bizMail = sanitize(raw.biz_mail);
  const email = sanitize(raw.email);
  const mobile = sanitize(raw.mobile);
  const telephone = sanitize(raw.telephone);
  const validEmailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  const pickEmail = bizMail || email;
  const finalEmail = pickValidEmail(bizMail, email)
    ? pickValidEmail(bizMail, email)
    : fallbackUserId
      ? `wechat_${fallbackUserId}@wecom.noemail`
      : '';

  const finalPhone = isValidPhoneCandidate(mobile) ? normalizePhoneCandidate(mobile) : isValidPhoneCandidate(telephone) ? normalizePhoneCandidate(telephone) : '';

  return {
    contact: {
      biz_mail: bizMail || '',
      email: email || '',
      mobile: mobile || '',
      telephone: telephone || ''
    },
    resolvedContact: {
      email: finalEmail,
      phone: finalPhone
    }
  };
}

// 鈹€鈹€鈹€ 椋炰功 OAuth 鐧诲綍鍏ュ彛 鈹€鈹€鈹€
router.get('/feishu', async (req, res) => {
  const db = getDb();
  await ensureSettingsTable(db);
  const appId = await getSetting(db, 'feishu_app_id');
  const appSecret = await getSetting(db, 'feishu_app_secret');
  const enabled = await getSetting(db, 'feishu_enabled');
  const CLIENT_URL = await getClientUrl(db);
  const SERVER_URL = await getServerUrl(db);

  if (!appId || !appSecret || enabled !== '1') {
    return res.redirect(`${CLIENT_URL}/login?oauth_error=feishu_not_configured`);
  }
  const state = uuidv4();
  // 姝ｇ‘鍐欏叆 session锛岀敤浜庡洖璋冩牎楠?  req.session.oauth_state = state;
  const callbackUrl = encodeURIComponent(process.env.FEISHU_CALLBACK_URL || `${SERVER_URL}/oauth/feishu/callback`);
  const url = `https://accounts.feishu.cn/open-apis/authen/v1/authorize?client_id=${appId}&redirect_uri=${callbackUrl}&state=${state}&response_type=code`;
  res.redirect(url);
});

// 鈹€鈹€鈹€ 椋炰功 OAuth 鍥炶皟 鈹€鈹€鈹€
router.get('/feishu/callback', async (req, res) => {
  const { code, state, error } = req.query;
  const db = getDb();
  await ensureSettingsTable(db);
  const CLIENT_URL = await getClientUrl(db);

  if (error || !code) {
    return res.redirect(`${CLIENT_URL}/login?oauth_error=feishu_denied`);
  }

  if (!state || state !== req.session.oauth_state) {
    console.warn('[Feishu OAuth] state mismatch, possible CSRF');
    return res.redirect(`${CLIENT_URL}/login?oauth_error=feishu_state_mismatch`);
  }
  delete req.session.oauth_state;

  try {
    const appId = await getSetting(db, 'feishu_app_id');
    const appSecret = await getSetting(db, 'feishu_app_secret');
    const SERVER_URL = await getServerUrl(db);
    const callbackUrl = process.env.FEISHU_CALLBACK_URL || `${SERVER_URL}/oauth/feishu/callback`;

    const tokenRes = await fetch('https://open.feishu.cn/open-apis/authen/v2/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: appId,
        client_secret: appSecret,
        code,
        redirect_uri: callbackUrl
      })
    });
    const tokenData = await tokenRes.json();
    const userAccessToken = tokenData.access_token || tokenData.data?.access_token;
    if (!userAccessToken) {
      console.error('[Feishu OAuth] failed to get user_access_token:', tokenData);
      return res.redirect(`${CLIENT_URL}/login?oauth_error=feishu_token_failed`);
    }

    const userRes = await fetch('https://open.feishu.cn/open-apis/authen/v1/user_info', {
      headers: { 'Authorization': `Bearer ${userAccessToken}`, 'Content-Type': 'application/json' }
    });
    const userData = await userRes.json();
    console.log('[Feishu OAuth] user_info:', JSON.stringify(userData));

    if (!userData.data || !userData.data.open_id) {
      return res.redirect(`${CLIENT_URL}/login?oauth_error=feishu_userinfo_failed`);
    }

    const feishuUser = userData.data;
    const openId = feishuUser.open_id;
    const unionId = feishuUser.union_id || openId;
    const name = feishuUser.name || feishuUser.en_name || '飞书用户';
    const avatar = feishuUser.avatar_url || feishuUser.avatar?.avatar_72 || '';
    const email = feishuUser.email || '';

    let connection = await db.prepare('SELECT * FROM oauth_connections WHERE provider = ? AND provider_id = ?').get('feishu', unionId);
    let user;

    if (connection) {
      user = await db.prepare('SELECT * FROM users WHERE id = ?').get(connection.user_id);
    } else {
      if (email) {
        user = await db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      }

      if (!user) {
        const newId = uuidv4();
        const username = `feishu_${unionId.slice(-8)}`;
        await db.prepare(`
          INSERT INTO users (id, username, email, display_name, avatar, source, password_manual)
          VALUES (?, ?, ?, ?, ?, 'feishu', 0)
        `).run(newId, username, email || `${username}@feishu.noemail`, name, avatar);
        user = await db.prepare('SELECT * FROM users WHERE id = ?').get(newId);
      }

      if (db.type === 'mysql') {
        await db.prepare('INSERT INTO oauth_connections (id, user_id, provider, provider_id, access_token, profile_data) VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE user_id=VALUES(user_id), provider=VALUES(provider), provider_id=VALUES(provider_id), access_token=VALUES(access_token), profile_data=VALUES(profile_data)').run(uuidv4(), user.id, 'feishu', unionId, userAccessToken, JSON.stringify(feishuUser));
      } else {
        await db.prepare(`
          INSERT OR REPLACE INTO oauth_connections (id, user_id, provider, provider_id, access_token, profile_data)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(uuidv4(), user.id, 'feishu', unionId, userAccessToken, JSON.stringify(feishuUser));
      }
    }

    if (!user) {
      return res.redirect(`${CLIENT_URL}/login?oauth_error=user_creation_failed`);
    }

    await db.prepare('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?').run(user.id);
    await logOAuthSuccess(db, req, user, 'oauth_feishu', 'feishu', { providerUserId: unionId });
    const token = jwt.sign(
      { sub: user.id, username: user.username, email: user.email, displayName: user.display_name, role: user.role },
      process.env.JWT_SECRET || 'sso-jwt-secret',
      { expiresIn: '24h' }
    );

    res.redirect(`${CLIENT_URL}/oauth/callback?token=${token}&provider=feishu`);
  } catch (err) {
    console.error('[Feishu OAuth]', err.message);
    res.redirect(`${CLIENT_URL}/login?oauth_error=feishu_error`);
  }
});

// 企业微信 Web 扫码登录入口，直接跳转到企业微信登录页
router.get('/wechat-work-qr', async (req, res) => {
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

  const callbackUrl = encodeURIComponent(process.env.WEWORK_CALLBACK_URL || `${SERVER_URL}/oauth/wechat-work/callback`);
  const state = uuidv4();
  req.session.oauth_state = state;
  // PC端扫码登录（snsapi_base，不支持获取邮箱/手机号）
  const qrUrl = `https://login.work.weixin.qq.com/wwlogin/sso/login?login_type=CorpApp&appid=${corpId}&agentid=${agentId}&redirect_uri=${callbackUrl}&state=${state}`;

  if (req.query.format === 'json' || req.query.embed === '1') {
    return res.json({ url: qrUrl });
  }

  res.redirect(qrUrl);
});

// 查询待登录状态（PC轮询用）
router.get('/pending-status', handlePendingStatus);

// 手机端OAuth入口（snsapi_privateinfo，获取邮箱/手机号）
router.get('/wechat-work-mobile', handleWechatWorkMobile);

// 手机端OAuth回调（获取邮箱/手机号）
router.get('/wechat-work-mobile/callback', handleWechatWorkMobileCallback);

// 浼佷笟寰俊 OAuth 鍥炶皟
router.get('/wechat-work/callback', async (req, res) => {
  const { code, state } = req.query;
  const db = getDb();
  await ensureSettingsTable(db);
  const CLIENT_URL = await getClientUrl(db);
  const SERVER_URL = await getServerUrl(db);

  if (!code) {
    return res.redirect(`${CLIENT_URL}/login?oauth_error=wechat_denied`);
  }

  // 企业微信扫码登录跨域场景下 session 不可靠，跳过 state 校验
  // state 仍由企业微信原样回传，可用于日志追踪
  if (state && req.session.oauth_state && state !== req.session.oauth_state) {
    console.warn('[WeChat Work OAuth] state mismatch (ignored for cross-domain)');
  }
  delete req.session.oauth_state;

  try {
    const corpId = await getSetting(db, 'wechat_work_corp_id');
    const secret = await getSetting(db, 'wechat_work_client_secret');

    // 鑾峰彇 access_token
    const tokenRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${corpId}&corpsecret=${secret}`);
    const tokenData = await tokenRes.json();
    if (tokenData.errcode !== 0) {
      console.error('[WeChat Work OAuth] gettoken failed:', tokenData);
      return res.redirect(`${CLIENT_URL}/login?oauth_error=wechat_error`);
    }

    // 鐢?code 鎹㈠彇鐢ㄦ埛韬唤
    const userRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/user/getuserinfo?access_token=${tokenData.access_token}&code=${code}`);
    const userData = await userRes.json();
    console.log('[WeChat Work OAuth] user_info:', JSON.stringify(userData));

    if (!userData.UserId) {
      console.error('[WeChat Work OAuth] no UserId returned:', userData);
      return res.redirect(`${CLIENT_URL}/login?oauth_error=wechat_error`);
    }

    const userId = userData.UserId;
    const userTicket = userData.user_ticket || '';

    // 获取用户基本详情
    let name = '企业微信用户', avatar = '', detailData = null;
    try {
      const detailRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/user/get?access_token=${tokenData.access_token}&userid=${userId}`);
      detailData = await detailRes.json();
      if (detailData.name) name = detailData.name;
      if (detailData.avatar) avatar = detailData.avatar;
    } catch (e) {
      console.warn('[WeChat Work OAuth] get user detail failed:', e.message);
    }

    // 用 user_ticket 获取敏感信息（邮箱、手机号等）
    let sensitiveData = {};
    if (userTicket) {
      try {
        const sensitiveRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/auth/getuserdetail?access_token=${tokenData.access_token}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ user_ticket: userTicket })
        });
        const sensitiveResult = await sensitiveRes.json();
        console.log('[WeChat Work OAuth] sensitive detail:', JSON.stringify(sensitiveResult));
        if (sensitiveResult.errcode === 0) {
          sensitiveData = sensitiveResult;
        }
      } catch (e) {
        console.warn('[WeChat Work OAuth] get sensitive detail failed:', e.message);
      }
    }

    // 合并基本详情和敏感信息，优先使用敏感信息中的邮箱/手机号
    const mergedDetail = { ...detailData, ...sensitiveData };
    const employeeId = normalizeWechatEmployeeId(userId, mergedDetail);
    const wecomContact = resolveWecomContact(mergedDetail, userId);
    const wecomEmail = wecomContact.resolvedContact.email;
    const wecomPhone = wecomContact.resolvedContact.phone;
    const validWecomEmail = isValidEmailCandidate(wecomEmail) ? wecomEmail : '';
    const validWecomPhone = isValidPhoneCandidate(wecomPhone) ? normalizePhoneCandidate(wecomPhone) : '';
    const finalEmail = validWecomEmail || (employeeId ? `${employeeId}@wecom.noemail` : `wechat_${userId}@wecom.noemail`);
    const phone = validWecomPhone;

    // 查找用户；存在则绑定，不存在则自动注册新账号
    let user = await findWechatLocalUser(db, { userId, employeeId, email: validWecomEmail, name, phone });
    if (user) {
      await db.prepare(`
        UPDATE users
        SET wechat_userid = ?, employee_id = COALESCE(NULLIF(employee_id, ''), ?), email = COALESCE(NULLIF(?, ''), email), display_name = ?, avatar = ?, phone = COALESCE(NULLIF(?, ''), phone), wechat_profile_data = ?, source = CASE WHEN source IS NULL OR source = '' THEN 'wechat' ELSE source END, password_manual = CASE WHEN password_manual = 1 THEN 1 ELSE 0 END, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(userId, employeeId || null, validWecomEmail || null, name, avatar, validWecomPhone || null, buildWechatProfile(userData, mergedDetail, wecomContact), user.id);
      user = await db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    } else {
      const newId = uuidv4();
      const username = await createUniqueWechatUsername(db, userId, employeeId, name);
      await db.prepare(`
        INSERT INTO users (id, username, email, display_name, avatar, source, employee_id, wechat_userid, phone, wechat_profile_data, password_manual)
        VALUES (?, ?, ?, ?, ?, 'wechat', ?, ?, ?, ?, 0)
      `).run(newId, username, finalEmail, name, avatar, employeeId || null, userId, wecomPhone || '', buildWechatProfile(userData, mergedDetail, wecomContact));
      user = await db.prepare('SELECT * FROM users WHERE id = ?').get(newId);
    }

    // 检查用户是否有邮箱/手机号；如果没有则进入手机授权流程，授权完成后再登录
    const hasContact = await userHasContactInfo(db, user.id);
    console.log('[WeChat Work OAuth] contact gate', {
      userId: user.id,
      username: user.username,
      displayName: user.display_name || null,
      hasContact
    });
    if (!hasContact) {
      console.log('[WeChat Work OAuth] user has no contact info, entering pending auth flow');
      const pendingToken = uuidv4().replace(/-/g, '');
      const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5分钟过期
      await db.prepare('INSERT INTO pending_oauth (id, user_id, wechat_userid, status, token, expires_at) VALUES (?, ?, ?, ?, ?, ?)').run(uuidv4(), user.id, userId, 'pending', pendingToken, expiresAt);

      const mobileAuthUrl = `${SERVER_URL}/oauth/wechat-work-mobile?pending_token=${pendingToken}`;
      const sent = await sendWechatAuthMessage(db, userId, mobileAuthUrl);
      console.log('[WeChat Work OAuth] auth message sent:', sent);
      if (!sent) {
        await logOAuthFailure(db, req, 'oauth_wechat', user.username || userId || '企业微信用户', '企业微信待授权：授权消息发送失败，已改为页面手动授权', user.id);
        return res.redirect(`${CLIENT_URL}/login?pending_token=${pendingToken}&status=waiting_auth&auth_message_sent=0`);
      }

      await logOAuthFailure(db, req, 'oauth_wechat', user.username || userId || '企业微信用户', '企业微信待授权：缺少有效邮箱或手机号，等待授权', user.id);
      return res.redirect(`${CLIENT_URL}/login?pending_token=${pendingToken}&status=waiting_auth&auth_message_sent=1`);
    }

    if (db.type === 'mysql') {
      await db.prepare('INSERT INTO oauth_connections (id, user_id, provider, provider_id, access_token, profile_data) VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE user_id=VALUES(user_id), provider=VALUES(provider), provider_id=VALUES(provider_id), access_token=VALUES(access_token), profile_data=VALUES(profile_data)').run(uuidv4(), user.id, 'wechat', userId, tokenData.access_token, buildWechatProfile(userData, detailData, wecomContact));
    } else {
      await db.prepare(`
        INSERT OR REPLACE INTO oauth_connections (id, user_id, provider, provider_id, access_token, profile_data)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(uuidv4(), user.id, 'wechat', userId, tokenData.access_token, buildWechatProfile(userData, detailData, wecomContact));
    }

    await db.prepare('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?').run(user.id);
    await logOAuthSuccess(db, req, user, 'oauth_wechat', 'wechat', { providerUserId: userId });
    const token = jwt.sign(
      { sub: user.id, username: user.username, email: user.email, displayName: user.display_name, role: user.role },
      process.env.JWT_SECRET || 'sso-jwt-secret',
      { expiresIn: '24h' }
    );

    res.redirect(`${CLIENT_URL}/oauth/callback?token=${token}&provider=wechat`);
  } catch (err) {
    console.error('[WeChat Work OAuth]', err.message);
    const encodedError = encodeURIComponent(err.message || 'wechat_error');
    res.redirect(`${CLIENT_URL}/login?oauth_error=wechat_error&message=${encodedError}`);
  }
});

// 閽夐拤 OAuth
router.get('/dingtalk', async (req, res) => {
  const db = getDb();
  await ensureSettingsTable(db);
  const appKey = await getSetting(db, 'dingtalk_app_key');
  const appSecret = await getSetting(db, 'dingtalk_app_secret');
  const enabled = await getSetting(db, 'dingtalk_enabled');
  const CLIENT_URL = await getClientUrl(db);
  const SERVER_URL = await getServerUrl(db);

  if (!appKey || !appSecret || enabled !== '1') {
    return res.redirect(`${CLIENT_URL}/login?oauth_error=dingtalk_not_configured`);
  }

  const state = uuidv4();
  // 姝ｇ‘鍐欏叆 session锛岀敤浜庡洖璋冩牎楠?  req.session.oauth_state = state;
  const callbackUrl = encodeURIComponent(process.env.DINGTALK_CALLBACK_URL || `${SERVER_URL}/oauth/dingtalk/callback`);
  const url = `https://login.dingtalk.com/oauth2/auth?client_id=${appKey}&redirect_uri=${callbackUrl}&response_type=code&scope=openid&state=${state}&prompt=consent`;
  res.redirect(url);
});

// 閽夐拤 OAuth 鍥炶皟
router.get('/dingtalk/callback', async (req, res) => {
  const { code, state, error } = req.query;
  const db = getDb();
  await ensureSettingsTable(db);
  const CLIENT_URL = await getClientUrl(db);

  if (error || !code) {
    return res.redirect(`${CLIENT_URL}/login?oauth_error=dingtalk_denied`);
  }

  // 鏍￠獙 state锛岄槻姝?CSRF
  if (!state || state !== req.session.oauth_state) {
    console.warn('[DingTalk OAuth] state mismatch, possible CSRF');
    return res.redirect(`${CLIENT_URL}/login?oauth_error=dingtalk_state_mismatch`);
  }
  delete req.session.oauth_state;

  try {
    const appKey = await getSetting(db, 'dingtalk_app_key');
    const appSecret = await getSetting(db, 'dingtalk_app_secret');

    // 浣跨敤鎺堟潈鐮佹崲鍙栫敤鎴风骇 userAccessToken
    const tokenRes = await fetch('https://api.dingtalk.com/v1.0/oauth2/userAccessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientId: appKey,
        clientSecret: appSecret,
        code,
        grantType: 'authorization_code'
      })
    });
    const tokenData = await tokenRes.json();
    if (!tokenData.accessToken) {
      console.error('[DingTalk OAuth] failed to get userAccessToken:', tokenData);
      return res.redirect(`${CLIENT_URL}/login?oauth_error=dingtalk_token_failed`);
    }

    // 鑾峰彇褰撳墠鎺堟潈鐢ㄦ埛淇℃伅
    const userRes = await fetch('https://api.dingtalk.com/v1.0/contact/users/me', {
      headers: { 'x-acs-dingtalk-access-token': tokenData.accessToken }
    });
    const userData = await userRes.json();
    console.log('[DingTalk OAuth] user_info:', JSON.stringify(userData));
    if (!userData.unionId && !userData.openId) {
      console.error('[DingTalk OAuth] failed to get current user:', userData);
      return res.redirect(`${CLIENT_URL}/login?oauth_error=dingtalk_userinfo_failed`);
    }

    const unionId = userData.unionId || userData.openId;
    const name = userData.nick || userData.name || '閽夐拤鐢ㄦ埛';
    const avatar = userData.avatarUrl || userData.avatar || '';
    const email = userData.email || '';

    // 鏌ユ壘鎴栧垱寤虹敤鎴?    let connection = await db.prepare('SELECT * FROM oauth_connections WHERE provider = ? AND provider_id = ?').get('dingtalk', unionId);

    let user;
    if (connection) {
      user = await db.prepare('SELECT * FROM users WHERE id = ?').get(connection.user_id);
    } else {
      if (email) {
        user = await db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      }

      if (!user) {
        const newId = uuidv4();
        const username = `dingtalk_${unionId.slice(-8)}`;
        await db.prepare(`
          INSERT INTO users (id, username, email, display_name, avatar, source, password_manual)
          VALUES (?, ?, ?, ?, ?, 'dingtalk', 0)
        `).run(newId, username, email || `${username}@dingtalk.noemail`, name, avatar);
        user = await db.prepare('SELECT * FROM users WHERE id = ?').get(newId);
      }

      if (db.type === 'mysql') {
        await db.prepare('INSERT INTO oauth_connections (id, user_id, provider, provider_id, access_token, profile_data) VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE user_id=VALUES(user_id), provider=VALUES(provider), provider_id=VALUES(provider_id), access_token=VALUES(access_token), profile_data=VALUES(profile_data)').run(uuidv4(), user.id, 'dingtalk', unionId, tokenData.accessToken, JSON.stringify(userData));
      } else {
        await db.prepare(`
          INSERT OR REPLACE INTO oauth_connections (id, user_id, provider, provider_id, access_token, profile_data)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(uuidv4(), user.id, 'dingtalk', unionId, tokenData.accessToken, JSON.stringify(userData));
      }
    }

    if (!user) {
      return res.redirect(`${CLIENT_URL}/login?oauth_error=user_creation_failed`);
    }

    await db.prepare('UPDATE users SET last_login = CURRENT_TIMESTAMP WHERE id = ?').run(user.id);
    await logOAuthSuccess(db, req, user, 'oauth_dingtalk', 'dingtalk', { providerUserId: unionId });
    const token = jwt.sign(
      { sub: user.id, username: user.username, email: user.email, displayName: user.display_name, role: user.role },
      process.env.JWT_SECRET || 'sso-jwt-secret',
      { expiresIn: '24h' }
    );

    res.redirect(`${CLIENT_URL}/oauth/callback?token=${token}&provider=dingtalk`);
  } catch (err) {
    console.error('[DingTalk OAuth]', err.message);
    res.redirect(`${CLIENT_URL}/login?oauth_error=dingtalk_error`);
  }
});

module.exports = router;



