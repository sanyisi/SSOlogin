const express = require('express');
const bcrypt = require('bcryptjs');
const { getDb, hasUserSetPassword } = require('../models/db');
const { authMiddleware, adminMiddleware } = require('../middleware/auth');
const { logAudit, getAuditContext, ACTIONS } = require('../models/audit');
const { ensureSettingsTable, getSetting } = require('../models/settings');
const { runLogCleanup, getLogStats } = require('../models/logCleanup');
const { blacklistAllUserTokens } = require('../models/tokenBlacklist');

const router = express.Router();

// ─── 内存缓存（stats 等聚合查询）───
const _cache = new Map();
function getCached(key, ttlMs, fn) {
  const entry = _cache.get(key);
  if (entry && Date.now() - entry.time < ttlMs) return entry.data;
  const data = fn();
  _cache.set(key, { data, time: Date.now() });
  return data;
}
function invalidateCache(prefix) {
  for (const k of _cache.keys()) {
    if (!prefix || k.startsWith(prefix)) _cache.delete(k);
  }
}

function normalizeOptionalId(value) {
  if (value === undefined || value === null) return null;
  const normalized = String(value).trim();
  return normalized || null;
}

function normalizeNullableText(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const normalized = String(value).trim();
  return normalized || null;
}

function normalizeNullableEmail(value) {
  const normalized = normalizeNullableText(value);
  return normalized ? normalized.toLowerCase() : normalized;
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
    console.warn('[Users] 检查第三方绑定失败:', e.message);
    return false;
  }
}

function hasFieldChanged(oldValue, newValue) {
  const oldNormalized = normalizeNullableText(oldValue);
  const newNormalized = normalizeNullableText(newValue);
  return (oldNormalized || '') !== (newNormalized || '');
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

async function safeLogAudit(options) {
  try {
    await logAudit(options);
  } catch (e) {
    console.error('[Users] 记录审计日志失败:', e.message);
  }
}

async function validateManagerAssignment(db, userId, rawManagerId) {
  const normalizedUserId = normalizeOptionalId(userId);
  const managerId = normalizeOptionalId(rawManagerId);

  if (!normalizedUserId) {
    return { error: '用户 ID 不能为空' };
  }

  if (!managerId) {
    return { managerId: null, managerUser: null };
  }

  if (managerId === normalizedUserId) {
    return { error: '不能将自己设为自己的上级' };
  }

  const managerUser = await db.prepare('SELECT id, username, display_name FROM users WHERE id = ?').get(managerId);
  if (!managerUser) {
    return { error: '上级用户不存在' };
  }

  if (await wouldCreateManagerCycle(db, normalizedUserId, managerId)) {
    return { error: '不能形成循环的上下级关系' };
  }

  return { managerId, managerUser };
}

async function fetchUserWithManager(db, userId) {
  return db.prepare(`
    SELECT u.id, u.username, u.email, u.display_name, u.role, u.is_active, u.mfa_enabled,
    u.department, u.job_title, u.phone, u.employee_id, u.wechat_userid, u.dingtalk_userid,
    u.wechat_profile_data, u.source, u.manager_id, u.created_at, u.last_login,
    m.username as manager_username, m.display_name as manager_display_name
    FROM users u LEFT JOIN users m ON u.manager_id = m.id WHERE u.id = ?
  `).get(userId);
}

async function wouldCreateManagerCycle(db, userId, managerId) {
  if (!userId || !managerId) return false;
  if (userId === managerId) return true;

  let currentId = managerId;
  const visited = new Set();
  while (currentId && !visited.has(currentId)) {
    if (currentId === userId) return true;
    visited.add(currentId);
    const row = await db.prepare('SELECT manager_id FROM users WHERE id = ?').get(currentId);
    currentId = row?.manager_id || null;
  }

  return false;
}

async function wouldCreateDepartmentCycle(db, departmentId, parentId) {
  if (!departmentId || !parentId) return false;
  if (departmentId === parentId) return true;

  let currentId = parentId;
  const visited = new Set();
  while (currentId && !visited.has(currentId)) {
    if (currentId === departmentId) return true;
    visited.add(currentId);
    const row = await db.prepare('SELECT parent_id FROM departments WHERE id = ?').get(currentId);
    currentId = row?.parent_id || null;
  }

  return false;
}

// ─── 具体路径（必须在 /:id 之前注册）───

// POST 创建用户（管理员）
router.post('/', authMiddleware, adminMiddleware, async (req, res) => {
  const {
    username, email, password, display_name, role,
    department, job_title, phone, employee_id, wechat_userid, dingtalk_userid
  } = req.body;
  const db = getDb();

  if (!username || !email || !password) {
    return res.status(400).json({ error: '用户名、邮箱、密码必填' });
  }
  if (username.length < 3) return res.status(400).json({ error: '用户名至少 3 位' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: '邮箱格式不正确' });
  if (password.length < 8) return res.status(400).json({ error: '密码至少 8 位' });

  // 检查重复
  const existUser = await db.prepare('SELECT id FROM users WHERE username = ? OR email = ?').get(username, email);
  if (existUser) return res.status(409).json({ error: '用户名或邮箱已被占用' });

  const hash = await bcrypt.hash(password, 12);
  const id = require('crypto').randomUUID();
  await db.prepare(`
    INSERT INTO users (id, username, email, password_hash, password_manual, display_name, role,
      department, job_title, phone, employee_id, wechat_userid, dingtalk_userid, source)
    VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, 'local')
  `).run(
    id, username, email, hash, display_name || username, role || 'user',
    department || null, job_title || null, phone || null, employee_id || null,
    wechat_userid || null, dingtalk_userid || null
  );

  const user = await db.prepare(
    'SELECT id, username, email, display_name, role, is_active, mfa_enabled, department, job_title, phone, employee_id, wechat_userid, dingtalk_userid, wechat_profile_data, source, created_at, last_login FROM users WHERE id = ?'
  ).get(id);

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.USER_CREATE,
    resourceType: 'user',
    resourceId: id,
    details: { username, email, role: role || 'user' }
  });

  res.status(201).json({ success: true, user });
});

