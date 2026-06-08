const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../models/db');
const { getSettingsKeyColumn, getSettingsMap } = require('../models/settings');
const { authMiddleware, adminMiddleware } = require('../middleware/auth');
const { getClientIp } = require('../models/requestIp');
const { logAudit, getAuditContext, ACTIONS } = require('../models/audit');
const cron = require('node-cron');

const router = express.Router();
router.use(authMiddleware, adminMiddleware);

// ─── 工具函数 ───────────────────────────────────────────────

function getLogRequestFields(req) {
  return {
    ip: getClientIp(req),
    userAgent: req.get('user-agent') || 'unknown'
  };
}

async function insertSyncLog(db, req, { loginType, status, message }) {
  const isScheduled = !req || !req.user;
  const { ip, userAgent } = isScheduled ? { ip: 'system', userAgent: 'cron' } : getLogRequestFields(req);
  const username = isScheduled ? null : (req.user?.username || req.user?.displayName || null);
  const userId = isScheduled ? null : (req.user?.sub || null);
  const action = String(loginType || '').includes('dingtalk')
    ? ACTIONS.SYNC_DINGTALK
    : String(loginType || '').includes('feishu')
      ? ACTIONS.SYNC_FEISHU
      : ACTIONS.SYNC_WECHAT;

  await logAudit({
    userId,
    username,
    action,
    resourceType: 'sync',
    details: {
      loginType,
      message: typeof message === 'string' ? message : (message || null)
    },
    ip,
    userAgent,
    status
  });
}

// 获取企业微信 AccessToken
async function getWechatAccessToken(corpId, secret) {
  const url = new URL('https://qyapi.weixin.qq.com/cgi-bin/gettoken');
  url.searchParams.set('corpid', String(corpId || '').trim());
  url.searchParams.set('corpsecret', String(secret || '').trim());

  const res = await fetch(url);
  const data = await res.json();
  if (data.errcode !== 0) {
    throw new Error(`企业微信 token 获取失败(${data.errcode}): ${data.errmsg || JSON.stringify(data)}`);
  }
  return data.access_token;
}

// 获取钉钉 AccessToken
async function getDingtalkAccessToken(appKey, appSecret) {
  const res = await fetch('https://api.dingtalk.com/v1.0/oauth2/accessToken', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ appKey, appSecret })
  });
  const data = await res.json();
  if (data.errcode && data.errcode !== 0) throw new Error(`钉钉 token 失败: ${data.errmsg || ''}`);
  return data.accessToken;
}

// 获取飞书 AccessToken
async function getFeishuAccessToken(appId, appSecret) {
  const res = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret })
  });
  const data = await res.json();
  if (data.code !== 0 || !data.tenant_access_token) {
    throw new Error(`飞书 token 失败: ${data.msg || JSON.stringify(data)}`);
  }
  return data.tenant_access_token;
}

function hasOwnProp(obj, key) {
  return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
}

function normalizeExternalIds(value) {
  if (Array.isArray(value)) {
    return value
      .map(item => {
        if (item && typeof item === 'object') {
          return String(item.userid || item.user_id || item.open_id || item.union_id || item.id || '').trim();
        }
        return String(item || '').trim();
      })
      .filter(Boolean);
  }

  return String(value || '')
    .split(/[\s,;|]+/)
    .map(item => item.trim())
    .filter(Boolean);
}

function supportsManagerSync(user, keys = []) {
  return keys.some(key => hasOwnProp(user, key));
}

function uniqueIds(ids = []) {
  return [...new Set((ids || []).map(id => String(id || '').trim()).filter(Boolean))];
}

async function getDingtalkUserDetail(token, userid) {
  const res = await fetch('https://oapi.dingtalk.com/topapi/v2/user/get?access_token=' + token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userid, language: 'zh_CN' })
  });
  const data = await res.json();
  if (data.errcode && data.errcode !== 0) {
    throw new Error(`钉钉读取成员 ${userid} 失败: ${data.errmsg || JSON.stringify(data)}`);
  }
  return data.result || {};
}

async function getFeishuUserDetail(token, openId) {
  const res = await fetch(`https://open.feishu.cn/open-apis/contact/v3/users/${encodeURIComponent(openId)}?user_id_type=open_id&department_id_type=open_department_id`, {
    headers: { 'Authorization': `Bearer ${token}` }
  });
  const data = await res.json();
  if (data.code !== 0) {
    throw new Error(`飞书读取成员 ${openId} 失败: ${data.msg || JSON.stringify(data)}`);
  }
  return data.data?.user || data.data || {};
}

// ─── 配置读取 ───────────────────────────────────────────────

async function getSyncConfig(db) {
  const keyCol = getSettingsKeyColumn(db);
  const cfg = await getSettingsMap(db, ` WHERE ${keyCol} LIKE '%sync%'`);
  return cfg;
}

function assertWechatApiSuccess(data, action) {
  if (data && data.errcode && data.errcode !== 0) {
    const errmsg = data.errmsg || JSON.stringify(data);
    if (data.errcode === 48009 || /contact assistant/i.test(errmsg)) {
      throw new Error(`企业微信${action}失败: ${errmsg}。当前 token 属于“通讯录同步助手”或该通道被限制。根据企业微信《通讯录同步接口调整》，读取部门/成员详情不要使用通讯录同步 Secret，请在“应用 Secret”中填写具备通讯录读取权限的自建应用 Secret。`);
    }
    throw new Error(`企业微信${action}失败(${data.errcode}): ${errmsg}`);
  }
}

function normalizeWechatDepartments(departments = []) {
  const map = new Map();
  departments.forEach(dept => {
    const id = String(dept.id || '');
    if (id) map.set(id, dept.name || id);
  });
  return map;
}

function getWechatDepartmentNames(departmentIds, departmentMap) {
  const ids = Array.isArray(departmentIds) ? departmentIds : (departmentIds ? [departmentIds] : []);
  return ids.map(id => departmentMap.get(String(id)) || String(id)).filter(Boolean).join(',');
}

