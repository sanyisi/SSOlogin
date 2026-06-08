const { v4: uuidv4 } = require('uuid');
const { getDb } = require('./db');
const { getClientIp } = require('./requestIp');

/**
 * 审计日志记录器
 * @param {Object} options
 * @param {string} options.userId - 操作用户 ID
 * @param {string} options.username - 操作用户名
 * @param {string} options.action - 操作类型 (CREATE/UPDATE/DELETE/LOGIN/LOGOUT/PASSWORD_CHANGE/EXPORT/CONFIG_CHANGE)
 * @param {string} options.resourceType - 资源类型 (user/app/setting/department/mfa/saml/sync)
 * @param {string} options.resourceId - 资源 ID（可选）
 * @param {string} options.details - 操作详情 JSON（可选）
 * @param {string} options.ip - 客户端 IP
 * @param {string} options.userAgent - 用户代理
 * @param {string} options.status - 状态 (success/failed)
 */
async function logAudit({ userId, username, action, resourceType, resourceId, details, ip, userAgent, status = 'success' }) {
  try {
    const db = getDb();
    await db.prepare(`
      INSERT INTO audit_logs (id, user_id, username, action, resource_type, resource_id, details, ip, user_agent, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      uuidv4(),
      userId || null,
      username || 'system',
      action,
      resourceType || null,
      resourceId || null,
      details ? (typeof details === 'string' ? details : JSON.stringify(details)) : null,
      ip || 'unknown',
      userAgent || 'unknown',
      status
    );
  } catch (e) {
    console.error('[Audit] 记录审计日志失败:', e.message);
  }
}

/**
 * 从 Express 请求中提取审计上下文
 */
function getAuditContext(req) {
  return {
    userId: req.user?.sub,
    username: req.user?.username,
    ip: getClientIp(req),
    userAgent: req.get('user-agent') || 'unknown'
  };
}

// 审计动作常量
const ACTIONS = {
  // 用户管理
  USER_CREATE: 'USER_CREATE',
  USER_UPDATE: 'USER_UPDATE',
  USER_DELETE: 'USER_DELETE',
  USER_ACTIVATE: 'USER_ACTIVATE',
  USER_DEACTIVATE: 'USER_DEACTIVATE',
  USER_ROLE_CHANGE: 'USER_ROLE_CHANGE',
  USER_PASSWORD_CHANGE: 'USER_PASSWORD_CHANGE',
  USER_PASSWORD_RESET: 'USER_PASSWORD_RESET',
  USER_PROFILE_UPDATE: 'USER_PROFILE_UPDATE',
  PASSWORD_RESET_REQUEST: 'PASSWORD_RESET_REQUEST',
  PASSWORD_RESET_COMPLETE: 'PASSWORD_RESET_COMPLETE',
  MAIL_TEST: 'MAIL_TEST',

  // 应用管理
  APP_CREATE: 'APP_CREATE',
  APP_UPDATE: 'APP_UPDATE',
  APP_DELETE: 'APP_DELETE',

  // 系统设置
  SETTINGS_UPDATE: 'SETTINGS_UPDATE',
  SETTINGS_IMAGE_UPLOAD: 'SETTINGS_IMAGE_UPLOAD',
  SETTINGS_IMAGE_DELETE: 'SETTINGS_IMAGE_DELETE',

  // 部门管理
  DEPT_CREATE: 'DEPT_CREATE',
  DEPT_UPDATE: 'DEPT_UPDATE',
  DEPT_DELETE: 'DEPT_DELETE',
  DEPT_ASSIGN: 'DEPT_ASSIGN',

  // MFA
  MFA_SETUP: 'MFA_SETUP',
  MFA_ENABLE: 'MFA_ENABLE',
  MFA_DISABLE: 'MFA_DISABLE',

  // 同步
  SYNC_WECHAT: 'SYNC_WECHAT',
  SYNC_DINGTALK: 'SYNC_DINGTALK',
  SYNC_FEISHU: 'SYNC_FEISHU',
  SYNC_SCHEDULE_UPDATE: 'SYNC_SCHEDULE_UPDATE',

  // 认证
  LOGIN: 'LOGIN',
  LOGOUT: 'LOGOUT',
  LOGIN_FAILED: 'LOGIN_FAILED',
  TOKEN_REFRESH: 'TOKEN_REFRESH',
  TOKEN_REVOKE_ALL: 'TOKEN_REVOKE_ALL',

  // 导出
  EXPORT_CSV: 'EXPORT_CSV',
  EXPORT_AUDIT: 'EXPORT_AUDIT',

  // 系统维护
  LOG_CLEANUP: 'LOG_CLEANUP',
  LOG_CLEANUP_CONFIG: 'LOG_CLEANUP_CONFIG'
};

module.exports = { logAudit, getAuditContext, ACTIONS };