// 用户列表（管理员）
router.get('/', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();

  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 20));
  const { search, role, status } = req.query;
  const offset = (page - 1) * limit;

  let where = [];
  let params = [];

  if (search) {
    where.push('(username LIKE ? OR email LIKE ? OR display_name LIKE ?)');
    const s = `%${search}%`;
    params.push(s, s, s);
  }
  if (role && role !== 'all') {
    where.push('role = ?');
    params.push(role);
  }
  if (status && status !== 'all') {
    where.push('is_active = ?');
    params.push(status === 'active' ? 1 : 0);
  }

  const whereStr = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const query = `SELECT id, username, email, display_name, role, is_active, mfa_enabled,
    department, job_title, phone, employee_id, wechat_userid, dingtalk_userid, wechat_profile_data, source,
    manager_id, created_at, last_login,
    CASE WHEN (source IS NOT NULL AND source <> '' AND source <> 'local') OR wechat_userid IS NOT NULL OR dingtalk_userid IS NOT NULL OR EXISTS (SELECT 1 FROM oauth_connections oc WHERE oc.user_id = users.id) THEN 1 ELSE 0 END AS contact_managed
    FROM users${whereStr} ORDER BY created_at DESC LIMIT ? OFFSET ?`;
  const countQuery = `SELECT COUNT(*) as count FROM users${whereStr}`;

  const users = await db.prepare(query).all(...params, parseInt(limit), parseInt(offset));
  const total = (await db.prepare(countQuery).get(...params)).count;

  res.json({ users, total, page: parseInt(page), limit: parseInt(limit) });
});