async function getWechatUserDetail(token, userid) {
  const res = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/user/get?access_token=${token}&userid=${encodeURIComponent(userid)}`);
  const data = await res.json();
  assertWechatApiSuccess(data, `读取成员 ${userid}`);
  return data;
}

function getWechatExtAttrValue(user, names) {
  const attrs = user.extattr?.attrs;
  if (!Array.isArray(attrs)) return '';

  const nameSet = new Set(names.map(name => String(name).toLowerCase()));
  const matched = attrs.find(attr => nameSet.has(String(attr.name || '').toLowerCase()));
  if (!matched) return '';

  return matched.text?.value || matched.web?.url || matched.miniprogram?.appid || '';
}

function normalizeWechatUser(user, departmentMap) {
  const employeeId = getWechatExtAttrValue(user, ['学号', '工号', '员工编号', 'employee_id', 'student_id', 'student_no', '学籍号']) || user.userid || '';
  const username = employeeId || user.userid || user.name;
  // 同步时不拉取手机号，避免把本地已维护的号码覆盖掉；手机号仅在推送到企业微信时写入
  const email = '';
  const departmentNames = getWechatDepartmentNames(user.department, departmentMap);
  return {
    username,
    email,
    displayName: user.name || user.alias || username,
    department: departmentNames,
    jobTitle: user.position || user.main_department_name || '',
    employeeId,
    wechatUserid: user.userid || '',
    raw: user
  };
}

function getWechatReadSecret(cfg) {
  return String(cfg.wechat_work_client_secret || '').trim();
}

function getWechatWriteSecret(cfg) {
  return String(cfg.wechat_work_sync_secret || '').trim();
}

function parseWechatDepartmentIds(department) {
  if (Array.isArray(department)) {
    return department.map(id => Number(id)).filter(id => Number.isInteger(id) && id > 0);
  }

  const ids = String(department || '')
    .split(',')
    .map(item => Number(String(item).trim()))
    .filter(id => Number.isInteger(id) && id > 0);

  return ids.length ? ids : [1];
}

function normalizeWechatDepartmentName(name) {
  return String(name || '').trim().toLowerCase();
}

function findWechatDepartmentByName(departments = [], name, parentId = undefined) {
  const normalizedName = normalizeWechatDepartmentName(name);
  if (!normalizedName) return null;

  const sameNameDepartments = departments.filter(dept => normalizeWechatDepartmentName(dept.name) === normalizedName);
  if (!sameNameDepartments.length) return null;

  if (parentId !== undefined && parentId !== null) {
    const parentMatched = sameNameDepartments.find(dept => Number(dept.parentid || 0) === Number(parentId));
    if (parentMatched) return parentMatched;
  }

  return sameNameDepartments[0] || null;
}

function normalizeWechatDepartmentPayloadIds(departmentIds = []) {
  const ids = Array.isArray(departmentIds) ? departmentIds : [departmentIds];
  const normalized = [...new Set(ids.map(id => Number(id)).filter(id => Number.isInteger(id) && id > 0))];
  return normalized.length ? normalized : [1];
}

function normalizeWechatUserid(user) {
  return String(user.employee_id || user.wechat_userid || user.username || user.id || '')
    .trim()
    .replace(/[^a-zA-Z0-9._@-]/g, '');
}

function normalizeExternalUserid(value, fallback = '') {
  return String(value || fallback || '')
    .trim()
    .replace(/[^a-zA-Z0-9._@-]/g, '');
}

function normalizePhoneForExternal(value) {
  return String(value || '').trim().replace(/[^0-9+]/g, '');
}

function normalizeEmailForExternal(value) {
  const email = String(value || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : '';
}

function buildWechatFallbackEmail(userid) {
  const safe = String(userid || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '_')
    .replace(/^_+|_+$/g, '') || 'wechat-user';
  return `${safe}@sso-wecom.local`;
}

function buildWechatMemberPayload(user, userid, departmentIds, options = {}) {
  const payload = {
    userid,
    name: String(user.display_name || user.username || userid).trim(),
    department: normalizeWechatDepartmentPayloadIds(departmentIds),
    enable: 1
  };

  if (options.create) {
    payload.email = buildWechatFallbackEmail(userid);
  }

  if (options.includeMobile && user.phone) {
    payload.mobile = String(user.phone).trim();
  }

  if (options.includePosition && user.job_title) {
    payload.position = String(user.job_title).trim();
  }

  return payload;
}
function getWechatCorpId(cfg) {
  return String(cfg.wechat_work_corp_id || '').trim();
}

function assertWechatReadConfig(corpId, secret) {
  if (!corpId || !secret) {
    throw new Error('企业微信读取通讯录配置不完整，请填写 Corp ID 和应用 Secret。根据企业微信《通讯录同步接口调整》，读取部门/成员详情应使用具备通讯录读取权限的自建应用 Secret，不要使用通讯录同步 Secret。');
  }
}

function assertWechatWriteConfig(corpId, secret) {
  if (!corpId || !secret) {
    throw new Error('企业微信写入通讯录配置不完整，请填写 Corp ID 和通讯录同步 Secret。通讯录同步 Secret 只用于向企业微信写入/更新通讯录，不用于读取详情。');
  }
}

// ─── 企业微信 → 本地同步 ───────────────────────────────────

router.post('/from-wechat', async (req, res) => {
  const db = getDb();
  const { sync_type = 'all' } = req.body;
  const cfg = await getSettingsMap(db);

  const corpId = getWechatCorpId(cfg);
  const secret = getWechatReadSecret(cfg);
  try {
    assertWechatReadConfig(corpId, secret);
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  try {
    const token = await getWechatAccessToken(corpId, secret);
    console.log('[Sync from WeChat] read token obtained:', token ? 'OK' : 'EMPTY');

    const deptRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/department/list?access_token=${token}&id=1`);
    const deptData = await deptRes.json();
    assertWechatApiSuccess(deptData, '部门列表拉取');
    console.log('[Sync from WeChat] departments:', JSON.stringify(deptData));
    const departments = deptData.department || [];
    const departmentMap = normalizeWechatDepartments(departments);

    // ── 同步企业微信部门到本地 departments 表 ──
    let deptSynced = 0;
    const deptUpsertSql = db.type === 'mysql'
      ? 'INSERT INTO departments (id, external_id, name, parent_id, source) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),parent_id=VALUES(parent_id)'
      : "INSERT INTO departments (id, external_id, name, parent_id, source) VALUES (?,?,?,?,?) ON CONFLICT(external_id) DO UPDATE SET name=excluded.name,parent_id=excluded.parent_id";
    const deptUpsert = db.prepare(deptUpsertSql);
    // external_id → 本地 id 映射
    const wxDeptIdToLocalId = {};

    for (const dept of departments) {
      const wxDeptId = String(dept.id);
      const parentId = (!dept.parentid || dept.parentid === 0) ? null : String(dept.parentid);
      // 检查是否已存在
      const existing = await db.prepare('SELECT id FROM departments WHERE external_id = ?').get(wxDeptId);
      const localId = existing ? existing.id : uuidv4();
      await deptUpsert.run(localId, wxDeptId, dept.name, parentId, 'wechat');
      wxDeptIdToLocalId[wxDeptId] = localId;
      deptSynced++;
    }

    // 修正 parent_id：将 external_id 引用转为本地 id
    for (const dept of departments) {
      const wxDeptId = String(dept.id);
      const parentId = (!dept.parentid || dept.parentid === 0) ? null : String(dept.parentid);
      if (parentId && wxDeptIdToLocalId[parentId]) {
        await db.prepare('UPDATE departments SET parent_id = ? WHERE external_id = ?').run(wxDeptIdToLocalId[parentId], wxDeptId);
      } else if (!parentId) {
        await db.prepare('UPDATE departments SET parent_id = NULL WHERE external_id = ?').run(wxDeptId);
      }
    }

    // ── 同步用户 ──
    const userRes = await fetch(
      `https://qyapi.weixin.qq.com/cgi-bin/user/list?access_token=${token}&department_id=1&fetch_child=1&status=0`
    );
    const userData = await userRes.json();
    assertWechatApiSuccess(userData, '成员列表拉取');
    console.log('[Sync from WeChat] users:', JSON.stringify(userData));
    const wechatUsers = userData.userlist || [];

    let created = 0, updated = 0, skipped = 0, deptLinked = 0, managerLinked = 0;
    // 用 display_name 作为唯一标识匹配用户
    const checkExist = db.prepare('SELECT id FROM users WHERE display_name = ? OR wechat_userid = ?');
    const wechatUserIdToLocalUserId = {};
    const pendingWechatManagers = [];
    let supportsWechatManagerSync = false;

    for (const wu of wechatUsers) {
      if (!wu.userid && !wu.name) { skipped++; continue; }
      let detail = wu;
      try {
        if (wu.userid) detail = { ...wu, ...(await getWechatUserDetail(token, wu.userid)) };
      } catch (e) {
        console.warn('[Sync from WeChat] user detail failed:', wu.userid, e.message);
      }
      const normalized = normalizeWechatUser(detail, departmentMap);
      const { username, email, displayName, department, jobTitle, employeeId, wechatUserid, raw } = normalized;
      if (!displayName && !username) { skipped++; continue; }

      const profileData = JSON.stringify(raw);
      // 优先用 display_name 匹配，其次用 wechat_userid
      const exist = await checkExist.get(displayName || username, wechatUserid);
      let userId;
      if (!exist) {
        userId = uuidv4();
        await db.prepare(
          'INSERT INTO users (id,username,email,password_manual,display_name,department,job_title,employee_id,wechat_userid,wechat_profile_data,source,is_active,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,1,CURRENT_TIMESTAMP)'
        ).run(userId, username, email, 0, displayName || username, department, jobTitle, employeeId, wechatUserid, profileData, 'wechat');
        created++;
      } else {
        userId = exist.id;
        const result =         await db.prepare(
          'UPDATE users SET display_name=?,department=?,job_title=?,employee_id=?,wechat_userid=?,wechat_profile_data=?,is_active=1,updated_at=CURRENT_TIMESTAMP WHERE id=?'
        ).run(displayName || username, department, jobTitle, employeeId, wechatUserid, profileData, exist.id);
        if (result.changes > 0) updated++;
        else skipped++;
      }

      if (wechatUserid && userId) {
        wechatUserIdToLocalUserId[wechatUserid] = userId;
      }

      if (supportsManagerSync(detail, ['direct_leader'])) {
        supportsWechatManagerSync = true;
      }
      pendingWechatManagers.push({
        userId,
        wechatUserid,
        directLeaderIds: uniqueIds(normalizeExternalIds(detail.direct_leader))
      });

      // ── 关联用户与部门 ──
      const userDeptIds = parseWechatDepartmentIds(detail.department);
      if (userId && userDeptIds.length > 0) {
        // 先清除旧的 wechat 来源的部门关联
        const wechatLocalDeptIds = Object.values(wxDeptIdToLocalId);
        if (wechatLocalDeptIds.length > 0) {
          const placeholders = wechatLocalDeptIds.map(() => '?').join(',');
          await db.prepare(
            `DELETE FROM user_departments WHERE user_id = ? AND department_id IN (${placeholders})`
          ).run(userId, ...wechatLocalDeptIds);
        }

        for (let i = 0; i < userDeptIds.length; i++) {
          const wxDeptId = String(userDeptIds[i]);
          const localDeptId = wxDeptIdToLocalId[wxDeptId];
          if (localDeptId) {
            try {
              await db.prepare('INSERT INTO user_departments (user_id, department_id, is_primary) VALUES (?, ?, ?)').run(userId, localDeptId, i === 0 ? 1 : 0);
              deptLinked++;
            } catch (e) {
              // ignore duplicate
            }
          }
        }
      }
    }

    if (supportsWechatManagerSync) {
      for (const item of pendingWechatManagers) {
        const managerLocalId = item.directLeaderIds
          .map(leaderId => wechatUserIdToLocalUserId[leaderId])
          .find(Boolean) || null;
        if (managerLocalId && managerLocalId !== item.userId) {
          const result = await db.prepare('UPDATE users SET manager_id = ? WHERE id = ?').run(managerLocalId, item.userId);
          if (result.changes > 0) managerLinked++;
        } else {
          await db.prepare('UPDATE users SET manager_id = NULL WHERE id = ?').run(item.userId);
        }
      }
    }

    await insertSyncLog(db, req, {
      loginType: 'sync_wechat',
      status: 'success',
      message: { created, updated, skipped, total: wechatUsers.length, departments: deptSynced, deptLinked, managerLinked, managerSyncSupported: supportsWechatManagerSync }
    });

    res.json({ success: true, result: { provider: 'wechat_work', total_fetched: wechatUsers.length, created, updated, skipped, departments: deptSynced, deptLinked, managerLinked, managerSyncSupported: supportsWechatManagerSync } });
  } catch (err) {
    console.error('[Sync from WeChat]', err.message);
    await insertSyncLog(db, req, {
      loginType: 'sync_wechat',
      status: 'failed',
      message: err.message
    });
    res.status(500).json({ error: err.message });
  }
});

