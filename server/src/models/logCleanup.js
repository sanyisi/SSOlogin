const { getDb } = require('./db');
const { getSettingsMap } = require('./settings');
const { logAudit, ACTIONS } = require('./audit');
const cron = require('node-cron');

let cleanupJob = null;

/**
 * 执行日志清理
 * @param {Object} db - 数据库连接
 * @param {Object} options - 可选覆盖
 * @param {number} options.auditRetentionDays - 审计日志保留天数
 * @param {number} options.loginRetentionDays - 登录日志保留天数
 * @returns {Object} 清理结果
 */
async function runLogCleanup(db, options = {}) {
  const cfg = await getSettingsMap(db);

  const auditRetention = options.auditRetentionDays
    || parseInt(cfg.audit_log_retention_days || '90', 10);
  const loginRetention = options.loginRetentionDays
    || parseInt(cfg.login_log_retention_days || '180', 10);

  let auditDeleted = 0;
  let loginDeleted = 0;

  // 清理审计日志
  if (auditRetention > 0) {
    const result = await db.prepare(
      'DELETE FROM audit_logs WHERE created_at < DATE_SUB(NOW(), INTERVAL ? DAY)'
    ).run(auditRetention);
    auditDeleted = result.changes || 0;
  }

  // 清理登录日志
  if (loginRetention > 0) {
    const result = await db.prepare(
      'DELETE FROM login_logs WHERE created_at < DATE_SUB(NOW(), INTERVAL ? DAY)'
    ).run(loginRetention);
    loginDeleted = result.changes || 0;
  }

  const totalDeleted = auditDeleted + loginDeleted;

  if (totalDeleted > 0) {
    await logAudit({
      userId: null,
      username: null,
      action: ACTIONS.LOG_CLEANUP || 'LOG_CLEANUP',
      resourceType: 'log',
      details: {
        auditDeleted,
        loginDeleted,
        auditRetentionDays: auditRetention,
        loginRetentionDays: loginRetention
      }
    });
    console.log(`[LogCleanup] 清理完成: 审计日志 ${auditDeleted} 条, 登录日志 ${loginDeleted} 条`);
  }

  return { auditDeleted, loginDeleted, totalDeleted };
}

/**
 * 启动定时日志清理任务
 */
async function startLogCleanupSchedule() {
  stopLogCleanupSchedule();

  const db = getDb();
  const cfg = await getSettingsMap(db);

  const enabled = cfg.log_cleanup_enabled === '1';
  if (!enabled) {
    console.log('[LogCleanup] 自动清理未启用');
    return;
  }

  const cronExpr = cfg.log_cleanup_cron || '0 3 * * *';
  if (!cron.validate(cronExpr)) {
    console.error('[LogCleanup] 无效的 cron 表达式:', cronExpr);
    return;
  }

  cleanupJob = cron.schedule(cronExpr, async () => {
    try {
      console.log('[LogCleanup] 定时清理开始');
      await runLogCleanup(getDb());
    } catch (e) {
      console.error('[LogCleanup] 定时清理失败:', e.message);
    }
  });

  console.log(`[LogCleanup] 定时清理已启动: ${cronExpr}`);
}

/**
 * 停止定时日志清理任务
 */
function stopLogCleanupSchedule() {
  if (cleanupJob) {
    cleanupJob.stop();
    cleanupJob = null;
    console.log('[LogCleanup] 定时清理已停止');
  }
}

/**
 * 获取日志统计信息
 */
async function getLogStats(db) {
  const auditCount = (await db.prepare('SELECT COUNT(*) as count FROM audit_logs').get()).count;
  const loginCount = (await db.prepare('SELECT COUNT(*) as count FROM login_logs').get()).count;

  const auditOldest = await db.prepare('SELECT MIN(created_at) as oldest FROM audit_logs').get();
  const loginOldest = await db.prepare('SELECT MIN(created_at) as oldest FROM login_logs').get();

  const cfg = await getSettingsMap(db);

  return {
    audit_logs: {
      count: auditCount,
      oldest: auditOldest?.oldest || null,
      retention_days: parseInt(cfg.audit_log_retention_days || '90', 10)
    },
    login_logs: {
      count: loginCount,
      oldest: loginOldest?.oldest || null,
      retention_days: parseInt(cfg.login_log_retention_days || '180', 10)
    },
    cleanup: {
      enabled: cfg.log_cleanup_enabled === '1',
      cron: cfg.log_cleanup_cron || '0 3 * * *'
    }
  };
}

module.exports = {
  runLogCleanup,
  startLogCleanupSchedule,
  stopLogCleanupSchedule,
  getLogStats
};