// 统计数据（概览，30秒缓存）
router.get('/stats', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const data = await getCached('stats', 30000, async () => {
    // 合并 users/apps 计数为单次查询（减少 MySQL 往返）
    const userCounts = await db.prepare(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) as active,
        SUM(CASE WHEN mfa_enabled = 1 THEN 1 ELSE 0 END) as mfa
      FROM users
    `).get();
    const totalApps = (await db.prepare('SELECT COUNT(*) as count FROM sso_apps WHERE is_active != -1').get()).count;

    const recentLogins = await db.prepare(
      `SELECT ll.id, ll.user_id, ll.username, u.display_name AS display_name, ll.ip, ll.login_type, ll.status, ll.created_at
       FROM login_logs ll
       LEFT JOIN users u ON u.id = ll.user_id
       WHERE ll.login_type NOT LIKE 'sync_%'
       ORDER BY ll.created_at DESC
       LIMIT 10`
    ).all();

    let todayLogins = 0, failedLogins = 0, trend = [], loginTypes = [];

    if (db.type === 'mysql') {
      // 合并今日成功/失败为单次查询
      const todayStats = await db.prepare(`
        SELECT
          SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) as success_count,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed_count
        FROM login_logs WHERE DATE(created_at) = CURDATE() AND login_type NOT LIKE 'sync_%'
      `).get();
      todayLogins = (todayStats && todayStats.success_count) ? parseInt(todayStats.success_count) : 0;
      failedLogins = (todayStats && todayStats.failed_count) ? parseInt(todayStats.failed_count) : 0;

      trend = await db.prepare(`
        SELECT
          DATE(created_at) as date,
          COUNT(*) as total,
          SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) as success,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed
        FROM login_logs
        WHERE created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY) AND login_type NOT LIKE 'sync_%'
        GROUP BY DATE(created_at)
        ORDER BY date ASC
      `).all();

      loginTypes = await db.prepare(`
        SELECT login_type, COUNT(*) as count
        FROM login_logs
        WHERE status = 'success' AND created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY) AND login_type NOT LIKE 'sync_%'
        GROUP BY login_type
      `).all();
    } else {
      const todayStats = await db.prepare(`
        SELECT
          SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) as success_count,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed_count
        FROM login_logs WHERE date(created_at) = date('now') AND login_type NOT LIKE 'sync_%'
      `).get();
      todayLogins = (todayStats && todayStats.success_count) ? todayStats.success_count : 0;
      failedLogins = (todayStats && todayStats.failed_count) ? todayStats.failed_count : 0;

      trend = await db.prepare(`
        SELECT
          date(created_at) as date,
          COUNT(*) as total,
          SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) as success,
          SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed
        FROM login_logs
        WHERE created_at >= datetime('now', '-7 days') AND login_type NOT LIKE 'sync_%'
        GROUP BY date(created_at)
        ORDER BY date ASC
      `).all();

      loginTypes = await db.prepare(`
        SELECT login_type, COUNT(*) as count
        FROM login_logs
        WHERE status = 'success' AND created_at >= datetime('now', '-30 days') AND login_type NOT LIKE 'sync_%'
        GROUP BY login_type
      `).all();
    }

    return {
      totalUsers: userCounts ? userCounts.total : 0,
      activeUsers: userCounts ? (userCounts.active || 0) : 0,
      mfaUsers: userCounts ? (userCounts.mfa || 0) : 0,
      totalApps,
      todayLogins,
      failedLogins,
      recentLogins,
      trend,
      loginTypes
    };
  });

  res.json(data);
});

// 登录日志（支持筛选+分页）
router.get('/logs', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const { page = 1, limit = 30, username, status, login_type, date_from, date_to } = req.query;
  const offset = (page - 1) * limit;

  let where = [];
  let params = [];

  if (username) { where.push("(u.display_name LIKE ? OR ll.username LIKE ?)"); params.push(`%${username}%`, `%${username}%`); }
  where.push("ll.login_type NOT LIKE 'sync_%'");
  if (status && status !== 'all') { where.push('ll.status = ?'); params.push(status); }
  if (login_type && login_type !== 'all') { where.push('ll.login_type = ?'); params.push(login_type); }
  // MySQL 不支持 date() 函数，使用 DATE() 代替
  if (date_from) {
    where.push(db.type === 'mysql' ? "DATE(ll.created_at) >= DATE(?)" : "date(ll.created_at) >= date(?)");
    params.push(date_from);
  }
  if (date_to) {
    where.push(db.type === 'mysql' ? "DATE(ll.created_at) <= DATE(?)" : "date(ll.created_at) <= date(?)");
    params.push(date_to);
  }

  const whereStr = where.length ? ' WHERE ' + where.join(' AND ') : '';
  // 只取前端需要的字段，减少数据传输量（去掉 user_agent 等大字段）
  const cacheKey = `logs:${page}:${limit}:${JSON.stringify({username,status,login_type,date_from,date_to})}`;
  const data = await getCached(cacheKey, 10000, async () => {
    const logs = await db.prepare(
      `SELECT ll.id, ll.user_id, ll.username, u.display_name AS display_name, ll.ip, ll.login_type, ll.status, ll.app_id, ll.error_msg, ll.created_at
       FROM login_logs ll
       LEFT JOIN users u ON u.id = ll.user_id${whereStr}
       ORDER BY ll.created_at DESC
       LIMIT ? OFFSET ?`
    ).all(...params, parseInt(limit), parseInt(offset));
    const total = (await db.prepare(`SELECT COUNT(*) as count FROM login_logs ll LEFT JOIN users u ON u.id = ll.user_id${whereStr}`).get(...params)).count;
    return { logs, total };
  });

  res.json(data);
});

// 导出日志 CSV
router.get('/logs/export', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const { username, status, login_type, date_from, date_to } = req.query;

  let where = [];
  let params = [];
  if (username) { where.push("(u.display_name LIKE ? OR ll.username LIKE ?)"); params.push(`%${username}%`, `%${username}%`); }
  where.push("ll.login_type NOT LIKE 'sync_%'");
  if (status && status !== 'all') { where.push('ll.status = ?'); params.push(status); }
  if (login_type && login_type !== 'all') { where.push('ll.login_type = ?'); params.push(login_type); }
  if (date_from) { where.push("date(ll.created_at) >= date(?)"); params.push(date_from); }
  if (date_to) { where.push("date(ll.created_at) <= date(?)"); params.push(date_to); }

  const whereStr = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const logs = await db.prepare(
    `SELECT ll.id, ll.user_id, ll.username, u.display_name AS display_name, ll.ip, ll.login_type, ll.status, ll.app_id, ll.error_msg, ll.created_at
    FROM login_logs ll
    LEFT JOIN users u ON u.id = ll.user_id${whereStr}
    ORDER BY ll.created_at DESC
    LIMIT 10000
  `).all(...params);

  // CSV 安全处理：防止 CSV 注入
  function csvSafe(val) {
    const str = String(val || '');
    // 如果以特殊字符开头，加前缀单引号防止 Excel 公式执行
    if (/^[=+\-@\t\r]/.test(str)) {
      return "'" + str.replace(/"/g, '""');
    }
    return str.replace(/"/g, '""');
  }

  const header = 'ID,名称,登录类型,状态,IP地址,错误信息,时间\n';
  const rows = logs.map(l => {
    const displayName = l.status === 'failed' ? (l.username || l.display_name || '-') : (l.display_name || l.username || '-');
    return `"${csvSafe(l.id)}","${csvSafe(displayName)}","${csvSafe(l.login_type)}","${csvSafe(l.status)}","${csvSafe(l.ip)}","${csvSafe(l.error_msg)}","${csvSafe(l.created_at)}"`;
  }).join('\n');

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="login_logs_${Date.now()}.csv"`);
  res.send('\uFEFF' + header + rows);

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.EXPORT_AUDIT,
    resourceType: 'audit',
    details: { count: logs.length }
  });
});