// ─── 本地 → 企业微信同步 ───────────────────────────────────

router.post('/to-wechat', async (req, res) => {
  const db = getDb();
  const { mode = 'all' } = req.body;
  const cfg = await getSettingsMap(db);

  const corpId = getWechatCorpId(cfg);
  const readSecret = getWechatReadSecret(cfg);
  const writeSecret = getWechatWriteSecret(cfg) || readSecret;
  try {
    assertWechatReadConfig(corpId, readSecret);
    if (!writeSecret) {
      throw new Error('企业微信写入通讯录配置不完整，请填写通讯录同步 Secret，或使用具备通讯录写入权限的自建应用 Secret。');
    }
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }

  try {
    const readToken = await getWechatAccessToken(corpId, readSecret);
    const writeToken = writeSecret === readSecret ? readToken : await getWechatAccessToken(corpId, writeSecret);

    const deptRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/department/list?access_token=${readToken}&id=1`);
    const deptData = await deptRes.json();
    assertWechatApiSuccess(deptData, '部门列表拉取');
    const wxDepartments = deptData.department || [];
    const wxDepartmentById = new Map(wxDepartments.map(dept => [String(dept.id), dept]));

    const userRes = await fetch(
      `https://qyapi.weixin.qq.com/cgi-bin/user/list?access_token=${readToken}&department_id=1&fetch_child=1&status=0`
    );
    const userData = await userRes.json();
    assertWechatApiSuccess(userData, '成员列表拉取');
    const wxUsers = userData.userlist || [];

    let query = "SELECT id, username, display_name, department, job_title, phone, employee_id, wechat_userid FROM users WHERE is_active = 1";
    if (mode === 'new') query += db.type === 'mysql'
      ? " AND created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY)"
      : " AND created_at >= datetime('now', '-30 days')";
    const localUsers = await db.prepare(query).all();

    const localDepartments = await db.prepare('SELECT id, name, parent_id, source, external_id FROM departments').all();
    const deptById = new Map(localDepartments.map(dept => [dept.id, dept]));
    const userDepartmentRows = await db.prepare('SELECT user_id, department_id, is_primary FROM user_departments ORDER BY user_id, is_primary DESC').all();
    const userDepartmentIdsByUserId = new Map();
    userDepartmentRows.forEach(row => {
      const ids = userDepartmentIdsByUserId.get(row.user_id) || [];
      ids.push(row.department_id);
      userDepartmentIdsByUserId.set(row.user_id, ids);
    });

    const getOrCreateWechatDepartmentId = async (localDeptId, pending = new Set()) => {
      if (!localDeptId || pending.has(localDeptId)) return null;

      const localDept = deptById.get(localDeptId);
      if (!localDept) return null;
      if (localDept.source === 'wechat' && localDept.external_id) {
        return Number(localDept.external_id);
      }

      pending.add(localDeptId);
      const parentWechatDeptId = localDept.parent_id
        ? await getOrCreateWechatDepartmentId(localDept.parent_id, pending)
        : 1;
      pending.delete(localDeptId);

      const existedByName = findWechatDepartmentByName(wxDepartments, localDept.name, parentWechatDeptId);
      if (existedByName) {
        localDept.source = 'wechat';
        localDept.external_id = String(existedByName.id);
        await db.prepare('UPDATE departments SET source = ?, external_id = ? WHERE id = ?').run('wechat', String(existedByName.id), localDept.id);
        return Number(existedByName.id);
      }

      const createRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/department/create?access_token=${writeToken}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: String(localDept.name || '').trim(),
          parentid: Number.isInteger(Number(parentWechatDeptId)) && Number(parentWechatDeptId) > 0 ? Number(parentWechatDeptId) : 1
        })
      });
      const createData = await createRes.json();
      assertWechatApiSuccess(createData, `新增部门 ${localDept.name}`);

      const createdDept = {
        id: createData.id,
        name: localDept.name,
        parentid: Number.isInteger(Number(parentWechatDeptId)) && Number(parentWechatDeptId) > 0 ? Number(parentWechatDeptId) : 1
      };
      wxDepartments.push(createdDept);
      wxDepartmentById.set(String(createdDept.id), createdDept);
      localDept.source = 'wechat';
      localDept.external_id = String(createdDept.id);
      await db.prepare('UPDATE departments SET source = ?, external_id = ? WHERE id = ?').run('wechat', String(createdDept.id), localDept.id);
      return Number(createdDept.id);
    };

    let pushed = 0, created = 0, updated = 0, skipped = 0;
    for (const u of localUsers) {
      const userid = normalizeWechatUserid(u);
      if (!userid) { skipped++; continue; }

      // 优先用 display_name 匹配企业微信成员，其次用 userid/username/employee_id
      const matched = wxUsers.find(wx =>
        (u.display_name && wx.name && wx.name === u.display_name) ||
        (wx.userid && wx.userid.toLowerCase() === userid.toLowerCase()) ||
        (wx.userid && u.username && wx.userid.toLowerCase() === String(u.username).toLowerCase()) ||
        (wx.userid && u.employee_id && wx.userid.toLowerCase() === String(u.employee_id).toLowerCase())
      );

      const localDeptIds = userDepartmentIdsByUserId.get(u.id) || [];
      const resolvedDeptIds = [];
      for (const localDeptId of localDeptIds) {
        const wechatDeptId = await getOrCreateWechatDepartmentId(localDeptId);
        if (wechatDeptId) resolvedDeptIds.push(wechatDeptId);
      }

      // 拉取同步不回写手机号，避免覆盖本地手机号；手机号仅在向企业微信推送时使用
      const payload = buildWechatMemberPayload(u, matched?.userid || userid, resolvedDeptIds, { create: !matched, includePosition: true });
      const api = matched ? 'update' : 'create';
      const action = matched ? '更新' : '新增';
      const syncRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/user/${api}?access_token=${writeToken}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const syncData = await syncRes.json();
      assertWechatApiSuccess(syncData, `${action}成员 ${payload.userid}`);
      pushed++;
      if (matched) updated++;
      else created++;
    }

    await insertSyncLog(db, req, {
      loginType: 'sync_to_wechat',
      status: 'success',
      message: { pushed, created, updated, skipped, total: localUsers.length }
    });

    res.json({ success: true, result: { provider: 'wechat_work', local_total: localUsers.length, pushed, created, updated, skipped } });
  } catch (err) {
    console.error('[Sync to WeChat]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── 钉钉 → 本地同步 ───────────────────────────────────────

router.post('/from-dingtalk', async (req, res) => {
  const db = getDb();
  const cfg = await getSettingsMap(db);

  const appKey = cfg.dingtalk_app_key;
  const appSecret = cfg.dingtalk_app_secret;
  if (!appKey || !appSecret) {
    return res.status(400).json({ error: '钉钉配置不完整，请先填写 App Key 和 App Secret' });
  }

  try {
    const token = await getDingtalkAccessToken(appKey, appSecret);

    // ── 同步部门 ──
    const deptRes = await fetch('https://oapi.dingtalk.com/topapi/v2/department/listsub?access_token=' + token, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dept_id: 1 })
    });
    const { result: deptResult = {} } = await deptRes.json();
    const departments = deptResult.dept_list || [];

    // 递归获取所有部门
    const allDepts = [];
    const fetchDepts = async (parentId) => {
      const res = await fetch('https://oapi.dingtalk.com/topapi/v2/department/listsub?access_token=' + token, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dept_id: parentId })
      });
      const { result: { dept_list = [] } = {} } = await res.json();
      for (const d of dept_list) {
        allDepts.push({ ...d, parent_id: parentId });
        await fetchDepts(d.dept_id);
      }
    };
    await fetchDepts(1);

    // 写入本地部门表
    const dtDeptIdToLocalId = { '1': null }; // 根部门
    const deptUpsertSql = db.type === 'mysql'
      ? 'INSERT INTO departments (id, external_id, name, parent_id, source) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),parent_id=VALUES(parent_id)'
      : "INSERT INTO departments (id, external_id, name, parent_id, source) VALUES (?,?,?,?,?) ON CONFLICT(external_id) DO UPDATE SET name=excluded.name,parent_id=excluded.parent_id";
    const deptUpsert = db.prepare(deptUpsertSql);

    for (const dept of allDepts) {
      const extId = String(dept.dept_id);
      const existing = await db.prepare('SELECT id FROM departments WHERE external_id = ?').get(extId);
      const localId = existing ? existing.id : uuidv4();
      const parentExtId = String(dept.parent_id);
      await deptUpsert.run(localId, extId, dept.name, parentExtId, 'dingtalk');
      dtDeptIdToLocalId[extId] = localId;
    }

    // 修正 parent_id
    for (const dept of allDepts) {
      const extId = String(dept.dept_id);
      const parentExtId = String(dept.parent_id);
      if (dtDeptIdToLocalId[parentExtId]) {
        await db.prepare('UPDATE departments SET parent_id = ? WHERE external_id = ?').run(dtDeptIdToLocalId[parentExtId], extId);
      }
    }

    // ── 同步用户 ──
    const listRes = await fetch('https://oapi.dingtalk.com/topapi/user/listid?access_token=' + token, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dept_id: 1 })
    });
    const { dept_user_ids = [] } = await listRes.json();

    const detailRes = await fetch('https://oapi.dingtalk.com/topapi/user/listbypage?access_token=' + token, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dept_id: 1, offset: 0, size: 50, order: 'custom', lang: 'zh_CN' })
    });
    const { result: { list: dtUsers = [] } = {} } = await detailRes.json();

    let created = 0, updated = 0, skipped = 0, deptLinked = 0, managerLinked = 0;
    const checkExist = db.prepare('SELECT id FROM users WHERE username = ? OR employee_id = ? OR dingtalk_userid = ?');
    const dingtalkUseridToLocalUserId = {};
    const pendingDingtalkManagers = [];
    let supportsDingtalkManagerSync = false;

    for (const baseUser of dtUsers) {
      let du = baseUser;
      try {
        if (baseUser.userid) {
          du = { ...baseUser, ...(await getDingtalkUserDetail(token, baseUser.userid)) };
        }
      } catch (e) {
        console.warn('[Sync from DingTalk] user detail failed:', baseUser.userid, e.message);
      }

      const username = du.unionid || du.userid || du.name;
      const email = du.email || `${username}@dingtalk.local`;
      if (!username) { skipped++; continue; }
      const exist = await checkExist.get(username, du.job_number || '', du.userid || '');
      let userId;
      if (!exist) {
        userId = uuidv4();
        await db.prepare(
          'INSERT INTO users (id,username,email,password_manual,display_name,department,job_title,phone,employee_id,dingtalk_userid,source,is_active,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,1,CURRENT_TIMESTAMP)'
        ).run(userId, username, email, 0, du.name || username, du.dept_id_list || '', du.title || '', du.mobile || '', du.job_number || '', du.userid || '', 'dingtalk');
        created++;
      } else {
        userId = exist.id;
        const result = await db.prepare(
          'UPDATE users SET email=COALESCE(NULLIF(?, \'\'), email),display_name=?,department=?,job_title=?,phone=COALESCE(NULLIF(?, \'\'), phone),employee_id=?,dingtalk_userid=?,is_active=1,updated_at=CURRENT_TIMESTAMP WHERE id=?'
        ).run(email, du.name || username, du.dept_id_list || '', du.title || '', du.mobile || '', du.job_number || '', du.userid || '', exist.id);
        if (result.changes > 0) updated++;
        else skipped++;
      }

      if (du.userid && userId) {
        dingtalkUseridToLocalUserId[du.userid] = userId;
      }

      if (supportsManagerSync(du, ['manager_userid', 'managerUserid'])) {
        supportsDingtalkManagerSync = true;
      }
      pendingDingtalkManagers.push({
        userId,
        dingtalkUserid: du.userid || '',
        managerIds: uniqueIds(normalizeExternalIds(du.manager_userid || du.managerUserid || ''))
      });

      // 关联用户与部门
      const userDeptIds = du.dept_id_list || [];
      if (userId && userDeptIds.length > 0) {
        const dingtalkLocalDeptIds = Object.values(dtDeptIdToLocalId).filter(Boolean);
        if (dingtalkLocalDeptIds.length > 0) {
          const ph = dingtalkLocalDeptIds.map(() => '?').join(',');
          await db.prepare(`DELETE FROM user_departments WHERE user_id = ? AND department_id IN (${ph})`).run(userId, ...dingtalkLocalDeptIds);
        }
        for (let i = 0; i < userDeptIds.length; i++) {
          const localDeptId = dtDeptIdToLocalId[String(userDeptIds[i])];
          if (localDeptId) {
            try {
              await db.prepare('INSERT INTO user_departments (user_id, department_id, is_primary) VALUES (?, ?, ?)').run(userId, localDeptId, i === 0 ? 1 : 0);
              deptLinked++;
            } catch (e) { /* dup */ }
          }
        }
      }
    }

    if (supportsDingtalkManagerSync) {
      for (const item of pendingDingtalkManagers) {
        const managerLocalId = item.managerIds
          .map(managerId => dingtalkUseridToLocalUserId[managerId])
          .find(Boolean) || null;
        if (managerLocalId && managerLocalId !== item.userId) {
          const result = await db.prepare('UPDATE users SET manager_id = ? WHERE id = ?').run(managerLocalId, item.userId);
          if (result.changes > 0) managerLinked++;
        } else {
          await db.prepare('UPDATE users SET manager_id = NULL WHERE id = ?').run(item.userId);
        }
      }
    }

    await insertSyncLog(db, req, {
      loginType: 'sync_dingtalk',
      status: 'success',
      message: { created, updated, skipped, departments: allDepts.length, deptLinked, managerLinked, managerSyncSupported: supportsDingtalkManagerSync }
    });

    res.json({ success: true, result: { provider: 'dingtalk', total_fetched: dtUsers.length, created, updated, skipped, departments: allDepts.length, deptLinked, managerLinked, managerSyncSupported: supportsDingtalkManagerSync } });
  } catch (err) {
    console.error('[Sync from DingTalk]', err.message);
    await insertSyncLog(db, req, {
      loginType: 'sync_dingtalk',
      status: 'failed',
      message: err.message
    });
    res.status(500).json({ error: err.message });
  }
});