// 修改密码（用户本人）- 注意：/password 必须在 /:id 之前
router.put('/password', authMiddleware, async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  const db = getDb();
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.sub);

  if (!user) return res.status(404).json({ error: '用户不存在' });

  const hasPassword = hasUserSetPassword(user);
  if (hasPassword) {
    const valid = await bcrypt.compare(currentPassword || '', user.password_hash);
    if (!valid) return res.status(401).json({ error: '当前密码错误' });
  }

  if (newPassword.length < 8) return res.status(400).json({ error: '新密码至少 8 位' });

  const hash = await bcrypt.hash(newPassword, 12);
  await db.prepare('UPDATE users SET password_hash = ?, password_manual = 1 WHERE id = ?').run(hash, user.id);

  // 撤销该用户所有 access token
  await blacklistAllUserTokens(user.id);

  await logAudit({
    ...getAuditContext(req),
    action: hasPassword ? ACTIONS.USER_PASSWORD_CHANGE : ACTIONS.USER_PASSWORD_RESET,
    resourceType: 'user',
    resourceId: user.id
  });

  res.json({ success: true, message: hasPassword ? '密码修改成功' : '密码设置成功' });
});

// ─── 审计日志查询 ─────────────────────────────────────────

// 审计日志列表（支持筛选+分页）—— 必须在 /:id 之前
router.get('/audit-logs/export', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const { username, action, resource_type, date_from, date_to } = req.query;

  let where = [];
  let params = [];
  if (username) { where.push("(u.display_name LIKE ? OR ll.username LIKE ?)"); params.push(`%${username}%`, `%${username}%`); }
  if (action && action !== 'all') { where.push('action = ?'); params.push(action); }
  if (resource_type && resource_type !== 'all') { where.push('resource_type = ?'); params.push(resource_type); }
  if (date_from) { where.push("date(ll.created_at) >= date(?)"); params.push(date_from); }
  if (date_to) { where.push("date(ll.created_at) <= date(?)"); params.push(date_to); }

  const whereStr = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const logs = await db.prepare(`SELECT ll.*, COALESCE(NULLIF(u.display_name, ''), '系统') AS display_name FROM audit_logs ll LEFT JOIN users u ON u.id = ll.user_id${whereStr} ORDER BY ll.created_at DESC LIMIT 10000`).all(...params);

  function csvSafe(val) {
    const str = String(val || '');
    if (/^[=+\-@\t\r]/.test(str)) return "'" + str.replace(/"/g, '""');
    return str.replace(/"/g, '""');
  }

  const header = 'ID,用户,操作,资源类型,资源ID,详情,IP,状态,时间\n';
  const rows = logs.map(l =>
    `"${csvSafe(l.id)}","${csvSafe(l.display_name || '-')}","${csvSafe(l.action)}","${csvSafe(l.resource_type)}","${csvSafe(l.resource_id)}","${csvSafe(l.details)}","${csvSafe(l.ip)}","${csvSafe(l.status)}","${csvSafe(l.created_at)}"`
  ).join('\n');

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="audit_logs_${Date.now()}.csv"`);
  res.send('\uFEFF' + header + rows);

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.EXPORT_AUDIT,
    resourceType: 'audit',
    details: { count: logs.length }
  });
});

router.get('/audit-logs', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const { page = 1, limit = 30, username, action, resource_type, date_from, date_to } = req.query;
  const p = Math.max(1, parseInt(page) || 1);
  const l = Math.min(100, Math.max(1, parseInt(limit) || 30));
  const offset = (p - 1) * l;

  let where = [];
  let params = [];

  if (username) { where.push("(u.display_name LIKE ? OR ll.username LIKE ?)"); params.push(`%${username}%`, `%${username}%`); }
  if (action && action !== 'all') { where.push('action = ?'); params.push(action); }
  if (resource_type && resource_type !== 'all') { where.push('resource_type = ?'); params.push(resource_type); }
  if (date_from) {
    where.push(db.type === 'mysql' ? "DATE(ll.created_at) >= DATE(?)" : "date(ll.created_at) >= date(?)");
    params.push(date_from);
  }
  if (date_to) {
    where.push(db.type === 'mysql' ? "DATE(ll.created_at) <= DATE(?)" : "date(ll.created_at) <= date(?)");
    params.push(date_to);
  }

  const whereStr = where.length ? ' WHERE ' + where.join(' AND ') : '';
  const logs = await db.prepare(
    `SELECT ll.*, COALESCE(NULLIF(u.display_name, ''), '系统') AS display_name FROM audit_logs ll LEFT JOIN users u ON u.id = ll.user_id${whereStr} ORDER BY ll.created_at DESC LIMIT ? OFFSET ?`
  ).all(...params, l, offset);
  const total = (await db.prepare(`SELECT COUNT(*) as count FROM audit_logs ll LEFT JOIN users u ON u.id = ll.user_id${whereStr}`).get(...params)).count;

  res.json({ logs, total, page: p, limit: l   });
});

// ─── 日志管理（必须在 /:id 之前）───

// 获取日志统计信息
router.get('/logs/stats', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const stats = await getLogStats(db);
  res.json(stats);
});

// 手动触发日志清理
router.post('/logs/cleanup', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const { auditRetentionDays, loginRetentionDays } = req.body;

  const result = await runLogCleanup(db, {
    auditRetentionDays: auditRetentionDays ? parseInt(auditRetentionDays) : undefined,
    loginRetentionDays: loginRetentionDays ? parseInt(loginRetentionDays) : undefined
  });

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.LOG_CLEANUP,
    resourceType: 'log',
    details: result
  });

  res.json({ success: true, ...result });
});

// ─── 部门相关查询路径（必须在 /:id 之前）───

// 获取部门列表
router.get('/departments', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const { source } = req.query;
  let query = `
    SELECT d.*, 
           COALESCE(stats.member_count, 0) as member_count,
           COALESCE(stats.primary_member_count, 0) as primary_member_count
    FROM departments d
    LEFT JOIN (
      SELECT department_id,
             COUNT(*) as member_count,
             SUM(CASE WHEN is_primary = 1 THEN 1 ELSE 0 END) as primary_member_count
      FROM user_departments
      GROUP BY department_id
    ) stats ON d.id = stats.department_id
  `;
  const params = [];
  if (source && source !== 'all') {
    query += ' WHERE d.source = ?';
    params.push(source);
  }
  query += ' ORDER BY d.source, d.name';
  const departments = await db.prepare(query).all(...params);
  res.json({ departments });
});

// 获取用户的部门列表（支持 user_id 或 username）
router.get('/departments-by-user', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const { user_id, username } = req.query;
  let user = null;
  if (user_id) user = await db.prepare('SELECT id FROM users WHERE id = ?').get(user_id);
  else if (username) user = await db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  const depts = await db.prepare(`
    SELECT d.*, ud.is_primary FROM departments d
    JOIN user_departments ud ON d.id = ud.department_id
    WHERE ud.user_id = ?
  `).all(user.id);
  res.json({ departments: depts });
});

// 获取部门下的成员列表
router.get('/departments/:id/users', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const dept = await db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id);
  if (!dept) return res.status(404).json({ error: '部门不存在' });

  const users = await db.prepare(`
    SELECT u.id, u.username, u.email, u.display_name, u.role, u.is_active,
           u.department, u.job_title, u.phone, u.employee_id, u.source,
           u.manager_id, ud.is_primary,
           m.username as manager_username, m.display_name as manager_display_name
    FROM user_departments ud
    JOIN users u ON u.id = ud.user_id
    LEFT JOIN users m ON u.manager_id = m.id
    WHERE ud.department_id = ?
    ORDER BY ud.is_primary DESC, u.display_name, u.username
  `).all(req.params.id);

  res.json({ department: dept, users });
});

// 创建部门
router.post('/departments', authMiddleware, adminMiddleware, async (req, res) => {
  const { name, parent_id } = req.body;
  const db = getDb();
  if (!name || !name.trim()) return res.status(400).json({ error: '部门名称不能为空' });

  if (parent_id) {
    const parentDept = await db.prepare('SELECT id, name FROM departments WHERE id = ?').get(parent_id);
    if (!parentDept) return res.status(404).json({ error: '上级部门不存在' });
  }

  const id = require('crypto').randomUUID();
  await db.prepare(
    'INSERT INTO departments (id, name, parent_id, source) VALUES (?, ?, ?, ?)'
  ).run(id, name.trim(), parent_id || null, 'local');

  await logAudit({
    ...getAuditContext(req),
    action: 'DEPT_CREATE',
    resourceType: 'department',
    resourceId: id,
    details: { name: name.trim(), parent_id: parent_id || null }
  });

  const dept = await db.prepare('SELECT * FROM departments WHERE id = ?').get(id);
  res.json({ success: true, department: dept });
});

// 更新部门
router.put('/departments/:id', authMiddleware, adminMiddleware, async (req, res) => {
  const { name, parent_id } = req.body;
  const db = getDb();
  const dept = await db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id);
  if (!dept) return res.status(404).json({ error: '部门不存在' });

  if (parent_id) {
    const parentDept = await db.prepare('SELECT id, name FROM departments WHERE id = ?').get(parent_id);
    if (!parentDept) return res.status(404).json({ error: '上级部门不存在' });
  }

  if (await wouldCreateDepartmentCycle(db, req.params.id, parent_id || null)) {
    return res.status(400).json({ error: parent_id === req.params.id ? '不能将部门设为自己的子部门' : '不能将部门移动到自己的子孙部门下面' });
  }

  const updates = [];
  const params = [];
  if (name !== undefined && name.trim()) { updates.push('name = ?'); params.push(name.trim()); }
  if (parent_id !== undefined) { updates.push('parent_id = ?'); params.push(parent_id || null); }

  if (updates.length) {
    params.push(req.params.id);
    await db.prepare(`UPDATE departments SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  }

  await logAudit({
    ...getAuditContext(req),
    action: 'DEPT_UPDATE',
    resourceType: 'department',
    resourceId: req.params.id,
    details: { name, parent_id }
  });

  const updated = await db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id);
  res.json({ success: true, department: updated });
});

// 删除部门
router.delete('/departments/:id', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const dept = await db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id);
  if (!dept) return res.status(404).json({ error: '部门不存在' });

  // 检查是否有子部门
  const children = await db.prepare('SELECT COUNT(*) as count FROM departments WHERE parent_id = ?').get(req.params.id);
  if (children.count > 0) {
    return res.status(400).json({ error: '该部门下有子部门，请先删除子部门' });
  }

  // 检查是否有用户关联
  const userCount = await db.prepare('SELECT COUNT(*) as count FROM user_departments WHERE department_id = ?').get(req.params.id);
  if (userCount.count > 0) {
    return res.status(400).json({ error: `该部门下有 ${userCount.count} 个用户，请先移除用户` });
  }

  await db.prepare('DELETE FROM departments WHERE id = ?').run(req.params.id);

  await logAudit({
    ...getAuditContext(req),
    action: 'DEPT_DELETE',
    resourceType: 'department',
    resourceId: req.params.id,
    details: { name: dept.name }
  });

  res.json({ success: true });
});

// 分配用户到部门
router.post('/departments/:id/users', authMiddleware, adminMiddleware, async (req, res) => {
  const { user_id, is_primary } = req.body;
  const db = getDb();
  const dept = await db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id);
  if (!dept) return res.status(404).json({ error: '部门不存在' });

  const user = await db.prepare('SELECT id, username FROM users WHERE id = ?').get(user_id);
  if (!user) return res.status(404).json({ error: '用户不存在' });

  // 检查是否已关联
  const existing = await db.prepare('SELECT * FROM user_departments WHERE user_id = ? AND department_id = ?').get(user_id, req.params.id);
  if (existing) return res.status(400).json({ error: '用户已在该部门中' });

  await db.prepare('INSERT INTO user_departments (user_id, department_id, is_primary) VALUES (?, ?, ?)').run(user_id, req.params.id, is_primary ? 1 : 0);

  // 同时更新 users.department 文本字段（如果是主部门）
  if (is_primary) {
    await db.prepare('UPDATE users SET department = ? WHERE id = ?').run(dept.name, user_id);
  }

  await logAudit({
    ...getAuditContext(req),
    action: 'DEPT_ADD_USER',
    resourceType: 'department',
    resourceId: req.params.id,
    details: { user_id, username: user.username, department: dept.name }
  });

  res.json({ success: true });
});