// ─── 本地 → 钉钉同步 ───────────────────────────────────────

router.post('/to-dingtalk', async (req, res) => {
  const db = getDb();
  const cfg = await getSettingsMap(db);

  const appKey = cfg.dingtalk_app_key;
  const appSecret = cfg.dingtalk_app_secret;
  if (!appKey || !appSecret) {
    return res.status(400).json({ error: '钉钉配置不完整' });
  }

  try {
    const token = await getDingtalkAccessToken(appKey, appSecret);

    const listRes = await fetch('https://oapi.dingtalk.com/topapi/user/listid?access_token=' + token, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dept_id: 1 })
    });
    const { dept_user_ids = [] } = await listRes.json();

    const detailRes = await fetch('https://oapi.dingtalk.com/topapi/user/listbypage?access_token=' + token, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dept_id: 1, offset: 0, size: 50, order: 'custom', lang: 'zh_CN' })
    });
    const { result: { list: dtUsers = [] } = {} } = await detailRes.json();

    const localUsers = await db.prepare('SELECT id,username,email,display_name,department,job_title,phone,employee_id,dingtalk_userid FROM users WHERE is_active = 1').all();

    let pushed = 0, created = 0, updated = 0, skipped = 0;
    for (const u of localUsers) {
      const userid = normalizeExternalUserid(u.dingtalk_userid || u.employee_id || u.username, u.id);
      const mobile = normalizePhoneForExternal(u.phone);
      if (!userid) { skipped++; continue; }

      const matched = dtUsers.find(dt =>
        (dt.userid && dt.userid.toLowerCase() === userid.toLowerCase()) ||
        (dt.userid && u.username && dt.userid.toLowerCase() === String(u.username).toLowerCase()) ||
        (dt.job_number && u.employee_id && String(dt.job_number).toLowerCase() === String(u.employee_id).toLowerCase())
      );

      if (matched) {
        const updateRes = await fetch('https://oapi.dingtalk.com/topapi/v2/user/update?access_token=' + token, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            userid: matched.userid,
            name: String(u.display_name || u.username || matched.userid).trim(),
            title: u.job_title || undefined,
            job_number: u.employee_id || undefined,
            email: normalizeEmailForExternal(u.email) || undefined
          })
        });
        const updateData = await updateRes.json();
        if (updateData.errcode && updateData.errcode !== 0) throw new Error(`钉钉更新成员 ${matched.userid} 失败: ${updateData.errmsg || JSON.stringify(updateData)}`);
        if (!u.dingtalk_userid && matched.userid) {
          await db.prepare('UPDATE users SET dingtalk_userid = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(matched.userid, u.id);
        }
        pushed++; updated++;
        continue;
      }

      if (!mobile) { skipped++; continue; }
      const createRes = await fetch('https://oapi.dingtalk.com/topapi/v2/user/create?access_token=' + token, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userid,
          name: String(u.display_name || u.username || userid).trim(),
          mobile,
          email: normalizeEmailForExternal(u.email) || undefined,
          title: u.job_title || undefined,
          job_number: u.employee_id || undefined,
          dept_id_list: '1'
        })
      });
      const createData = await createRes.json();
      if (createData.errcode && createData.errcode !== 0) throw new Error(`钉钉新增成员 ${userid} 失败: ${createData.errmsg || JSON.stringify(createData)}`);
      const createdUserid = createData.result?.userid || userid;
      await db.prepare('UPDATE users SET dingtalk_userid = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(createdUserid, u.id);
      pushed++; created++;
    }

    await insertSyncLog(db, req, {
      loginType: 'sync_to_dingtalk',
      status: 'success',
      message: { pushed, created, updated, skipped, total: localUsers.length }
    });

    res.json({ success: true, result: { provider: 'dingtalk', local_total: localUsers.length, pushed, created, updated, skipped } });
  } catch (err) {
    console.error('[Sync to DingTalk]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── 飞书 → 本地同步 ───────────────────────────────────────

router.post('/from-feishu', async (req, res) => {
  const db = getDb();
  const cfg = await getSettingsMap(db);

  const appId = cfg.feishu_app_id;
  const appSecret = cfg.feishu_app_secret;
  if (!appId || !appSecret) {
    return res.status(400).json({ error: '飞书配置不完整，请先填写 App ID 和 App Secret' });
  }

  try {
    const token = await getFeishuAccessToken(appId, appSecret);

    // 同步部门
    const deptRes = await fetch('https://open.feishu.cn/open-apis/contact/v3/departments?department_id_type=open_department_id&user_id_type=open_id&fetch_child=true', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const deptData = await deptRes.json();
    const feishuDepts = deptData.data?.items || [];
    const feishuDeptIdToLocalId = {};
    const upsertDeptSql = db.type === 'mysql'
      ? 'INSERT INTO departments (id, external_id, name, parent_id, source) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),parent_id=VALUES(parent_id)'
      : "INSERT INTO departments (id, external_id, name, parent_id, source) VALUES (?,?,?,?,?) ON CONFLICT(external_id) DO UPDATE SET name=excluded.name,parent_id=excluded.parent_id";
    const upsertDept = db.prepare(upsertDeptSql);
    for (const dept of feishuDepts) {
      const existing = await db.prepare('SELECT id FROM departments WHERE external_id = ?').get(dept.open_department_id);
      const localId = existing ? existing.id : uuidv4();
      await upsertDept.run(localId, dept.open_department_id, dept.name, dept.parent_department_id || null, 'feishu');
      feishuDeptIdToLocalId[dept.open_department_id] = localId;
    }

    // 同步用户（分页）
    let pageToken = '';
    let feishuUsers = [];
    do {
      const userUrl = pageToken
        ? `https://open.feishu.cn/open-apis/contact/v3/users?department_id_type=open_department_id&user_id_type=open_id&page_size=50&page_token=${pageToken}`
        : `https://open.feishu.cn/open-apis/contact/v3/users?department_id_type=open_department_id&user_id_type=open_id&page_size=50`;
      const userRes = await fetch(userUrl, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      const userData = await userRes.json();
      if (userData.data?.items) feishuUsers.push(...userData.data.items);
      pageToken = userData.data?.page_token || '';
    } while (pageToken);

    let created = 0, updated = 0, skipped = 0, deptLinked = 0, managerLinked = 0;
    const checkExist = db.prepare('SELECT id FROM users WHERE username = ? OR email = ?');
    const feishuOpenIdToLocalUserId = {};
    const pendingFeishuManagers = [];
    let supportsFeishuManagerSync = false;

    for (const baseUser of feishuUsers) {
      let fu = baseUser;
      try {
        if (baseUser.open_id) {
          fu = { ...baseUser, ...(await getFeishuUserDetail(token, baseUser.open_id)) };
        }
      } catch (e) {
        console.warn('[Sync from Feishu] user detail failed:', baseUser.open_id, e.message);
      }

      const openId = fu.open_id;
      const unionId = fu.union_id || openId;
      const username = unionId;
      const email = fu.email || `${username}@feishu.local`;
      if (!username) { skipped++; continue; }

      const exist = await checkExist.get(username, email);
      let userId;
      if (!exist) {
        const deptNames = (fu.departments || []).map(d => d.name).join(',');
        userId = uuidv4();
        await db.prepare(
          'INSERT INTO users (id,username,email,password_manual,display_name,department,job_title,phone,source,is_active,created_at) VALUES (?,?,?,?,?,?,?,?,?,1,CURRENT_TIMESTAMP)'
        ).run(userId, username, email, 0, fu.name || username, deptNames, fu.job_title || '', fu.mobile || '', 'feishu');
        created++;
      } else {
        userId = exist.id;
        const result = await db.prepare(
          'UPDATE users SET email=COALESCE(NULLIF(?, \'\'), email),display_name=?,department=?,job_title=?,phone=COALESCE(NULLIF(?, \'\'), phone),is_active=1,updated_at=CURRENT_TIMESTAMP WHERE id=?'
        ).run(email, fu.name || username, (fu.departments || []).map(d => d.name).join(','), fu.job_title || '', fu.mobile || '', exist.id);
        if (result.changes > 0) updated++;
        else skipped++;
      }

      if (openId && userId) {
        feishuOpenIdToLocalUserId[openId] = userId;
      }

      if (supportsManagerSync(fu, ['leader_user_id', 'leaderUserId', 'direct_leader_user_id', 'directLeaderUserId', 'manager_user_id', 'managerUserId'])) {
        supportsFeishuManagerSync = true;
      }
      pendingFeishuManagers.push({
        userId,
        openId,
        managerIds: uniqueIds(normalizeExternalIds(
          fu.leader_user_id || fu.leaderUserId || fu.direct_leader_user_id || fu.directLeaderUserId || fu.manager_user_id || fu.managerUserId || ''
        ))
      });

      // 关联用户与部门
      const userDeptOpenIds = (fu.departments || []).map(d => d.open_department_id).filter(Boolean);
      if (userId && userDeptOpenIds.length > 0) {
        const feishuLocalDeptIds = Object.values(feishuDeptIdToLocalId).filter(Boolean);
        if (feishuLocalDeptIds.length > 0) {
          const ph = feishuLocalDeptIds.map(() => '?').join(',');
          await db.prepare(`DELETE FROM user_departments WHERE user_id = ? AND department_id IN (${ph})`).run(userId, ...feishuLocalDeptIds);
        }
        for (let i = 0; i < userDeptOpenIds.length; i++) {
          const localDeptId = feishuDeptIdToLocalId[userDeptOpenIds[i]];
          if (localDeptId) {
            try {
              await db.prepare('INSERT INTO user_departments (user_id, department_id, is_primary) VALUES (?, ?, ?)').run(userId, localDeptId, i === 0 ? 1 : 0);
              deptLinked++;
            } catch (e) { /* dup */ }
          }
        }
      }
    }

    if (supportsFeishuManagerSync) {
      for (const item of pendingFeishuManagers) {
        const managerLocalId = item.managerIds
          .map(managerId => feishuOpenIdToLocalUserId[managerId])
          .find(Boolean) || null;
        if (managerLocalId && managerLocalId !== item.userId) {
          const result = await db.prepare('UPDATE users SET manager_id = ? WHERE id = ?').run(managerLocalId, item.userId);
          if (result.changes > 0) managerLinked++;
        } else {
          await db.prepare('UPDATE users SET manager_id = NULL WHERE id = ?').run(item.userId);
        }
      }
    }

    await insertSyncLog(db, req, {
      loginType: 'sync_feishu',
      status: 'success',
      message: { created, updated, skipped, total_fetched: feishuUsers.length, departments: feishuDepts.length, deptLinked, managerLinked, managerSyncSupported: supportsFeishuManagerSync }
    });

    res.json({ success: true, result: { provider: 'feishu', total_fetched: feishuUsers.length, created, updated, skipped, departments: feishuDepts.length, deptLinked, managerLinked, managerSyncSupported: supportsFeishuManagerSync } });
  } catch (err) {
    console.error('[Sync from Feishu]', err.message);
    await insertSyncLog(db, req, {
      loginType: 'sync_feishu',
      status: 'failed',
      message: err.message
    });
    res.status(500).json({ error: err.message });
  }
});

// ─── 本地 → 飞书同步 ───────────────────────────────────────

router.post('/to-feishu', async (req, res) => {
  const db = getDb();
  const cfg = await getSettingsMap(db);

  const appId = cfg.feishu_app_id;
  const appSecret = cfg.feishu_app_secret;
  if (!appId || !appSecret) {
    return res.status(400).json({ error: '飞书配置不完整' });
  }

  try {
    const token = await getFeishuAccessToken(appId, appSecret);
    // 获取飞书全部用户
    let pageToken = '';
    let feishuUsers = [];
    do {
      const userUrl = pageToken
        ? `https://open.feishu.cn/open-apis/contact/v3/users?department_id_type=open_department_id&user_id_type=open_id&page_size=50&page_token=${pageToken}`
        : `https://open.feishu.cn/open-apis/contact/v3/users?department_id_type=open_department_id&user_id_type=open_id&page_size=50`;
      const userRes = await fetch(userUrl, { headers: { 'Authorization': `Bearer ${token}` } });
      const userData = await userRes.json();
      if (userData.data?.items) feishuUsers.push(...userData.data.items);
      pageToken = userData.data?.page_token || '';
    } while (pageToken);

    const localUsers = await db.prepare('SELECT id,username,email,display_name,department,job_title,phone,employee_id FROM users WHERE is_active = 1').all();

    let pushed = 0, created = 0, updated = 0, skipped = 0;
    for (const u of localUsers) {
      const userid = normalizeExternalUserid(u.employee_id || u.username, u.id);
      const mobile = normalizePhoneForExternal(u.phone);
      if (!userid) { skipped++; continue; }

      const matched = feishuUsers.find(fu =>
        (fu.union_id && fu.union_id.toLowerCase() === userid.toLowerCase()) ||
        (fu.user_id && fu.user_id.toLowerCase() === userid.toLowerCase()) ||
        (fu.employee_no && u.employee_id && String(fu.employee_no).toLowerCase() === String(u.employee_id).toLowerCase()) ||
        (fu.email && u.email && String(fu.email).toLowerCase() === String(u.email).toLowerCase())
      );

      if (matched) {
        const updateRes = await fetch(`https://open.feishu.cn/open-apis/contact/v3/users/${matched.open_id}?user_id_type=open_id`, {
          method: 'PATCH',
          headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: String(u.display_name || u.username || userid).trim(),
            email: normalizeEmailForExternal(u.email) || undefined,
            mobile: mobile || undefined,
            employee_no: u.employee_id || undefined,
            job_title: u.job_title || undefined
          })
        });
        const updateData = await updateRes.json();
        if (updateData.code !== 0) throw new Error(`飞书更新成员 ${matched.open_id} 失败: ${updateData.msg || JSON.stringify(updateData)}`);
        pushed++; updated++;
        continue;
      }

      if (!mobile) { skipped++; continue; }
      const createRes = await fetch('https://open.feishu.cn/open-apis/contact/v3/users?user_id_type=user_id&department_id_type=department_id', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          user_id: userid,
          name: String(u.display_name || u.username || userid).trim(),
          email: normalizeEmailForExternal(u.email) || undefined,
          mobile,
          department_ids: ['0'],
          employee_no: u.employee_id || undefined,
          job_title: u.job_title || undefined,
          employee_type: 1
        })
      });
      const createData = await createRes.json();
      if (createData.code !== 0) throw new Error(`飞书新增成员 ${userid} 失败: ${createData.msg || JSON.stringify(createData)}`);
      pushed++; created++;
    }

    await insertSyncLog(db, req, {
      loginType: 'sync_to_feishu',
      status: 'success',
      message: { pushed, created, updated, skipped, total: localUsers.length }
    });

    res.json({ success: true, result: { provider: 'feishu', local_total: localUsers.length, pushed, created, updated, skipped } });
  } catch (err) {
    console.error('[Sync to Feishu]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── 同步飞书部门 ──────────────────────────────────────────

router.post('/sync-departments/feishu', async (req, res) => {
  const db = getDb();
  const cfg = await getSettingsMap(db);

  const appId = cfg.feishu_app_id;
  const appSecret = cfg.feishu_app_secret;
  if (!appId || !appSecret) {
    return res.status(400).json({ error: '飞书配置不完整' });
  }

  try {
    const token = await getFeishuAccessToken(appId, appSecret);
    const deptRes = await fetch('https://open.feishu.cn/open-apis/contact/v3/departments?department_id_type=open_department_id&user_id_type=open_id&fetch_child=true', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const deptData = await deptRes.json();
    const departments = deptData.data?.items || [];

    const upsertSql = db.type === 'mysql'
      ? 'INSERT INTO departments (id, external_id, name, parent_id, source) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),parent_id=VALUES(parent_id)'
      : "INSERT INTO departments (id, external_id, name, parent_id, source) VALUES (?,?,?,?,?) ON CONFLICT(external_id) DO UPDATE SET name=excluded.name,parent_id=excluded.parent_id";
    const upsert = db.prepare(upsertSql);
    for (const dept of departments) {
      await upsert.run(require('crypto').randomUUID(), dept.open_department_id, dept.name, dept.parent_department_id || null, 'feishu');
    }

    await insertSyncLog(db, req, {
      loginType: 'sync_dept_feishu',
      status: 'success',
      message: { total: departments.length }
    });

    res.json({ success: true, result: { provider: 'feishu', total: departments.length } });
  } catch (err) {
    console.error('[Sync Depts Feishu]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─── 获取同步历史 ─────────────────────────────────────────

router.get('/history', async (req, res) => {
  const db = getDb();
  const { limit = 20 } = req.query;
    const logs = await db.prepare(`
      SELECT
        al.id,
        al.user_id,
        COALESCE(u.display_name, al.username, '系统') AS display_name,
        al.username,
        al.ip,
        al.status,
        al.action,
        al.details,
        al.created_at
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.user_id
      WHERE al.resource_type = 'sync' AND al.action IN ('SYNC_WECHAT','SYNC_DINGTALK','SYNC_FEISHU')
      ORDER BY al.created_at DESC
      LIMIT ?
    `).all(parseInt(limit));
  const normalized = logs.map(log => {
    let details = log.details;
    if (typeof details === 'string') {
      try { details = JSON.parse(details); } catch (e) { /* keep raw string */ }
    }
    const loginType = details?.loginType || (String(log.action || '').replace('SYNC_', 'sync_').toLowerCase());
    const errorMsg = details && typeof details === 'object'
      ? JSON.stringify(details.message ?? details)
      : String(details || '');
    return {
      id: log.id,
      user_id: log.user_id,
      display_name: log.display_name,
      username: log.username,
      ip: log.ip,
      login_type: loginType,
      status: log.status,
      error_msg: errorMsg,
      created_at: log.created_at
    };
  });
  res.json({ logs: normalized });
});

// ─── 部门架构同步 ───────────────────────────────────────────

// 同步企业微信部门
router.post('/sync-departments/wechat', async (req, res) => {
  const db = getDb();
  const cfg = await getSettingsMap(db);

  const corpId = cfg.wechat_work_corp_id;
  const secret = cfg.wechat_work_client_secret;
  if (!corpId || !secret) {
    return res.status(400).json({ error: '企业微信配置不完整' });
  }

  try {
    const token = await getWechatAccessToken(corpId, secret);
    // 获取所有部门
    const deptRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/department/list?access_token=${token}&id=1`);
    const deptData = await deptRes.json();
    const departments = deptData.department || [];

    let created = 0, updated = 0;
    const upsertSql2 = db.type === 'mysql'
      ? 'INSERT INTO departments (id, external_id, name, parent_id, source) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),parent_id=VALUES(parent_id)'
      : "INSERT INTO departments (id, external_id, name, parent_id, source) VALUES (?,?,?,?,?) ON CONFLICT(external_id) DO UPDATE SET name=excluded.name,parent_id=excluded.parent_id";
    const upsert2 = db.prepare(upsertSql2);
    for (const dept of departments) {
      const parentId = dept.parentid === 1 ? null : String(dept.parentid);
      await upsert2.run(require('crypto').randomUUID(), String(dept.id), dept.name, parentId, 'wechat');
      created++;
    }

    await insertSyncLog(db, req, {
      loginType: 'sync_dept_wechat',
      status: 'success',
      message: { created: departments.length }
    });

    res.json({ success: true, result: { provider: 'wechat_work', total: departments.length } });
  } catch (err) {
    console.error('[Sync Depts WeChat]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// 同步钉钉部门
router.post('/sync-departments/dingtalk', async (req, res) => {
  const db = getDb();
  const cfg = await getSettingsMap(db);

  const appKey = cfg.dingtalk_app_key;
  const appSecret = cfg.dingtalk_app_secret;
  if (!appKey || !appSecret) {
    return res.status(400).json({ error: '钉钉配置不完整' });
  }

  try {
    const token = await getDingtalkAccessToken(appKey, appSecret);
    const deptRes = await fetch('https://oapi.dingtalk.com/topapi/v2/department/listsub?access_token=' + token, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dept_id: 1 })
    });
    const { result: deptResult = {} } = await deptRes.json();
    const departments = deptResult.dept_list || [];

    const upsertSql3 = db.type === 'mysql'
      ? 'INSERT INTO departments (id, external_id, name, parent_id, source) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),parent_id=VALUES(parent_id)'
      : "INSERT INTO departments (id, external_id, name, parent_id, source) VALUES (?,?,?,?,?) ON CONFLICT(external_id) DO UPDATE SET name=excluded.name,parent_id=excluded.parent_id";
    const upsert3 = db.prepare(upsertSql3);
    for (const dept of departments) {
      await upsert3.run(require('crypto').randomUUID(), String(dept.dept_id), dept.name, dept.parent_id === 1 ? null : String(dept.parent_id), 'dingtalk');
    }

    await insertSyncLog(db, req, {
      loginType: 'sync_dept_dingtalk',
      status: 'success',
      message: { created: departments.length }
    });

    res.json({ success: true, result: { provider: 'dingtalk', total: departments.length } });
  } catch (err) {
    console.error('[Sync Depts DingTalk]', err.message);
    res.status(500).json({ error: err.message });
  }
});

// 获取本地部门列表
router.get('/departments', async (req, res) => {
  const db = getDb();
  const { source } = req.query;
  let query = 'SELECT * FROM departments';
  const params = [];
  if (source && source !== 'all') {
    query += ' WHERE source = ?';
    params.push(source);
  }
  query += ' ORDER BY source, name';
  const departments = await db.prepare(query).all(...params);
  res.json({ departments });
});

// ─── 定时任务管理 ───────────────────────────────────────────

let scheduledJobs = {};

// 企业微信同步执行（供定时任务调用）
async function runWechatSync(db, direction) {
  const cfg = await getSettingsMap(db);
  const corpId = cfg.wechat_work_corp_id;
  const secret = cfg.wechat_work_client_secret;
  if (!corpId || !secret) throw new Error('企业微信配置不完整');
  const token = await getWechatAccessToken(corpId, secret);

  if (direction === 'from' || direction === 'both') {
    // ── 同步部门 ──
    const deptListRes = await fetch(`https://qyapi.weixin.qq.com/cgi-bin/department/list?access_token=${token}&id=1`);
    const deptListData = await deptListRes.json();
    const departments = deptListData.department || [];
    const wxDeptIdToLocalId = {};

    const deptUpsertSql = db.type === 'mysql'
      ? 'INSERT INTO departments (id, external_id, name, parent_id, source) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),parent_id=VALUES(parent_id)'
      : "INSERT INTO departments (id, external_id, name, parent_id, source) VALUES (?,?,?,?,?) ON CONFLICT(external_id) DO UPDATE SET name=excluded.name,parent_id=excluded.parent_id";
    const deptUpsert = db.prepare(deptUpsertSql);

    for (const dept of departments) {
      const wxDeptId = String(dept.id);
      const parentId = (!dept.parentid || dept.parentid === 0) ? null : String(dept.parentid);
      const existing = await db.prepare('SELECT id FROM departments WHERE external_id = ?').get(wxDeptId);
      const localId = existing ? existing.id : uuidv4();
      await deptUpsert.run(localId, wxDeptId, dept.name, parentId, 'wechat');
      wxDeptIdToLocalId[wxDeptId] = localId;
    }

    for (const dept of departments) {
      const wxDeptId = String(dept.id);
      const parentId = (!dept.parentid || dept.parentid === 0) ? null : String(dept.parentid);
      if (parentId && wxDeptIdToLocalId[parentId]) {
        await db.prepare('UPDATE departments SET parent_id = ? WHERE external_id = ?').run(wxDeptIdToLocalId[parentId], wxDeptId);
      } else if (!parentId) {
        await db.prepare('UPDATE departments SET parent_id = NULL WHERE external_id = ?').run(wxDeptId);
      }
    }

    // ── 同步用户 ──
    const departmentMap = normalizeWechatDepartments(departments);
    const { userlist = [] } = await (await fetch(
      `https://qyapi.weixin.qq.com/cgi-bin/user/list?access_token=${token}&department_id=1&fetch_child=1&status=0`
    )).json();
    let created = 0, updated = 0;
    const checkExist = db.prepare('SELECT id FROM users WHERE username=? OR employee_id=? OR wechat_userid=?');

    for (const wu of userlist) {
      const username = wu.userid || wu.name;
      if (!username) continue;
      const departmentNames = getWechatDepartmentNames(wu.department, departmentMap);
      const exist = await checkExist.get(username, wu.userid || '', wu.userid || '');
      let userId;
      if (!exist) {
        userId = uuidv4();
        await db.prepare('INSERT INTO users (id,username,email,password_manual,display_name,department,job_title,wechat_userid,source,is_active,created_at) VALUES (?,?,?,?,?,?,?,?,?,1,CURRENT_TIMESTAMP)')
          .run(userId, username, `${username}@wechat.local`, 0, wu.name || username, departmentNames, wu.position || '', wu.userid || '', 'wechat');
        created++;
      } else {
        userId = exist.id;
        await db.prepare('UPDATE users SET display_name=?,department=?,job_title=?,wechat_userid=?,is_active=1,updated_at=CURRENT_TIMESTAMP WHERE id=?')
          .run(wu.name || username, departmentNames, wu.position || '', wu.userid || '', exist.id);
        updated++;
      }

      // 关联用户与部门
      const userDeptIds = parseWechatDepartmentIds(wu.department);
      if (userId && userDeptIds.length > 0) {
        const wechatLocalDeptIds = Object.values(wxDeptIdToLocalId);
        if (wechatLocalDeptIds.length > 0) {
          const ph = wechatLocalDeptIds.map(() => '?').join(',');
          await db.prepare(`DELETE FROM user_departments WHERE user_id = ? AND department_id IN (${ph})`).run(userId, ...wechatLocalDeptIds);
        }
        for (let i = 0; i < userDeptIds.length; i++) {
          const localDeptId = wxDeptIdToLocalId[String(userDeptIds[i])];
          if (localDeptId) {
            try { await db.prepare('INSERT INTO user_departments (user_id, department_id, is_primary) VALUES (?, ?, ?)').run(userId, localDeptId, i === 0 ? 1 : 0); } catch (e) { /* dup */ }
          }
        }
      }
    }
    await insertSyncLog(db, null, {
      loginType: 'sync_wechat',
      status: 'success',
      message: { scheduled: true, created, updated, departments: departments.length }
    });
  }

  if (direction === 'to' || direction === 'both') {
    const { userlist: wx = [] } = await (await fetch(
      `https://qyapi.weixin.qq.com/cgi-bin/user/list?access_token=${token}&department_id=1&fetch_child=1&status=0`
    )).json();
    const localUsers = await db.prepare('SELECT username,email,display_name,department,job_title,phone FROM users WHERE is_active=1').all();
    let pushed = 0;
    for (const u of localUsers) {
      const m = wx.find(w =>
        (w.userid && w.userid.toLowerCase() === u.username.toLowerCase())
      );
      if (!m) continue;
      await fetch(`https://qyapi.weixin.qq.com/cgi-bin/user/update?access_token=${token}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userid: m.userid, name: u.display_name, position: u.job_title || undefined })
      });
      pushed++;
    }
    await insertSyncLog(db, null, {
      loginType: 'sync_to_wechat',
      status: 'success',
      message: { scheduled: true, pushed }
    });
  }
}

// 钉钉同步执行（供定时任务调用）
async function runDingtalkSync(db, direction) {
  const cfg = await getSettingsMap(db);
  const appKey = cfg.dingtalk_app_key, appSecret = cfg.dingtalk_app_secret;
  if (!appKey || !appSecret) throw new Error('钉钉配置不完整');
  const token = await getDingtalkAccessToken(appKey, appSecret);

  if (direction === 'from' || direction === 'both') {
    const { result: { list: dt = [] } = {} } = await (await fetch(
      'https://oapi.dingtalk.com/topapi/user/listbypage?access_token=' + token, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dept_id: 1, offset: 0, size: 50, order: 'custom', lang: 'zh_CN' })
      })).json();
    let created = 0, updated = 0;
    for (const du of dt) {
      const username = du.unionid || du.userid || du.name;
      if (!username) continue;
      const exist = await db.prepare('SELECT id FROM users WHERE username=?').get(username);
      if (!exist) {
        await db.prepare('INSERT INTO users (id,username,email,password_manual,display_name,department,job_title,phone,employee_id,dingtalk_userid,source,is_active,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,1,CURRENT_TIMESTAMP)')
          .run(uuidv4(), username, du.email || `${username}@dingtalk.local`, 0, du.name || username, du.dept_id_list || '', du.title || '', du.mobile || '', du.job_number || '', du.userid || '', 'dingtalk');
        created++;
      } else {
        await db.prepare('UPDATE users SET email=COALESCE(NULLIF(?, \'\'), email),display_name=?,department=?,job_title=?,phone=COALESCE(NULLIF(?, \'\'), phone),employee_id=?,dingtalk_userid=?,is_active=1,updated_at=CURRENT_TIMESTAMP WHERE username=?')
          .run(du.email || '', du.name || username, du.dept_id_list || '', du.title || '', du.mobile || '', du.job_number || '', du.userid || '', username);
        updated++;
      }
    }
    await insertSyncLog(db, null, {
      loginType: 'sync_dingtalk',
      status: 'success',
      message: { scheduled: true, created, updated }
    });
  }

  if (direction === 'to' || direction === 'both') {
    const { result: { list: dt = [] } = {} } = await (await fetch(
      'https://oapi.dingtalk.com/topapi/user/listbypage?access_token=' + token, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dept_id: 1, offset: 0, size: 50 })
      })).json();
    const localUsers = await db.prepare('SELECT username,email,display_name,department,job_title,phone FROM users WHERE is_active=1').all();
    let pushed = 0;
    for (const u of localUsers) {
      const m = dt.find(d =>
        (d.userid && d.userid.toLowerCase() === u.username.toLowerCase())
      );
      if (!m) continue;
      await fetch('https://oapi.dingtalk.com/topapi/user/update?access_token=' + token, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userid: m.userid, name: u.display_name, email: `${u.username}@dingtalk.local` })
      });
      pushed++;
    }
    await insertSyncLog(db, null, {
      loginType: 'sync_to_dingtalk',
      status: 'success',
      message: { scheduled: true, pushed }
    });
  }
}

// 飞书同步执行（供定时任务调用）
async function runFeishuSync(db, direction) {
  const cfg = await getSettingsMap(db);
  const appId = cfg.feishu_app_id, appSecret = cfg.feishu_app_secret;
  if (!appId || !appSecret) throw new Error('飞书配置不完整');
  const token = await getFeishuAccessToken(appId, appSecret);

  if (direction === 'from' || direction === 'both') {
    let pageToken = '';
    let feishuUsers = [];
    do {
      const userUrl = pageToken
        ? `https://open.feishu.cn/open-apis/contact/v3/users?department_id_type=open_department_id&user_id_type=open_id&page_size=50&page_token=${pageToken}`
        : `https://open.feishu.cn/open-apis/contact/v3/users?department_id_type=open_department_id&user_id_type=open_id&page_size=50`;
      const userRes = await fetch(userUrl, { headers: { 'Authorization': `Bearer ${token}` } });
      const userData = await userRes.json();
      if (userData.data?.items) feishuUsers.push(...userData.data.items);
      pageToken = userData.data?.page_token || '';
    } while (pageToken);

    let created = 0, updated = 0;
    for (const fu of feishuUsers) {
      const username = fu.union_id || fu.open_id;
      if (!username) continue;
      const exist = await db.prepare('SELECT id FROM users WHERE username=?').get(username);
      if (!exist) {
        await db.prepare('INSERT INTO users (id,username,email,password_manual,display_name,department,job_title,phone,source,is_active,created_at) VALUES (?,?,?,?,?,?,?,?,?,1,CURRENT_TIMESTAMP)')
          .run(uuidv4(), username, fu.email || `${username}@feishu.local`, 0, fu.name || username, (fu.departments || []).map(d => d.name).join(','), fu.job_title || '', fu.mobile || '', 'feishu');
        created++;
      } else {
        await db.prepare('UPDATE users SET email=COALESCE(NULLIF(?, \'\'), email),display_name=?,department=?,job_title=?,phone=COALESCE(NULLIF(?, \'\'), phone),is_active=1,updated_at=CURRENT_TIMESTAMP WHERE username=?')
          .run(fu.email || '', fu.name || username, (fu.departments || []).map(d => d.name).join(','), fu.job_title || '', fu.mobile || '', username);
        updated++;
      }
    }
    await insertSyncLog(db, null, {
      loginType: 'sync_feishu',
      status: 'success',
      message: { scheduled: true, created, updated }
    });
  }

  if (direction === 'to' || direction === 'both') {
    let pageToken = '';
    let feishuUsers = [];
    do {
      const userUrl = pageToken
        ? `https://open.feishu.cn/open-apis/contact/v3/users?department_id_type=open_department_id&user_id_type=open_id&page_size=50&page_token=${pageToken}`
        : `https://open.feishu.cn/open-apis/contact/v3/users?department_id_type=open_department_id&user_id_type=open_id&page_size=50`;
      const userRes = await fetch(userUrl, { headers: { 'Authorization': `Bearer ${token}` } });
      const userData = await userRes.json();
      if (userData.data?.items) feishuUsers.push(...userData.data.items);
      pageToken = userData.data?.page_token || '';
    } while (pageToken);

    const localUsers = await db.prepare('SELECT username,email,display_name,department,job_title,phone FROM users WHERE is_active=1').all();
    let pushed = 0;
    for (const u of localUsers) {
      const m = feishuUsers.find(fu =>
        (fu.union_id && fu.union_id.toLowerCase() === u.username.toLowerCase())
      );
      if (!m) continue;
      await fetch(`https://open.feishu.cn/open-apis/contact/v3/users/${m.open_id}?user_id_type=open_id`, {
        method: 'PATCH', headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: u.display_name })
      });
      pushed++;
    }
    await insertSyncLog(db, null, {
      loginType: 'sync_to_feishu',
      status: 'success',
      message: { scheduled: true, pushed }
    });
  }
}

// 启动定时任务
async function startScheduledSync() {
  const db = getDb();
  const cronCfg = await getSyncConfig(db);
  stopScheduledSync();
  if (cronCfg.wechat_sync_enabled === '1' && cronCfg.wechat_sync_cron) {
    try {
      const dir = cronCfg.wechat_sync_direction || 'from';
      scheduledJobs.wechat = cron.schedule(cronCfg.wechat_sync_cron, async () => {
        try {
          console.log('[Scheduler] 企业微信定时同步开始');
          await runWechatSync(getDb(), dir);
          console.log('[Scheduler] 企业微信定时同步完成');
        } catch (e) {
          console.error('[Scheduler] 企业微信同步失败:', e.message);
        }
      });
      console.log('[Scheduler] 企业微信定时已启动: ' + cronCfg.wechat_sync_cron);
    } catch (e) { console.error('[Scheduler] 企业微信 cron 无效:', e.message); }
  }
  if (cronCfg.dingtalk_sync_enabled === '1' && cronCfg.dingtalk_sync_cron) {
    try {
      const dir = cronCfg.dingtalk_sync_direction || 'from';
      scheduledJobs.dingtalk = cron.schedule(cronCfg.dingtalk_sync_cron, async () => {
        try {
          console.log('[Scheduler] 钉钉定时同步开始');
          await runDingtalkSync(getDb(), dir);
          console.log('[Scheduler] 钉钉定时同步完成');
        } catch (e) {
          console.error('[Scheduler] 钉钉同步失败:', e.message);
        }
      });
      console.log('[Scheduler] 钉钉定时已启动: ' + cronCfg.dingtalk_sync_cron);
    } catch (e) { console.error('[Scheduler] 钉钉 cron 无效:', e.message); }
  }
  if (cronCfg.feishu_sync_enabled === '1' && cronCfg.feishu_sync_cron) {
    try {
      const dir = cronCfg.feishu_sync_direction || 'from';
      scheduledJobs.feishu = cron.schedule(cronCfg.feishu_sync_cron, async () => {
        try {
          console.log('[Scheduler] 飞书定时同步开始');
          await runFeishuSync(getDb(), dir);
          console.log('[Scheduler] 飞书定时同步完成');
        } catch (e) {
          console.error('[Scheduler] 飞书同步失败:', e.message);
        }
      });
      console.log('[Scheduler] 飞书定时已启动: ' + cronCfg.feishu_sync_cron);
    } catch (e) { console.error('[Scheduler] 飞书 cron 无效:', e.message); }
  }
}

function stopScheduledSync() {
  if (scheduledJobs.wechat) { scheduledJobs.wechat.stop(); delete scheduledJobs.wechat; }
  if (scheduledJobs.dingtalk) { scheduledJobs.dingtalk.stop(); delete scheduledJobs.dingtalk; }
  if (scheduledJobs.feishu) { scheduledJobs.feishu.stop(); delete scheduledJobs.feishu; }
  console.log('[Scheduler] 定时任务已停止');
}

// 获取定时配置
router.get('/schedule', async (req, res) => {
  const db = getDb();
  const cfg = await getSyncConfig(db);
  res.json({
    wechat:   { enabled: cfg.wechat_sync_enabled === '1',   cron: cfg.wechat_sync_cron || '0 2 * * *',   direction: cfg.wechat_sync_direction || 'from' },
    dingtalk: { enabled: cfg.dingtalk_sync_enabled === '1', cron: cfg.dingtalk_sync_cron || '0 3 * * *', direction: cfg.dingtalk_sync_direction || 'from' },
    feishu:   { enabled: cfg.feishu_sync_enabled === '1',    cron: cfg.feishu_sync_cron || '0 4 * * *',   direction: cfg.feishu_sync_direction || 'from' }
  });
});

// 保存定时配置
router.put('/schedule', async (req, res) => {
  const db = getDb();
  const { wechat, dingtalk, feishu } = req.body;
  const keyCol = getSettingsKeyColumn(db);
  const upsertSqlSched = db.type === 'mysql'
    ? `INSERT INTO system_settings (${keyCol},value,updated_at) VALUES (?,?,CURRENT_TIMESTAMP) ON DUPLICATE KEY UPDATE value=VALUES(value),updated_at=CURRENT_TIMESTAMP`
    : `INSERT INTO system_settings (${keyCol},value,updated_at) VALUES (?,?,CURRENT_TIMESTAMP) ON CONFLICT(${keyCol}) DO UPDATE SET value=excluded.value,updated_at=CURRENT_TIMESTAMP`;
  const upsert = db.prepare(upsertSqlSched);
  if (wechat) {
    await upsert.run('wechat_sync_enabled', wechat.enabled ? '1' : '0');
    if (wechat.cron) await upsert.run('wechat_sync_cron', wechat.cron);
    if (wechat.direction) await upsert.run('wechat_sync_direction', wechat.direction);
  }
  if (dingtalk) {
    await upsert.run('dingtalk_sync_enabled', dingtalk.enabled ? '1' : '0');
    if (dingtalk.cron) await upsert.run('dingtalk_sync_cron', dingtalk.cron);
    if (dingtalk.direction) await upsert.run('dingtalk_sync_direction', dingtalk.direction);
  }
  if (feishu) {
    await upsert.run('feishu_sync_enabled', feishu.enabled ? '1' : '0');
    if (feishu.cron) await upsert.run('feishu_sync_cron', feishu.cron);
    if (feishu.direction) await upsert.run('feishu_sync_direction', feishu.direction);
  }
  try {
    await logAudit({
      ...getAuditContext(req),
      action: ACTIONS.SYNC_SCHEDULE_UPDATE,
      resourceType: 'sync',
      details: {
        wechat: wechat || null,
        dingtalk: dingtalk || null,
        feishu: feishu || null
      }
    });
  } catch (e) {
    console.error('[Schedule] 记录定时配置审计失败:', e.message);
  }
  await startScheduledSync();
  res.json({ success: true });
});

module.exports = { router, startScheduledSync, stopScheduledSync };