// 从部门移除用户
router.delete('/departments/:id/users/:userId', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const dept = await db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id);
  if (!dept) return res.status(404).json({ error: '部门不存在' });

  await db.prepare('DELETE FROM user_departments WHERE user_id = ? AND department_id = ?').run(req.params.userId, req.params.id);

  await logAudit({
    ...getAuditContext(req),
    action: 'DEPT_REMOVE_USER',
    resourceType: 'department',
    resourceId: req.params.id,
    details: { user_id: req.params.userId, department: dept.name }
  });

  res.json({ success: true });
});

// ─── 下级管理 ───

// 获取指定管理员的下级用户列表
router.get('/subordinates/:managerId', authMiddleware, async (req, res) => {
  const db = getDb();
  const { managerId } = req.params;
  const currentUser = req.user;

  // 权限检查：管理员可以查看任何人的下级，普通用户只能查看自己的下级
  if (currentUser.role !== 'admin' && currentUser.sub !== managerId) {
    return res.status(403).json({ error: '无权限查看他人的下级' });
  }

  const subordinates = await db.prepare(`
    SELECT id, username, email, display_name, role, is_active, department, job_title, phone, employee_id, source, created_at, last_login
    FROM users WHERE manager_id = ? ORDER BY display_name, username
  `).all(managerId);

  const manager = await db.prepare('SELECT id, username, display_name FROM users WHERE id = ?').get(managerId);

  res.json({ subordinates, manager });
});

// 设置用户的上级
router.put('/:id/manager', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const db = getDb();
    const userId = normalizeOptionalId(req.params.id);
    const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) return res.status(404).json({ error: '用户不存在' });

    const validation = await validateManagerAssignment(db, userId, req.body.manager_id);
    if (validation.error) return res.status(400).json({ error: validation.error });

    await db.prepare('UPDATE users SET manager_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(validation.managerId, userId);

    await safeLogAudit({
      ...getAuditContext(req),
      action: 'USER_SET_MANAGER',
      resourceType: 'user',
      resourceId: userId,
      details: { username: user.username, manager_id: validation.managerId }
    });

    const updated = await fetchUserWithManager(db, userId);
    res.json({ success: true, user: updated });
  } catch (e) {
    console.error('[Users] 设置用户上级失败:', e.message);
    res.status(500).json({ error: '设置上级失败，请查看后端日志' });
  }
});

// 按部门批量设置上级
router.put('/departments/:id/manager', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const { include_children = false } = req.body;
    const db = getDb();
    const dept = await db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id);
    if (!dept) return res.status(404).json({ error: '部门不存在' });

    const targetManagerId = normalizeOptionalId(req.body.manager_id);
    let managerUser = null;
    if (targetManagerId) {
      managerUser = await db.prepare('SELECT id, username, display_name FROM users WHERE id = ?').get(targetManagerId);
      if (!managerUser) return res.status(404).json({ error: '上级用户不存在' });
    }

    const departmentIds = [req.params.id];
    if (include_children) {
      const allDepartments = await db.prepare('SELECT id, parent_id FROM departments').all();
      const queue = [req.params.id];
      while (queue.length > 0) {
        const currentId = queue.shift();
        const children = allDepartments.filter(item => item.parent_id === currentId).map(item => item.id);
        for (const childId of children) {
          if (!departmentIds.includes(childId)) {
            departmentIds.push(childId);
            queue.push(childId);
          }
        }
      }
    }

    const placeholders = departmentIds.map(() => '?').join(',');
    const users = await db.prepare(`
      SELECT DISTINCT u.id, u.username, u.display_name
      FROM users u
      JOIN user_departments ud ON u.id = ud.user_id
      WHERE ud.department_id IN (${placeholders})
      ORDER BY u.display_name, u.username
    `).all(...departmentIds);

    let updatedCount = 0;
    let skippedCount = 0;
    for (const item of users) {
      const validation = await validateManagerAssignment(db, item.id, targetManagerId);
      if (validation.error) {
        skippedCount++;
        continue;
      }
      const result = await db.prepare('UPDATE users SET manager_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(validation.managerId, item.id);
      if (result.changes > 0) updatedCount++;
    }

    await safeLogAudit({
      ...getAuditContext(req),
      action: 'USER_SET_MANAGER_BATCH',
      resourceType: 'department',
      resourceId: req.params.id,
      details: {
        department: dept.name,
        manager_id: targetManagerId,
        include_children: !!include_children,
        department_ids: departmentIds,
        updatedCount,
        skippedCount
      }
    });

    res.json({
      success: true,
      department: dept,
      manager: managerUser,
      totalUsers: users.length,
      updatedCount,
      skippedCount,
      includeChildren: !!include_children,
      departmentIds
    });
  } catch (e) {
    console.error('[Users] 批量设置部门上级失败:', e.message);
    res.status(500).json({ error: '批量设置上级失败，请查看后端日志' });
  }
});

// 获取所有用户（简化版，用于下拉选择）
router.get('/list/all', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const users = await db.prepare(
    'SELECT id, username, display_name, department, job_title FROM users WHERE is_active = 1 ORDER BY display_name, username'
  ).all();
  res.json({ users });
});

// ─── 带参数路径 ───

// 获取单个用户详情
router.get('/:id', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const user = await db.prepare(`
    SELECT u.id, u.username, u.email, u.display_name, u.role, u.is_active, u.mfa_enabled,
    u.department, u.job_title, u.phone, u.employee_id, u.wechat_userid, u.dingtalk_userid,
    u.wechat_profile_data, u.source, u.manager_id, u.created_at, u.last_login,
    m.username as manager_username, m.display_name as manager_display_name
    FROM users u LEFT JOIN users m ON u.manager_id = m.id WHERE u.id = ?
  `).get(req.params.id);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  res.json({ user });
});

// 更新用户状态
router.put('/:id/status', authMiddleware, adminMiddleware, async (req, res) => {
  const { isActive } = req.body;
  const db = getDb();
  await db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(isActive ? 1 : 0, req.params.id);

  // 禁用用户时撤销其所有 token
  if (!isActive) {
    await blacklistAllUserTokens(req.params.id);
  }

  await logAudit({
    ...getAuditContext(req),
    action: isActive ? ACTIONS.USER_ACTIVATE : ACTIONS.USER_DEACTIVATE,
    resourceType: 'user',
    resourceId: req.params.id,
    details: { isActive }
  });

  res.json({ success: true });
});

// 更新用户角色
router.put('/:id/role', authMiddleware, adminMiddleware, async (req, res) => {
  const { role } = req.body;
  const db = getDb();
  if (!['user', 'admin'].includes(role)) {
    return res.status(400).json({ error: '无效的角色' });
  }
  await db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, req.params.id);

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.USER_ROLE_CHANGE,
    resourceType: 'user',
    resourceId: req.params.id,
    details: { newRole: role }
  });

  res.json({ success: true });
});

// 编辑用户信息（管理员）
router.put('/:id/edit', authMiddleware, adminMiddleware, async (req, res) => {
  try {
    const { email, display_name, role, is_active, reset_password, department, job_title, phone, employee_id, manager_id } = req.body;
    const db = getDb();
    const userId = normalizeOptionalId(req.params.id);
    const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!user) return res.status(404).json({ error: '用户不存在' });

    const updates = [];
    const params = [];
    const isContactManaged = email !== undefined || phone !== undefined
      ? await hasThirdPartyManagedBinding(db, user)
      : false;
    const contactPolicy = isContactManaged ? await getContactEditPolicy(db) : null;

    if (email !== undefined) {
      const normalizedEmail = normalizeNullableEmail(email);
      if (contactPolicy && !contactPolicy.allowEmailEdit && hasFieldChanged(user.email, normalizedEmail)) {
        return res.status(403).json({ error: '当前账号由第三方同步管理，不允许修改邮箱' });
      }
      if (normalizedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
        return res.status(400).json({ error: '邮箱格式不正确' });
      }
      if (normalizedEmail) {
        const existEmail = await db.prepare('SELECT id FROM users WHERE email = ? AND id != ?').get(normalizedEmail, userId);
        if (existEmail) return res.status(409).json({ error: '邮箱已被其他用户占用' });
      }
      updates.push('email = ?');
      params.push(normalizedEmail);
    }
    if (display_name !== undefined) { updates.push('display_name = ?'); params.push(normalizeNullableText(display_name) || user.username); }
    if (role !== undefined && ['user', 'admin'].includes(role)) { updates.push('role = ?'); params.push(role); }
    if (is_active !== undefined) { updates.push('is_active = ?'); params.push(is_active ? 1 : 0); }
    if (department !== undefined) { updates.push('department = ?'); params.push(normalizeNullableText(department)); }
    if (job_title !== undefined) { updates.push('job_title = ?'); params.push(normalizeNullableText(job_title)); }
    if (phone !== undefined) {
      const normalizedPhone = normalizeNullableText(phone);
      if (contactPolicy && !contactPolicy.allowPhoneEdit && hasFieldChanged(user.phone, normalizedPhone)) {
        return res.status(403).json({ error: '当前账号由第三方同步管理，不允许修改手机号' });
      }
      updates.push('phone = ?');
      params.push(normalizedPhone);
    }
    if (employee_id !== undefined) { updates.push('employee_id = ?'); params.push(normalizeNullableText(employee_id)); }
    if (manager_id !== undefined) {
      const validation = await validateManagerAssignment(db, userId, manager_id);
      if (validation.error) return res.status(400).json({ error: validation.error });
      updates.push('manager_id = ?');
      params.push(validation.managerId);
    }

    if (reset_password) {
      if (reset_password.length < 8) return res.status(400).json({ error: '密码至少 8 位' });
      const hash = await bcrypt.hash(reset_password, 12);
      updates.push('password_hash = ?');
      params.push(hash);
      updates.push('password_manual = 1');
    }

    if (updates.length === 0) return res.status(400).json({ error: '没有需要更新的字段' });

    updates.push('updated_at = CURRENT_TIMESTAMP');
    params.push(userId);

    await db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...params);
    const updated = await fetchUserWithManager(db, userId);

    await safeLogAudit({
      ...getAuditContext(req),
      action: reset_password ? ACTIONS.USER_PASSWORD_RESET : ACTIONS.USER_UPDATE,
      resourceType: 'user',
      resourceId: userId,
      details: { fields: Object.keys(req.body).filter(k => req.body[k] !== undefined) }
    });

    res.json({ success: true, user: updated });
  } catch (e) {
    console.error('[Users] 编辑用户失败:', e.message);
    if (String(e.message || '').includes('Duplicate entry') && String(e.message || '').includes('users.email')) {
      return res.status(409).json({ error: '邮箱已被其他用户占用' });
    }
    res.status(500).json({ error: '保存用户信息失败，请查看后端日志' });
  }
});

// 删除用户（管理员，不能删除 admin）
router.delete('/:id', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const user = await db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: '用户不存在' });
  if (user.username === 'admin') return res.status(403).json({ error: '不能删除系统管理员账号' });

  await db.prepare('DELETE FROM users WHERE id = ?').run(req.params.id);

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.USER_DELETE,
    resourceType: 'user',
    resourceId: req.params.id,
    details: { username: user.username, email: user.email }
  });

  res.json({ success: true });
});

// ─── 部门管理（写操作）───────────────────────────────────────

// 创建部门
router.post('/departments', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const { name, external_id, parent_id, source = 'local' } = req.body;
  if (!name || !source) return res.status(400).json({ error: '部门名称和来源必填' });
  const id = require('crypto').randomUUID();
  await db.prepare(
    'INSERT INTO departments (id, name, external_id, parent_id, source) VALUES (?, ?, ?, ?, ?)'
  ).run(id, name, external_id || null, parent_id || null, source);
  const dept = await db.prepare('SELECT * FROM departments WHERE id = ?').get(id);

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.DEPT_CREATE,
    resourceType: 'department',
    resourceId: id,
    details: { name, source }
  });

  res.status(201).json({ success: true, department: dept });
});

// 更新部门
router.put('/departments/:id', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const { name, parent_id } = req.body;
  const dept = await db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id);
  if (!dept) return res.status(404).json({ error: '部门不存在' });
  const updates = [];
  const params = [];
  if (name !== undefined) { updates.push('name = ?'); params.push(name); }
  if (parent_id !== undefined) { updates.push('parent_id = ?'); params.push(parent_id || null); }
  if (updates.length === 0) return res.status(400).json({ error: '没有需要更新的字段' });
  params.push(req.params.id);
  await db.prepare(`UPDATE departments SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  const updated = await db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id);

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.DEPT_UPDATE,
    resourceType: 'department',
    resourceId: req.params.id,
    details: { fields: Object.keys(req.body).filter(k => req.body[k] !== undefined), oldName: dept.name, newName: updated.name }
  });

  res.json({ success: true, department: updated });
});

// 删除部门
router.delete('/departments/:id', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const dept = await db.prepare('SELECT * FROM departments WHERE id = ?').get(req.params.id);
  if (!dept) return res.status(404).json({ error: '部门不存在' });
  await db.prepare('DELETE FROM departments WHERE id = ?').run(req.params.id);

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.DEPT_DELETE,
    resourceType: 'department',
    resourceId: req.params.id,
    details: { name: dept.name }
  });

  res.json({ success: true });
});

// 为用户分配部门
router.post('/:id/departments', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const { department_ids, primary_id } = req.body;
  if (!department_ids || !Array.isArray(department_ids)) {
    return res.status(400).json({ error: 'department_ids 必须是数组' });
  }
  const user = await db.prepare('SELECT id FROM users WHERE id = ?').get(req.params.id);
  if (!user) return res.status(404).json({ error: '用户不存在' });

  // 删除旧关联
  await db.prepare('DELETE FROM user_departments WHERE user_id = ?').run(req.params.id);
  // 插入新关联
  const insert = db.prepare('INSERT INTO user_departments (user_id, department_id, is_primary) VALUES (?, ?, ?)');
  for (const deptId of department_ids) {
    await insert.run(req.params.id, deptId, deptId === primary_id ? 1 : 0);
  }

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.DEPT_ASSIGN,
    resourceType: 'user',
    resourceId: req.params.id,
    details: { department_ids, primary_id }
  });

  res.json({ success: true });
});

// 获取用户的部门列表（已移至 /:id 之前）

module.exports = router;
