const path = require('path');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const forge = require('node-forge');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '../../sso.db');
const DB_TYPE = process.env.DB_TYPE || 'sqlite'; // 'sqlite' or 'mysql'

let sqliteDb = null;
let mysqlPool = null;

// ─── MySQL 连接池配置 ───
function getMysqlPoolConfig() {
  return {
    host: process.env.DB_HOST || '127.0.0.1',
    port: process.env.DB_PORT ? parseInt(process.env.DB_PORT, 10) : 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASS || '',
    database: process.env.DB_NAME || 'sso',
    charset: 'utf8mb4',
    waitForConnections: true,
    connectionLimit: parseInt(process.env.DB_POOL_LIMIT || '10', 10),
    queueLimit: parseInt(process.env.DB_QUEUE_LIMIT || '0', 10),
    connectTimeout: parseInt(process.env.DB_CONNECT_TIMEOUT || '10000', 10),
    enableKeepAlive: true,
    keepAliveInitialDelay: 0
  };
}

// ─── SQLite 连接 ───
function connectSqlite() {
  if (!sqliteDb) {
    let Database;
    try {
      Database = require('better-sqlite3');
    } catch (e) {
      try {
        Database = require('sql.js');
      } catch (e2) {
        throw new Error('No SQLite driver available. Install better-sqlite3 or sql.js');
      }
    }
    const client = new Database(DB_PATH);
    try { client.pragma('journal_mode = WAL'); } catch {}
    try { client.pragma('foreign_keys = ON'); } catch {}
    sqliteDb = {
      type: 'sqlite',
      client,
      prepare: (query) => client.prepare(query),
      transaction: (fn) => client.transaction(fn),
      exec: (sql) => client.exec(sql),
      getPoolStatus: () => ({ type: 'sqlite', enabled: false })
    };
  }
  return sqliteDb;
}

// ─── MySQL 连接池 (mysql2/promise) ───
function connectMySQL() {
  if (!mysqlPool) {
    const mysql2 = require('mysql2/promise');
    const config = getMysqlPoolConfig();
    mysqlPool = mysql2.createPool(config);
    console.log(`[DB] MySQL pool created: host=${config.host}:${config.port} db=${config.database} limit=${config.connectionLimit}`);
  }
  return {
    type: 'mysql',
    pool: mysqlPool,
    // 异步 API - 所有方法返回 Promise
    prepare: (query) => ({
      get: async (...params) => {
        const [rows] = await mysqlPool.query(query, params.length === 1 && Array.isArray(params[0]) ? params[0] : params);
        return rows[0] || null;
      },
      all: async (...params) => {
        const [rows] = await mysqlPool.query(query, params.length === 1 && Array.isArray(params[0]) ? params[0] : params);
        return rows;
      },
      run: async (...params) => {
        const [result] = await mysqlPool.query(query, params.length === 1 && Array.isArray(params[0]) ? params[0] : params);
        return { changes: result.affectedRows || 0, lastInsertROWID: result.insertId || null };
      }
    }),
    transaction: async (fn) => {
      const conn = await mysqlPool.getConnection();
      try {
        await conn.beginTransaction();
        const txDb = {
          type: 'mysql',
          prepare: (query) => ({
            get: async (...params) => {
              const [rows] = await conn.query(query, params.length === 1 && Array.isArray(params[0]) ? params[0] : params);
              return rows[0] || null;
            },
            all: async (...params) => {
              const [rows] = await conn.query(query, params.length === 1 && Array.isArray(params[0]) ? params[0] : params);
              return rows;
            },
            run: async (...params) => {
              const [result] = await conn.query(query, params.length === 1 && Array.isArray(params[0]) ? params[0] : params);
              return { changes: result.affectedRows || 0, lastInsertROWID: result.insertId || null };
            }
          }),
          exec: async (sql) => { await conn.query(sql); }
        };
        const result = await fn(txDb);
        await conn.commit();
        return result;
      } catch (e) {
        await conn.rollback();
        throw e;
      } finally {
        conn.release();
      }
    },
    exec: async (sql) => {
      await mysqlPool.query(sql);
    },
    getPoolStatus: () => ({
      type: 'mysql',
      enabled: true,
      connectionLimit: parseInt(process.env.DB_POOL_LIMIT || '10', 10),
      driver: 'mysql2/promise'
    })
  };
}

function isUsablePasswordHash(value) {
  const hash = String(value || '').trim();
  return /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(hash);
}

function isManualPasswordValue(value) {
  return value === 1 || value === true || value === '1';
}

function isLocalSourceUser(user) {
  const source = String(user?.source || '').trim().toLowerCase();
  return !source || source === 'local';
}

function hasUserSetPassword(user) {
  if (!isUsablePasswordHash(user?.password_hash)) return false;
  if (isManualPasswordValue(user?.password_manual)) return true;
  if (Object.prototype.hasOwnProperty.call(user || {}, 'password_manual')) return false;
  return isLocalSourceUser(user);
}

function getDb() {
  if (DB_TYPE === 'mysql') {
    return connectMySQL();
  }
  return connectSqlite();
}

function prepare(query) {
  return getDb().prepare(query);
}

async function exec(sql) {
  const db = getDb();
  if (db.type === 'mysql') {
    await db.exec(sql);
  } else {
    db.exec(sql);
  }
}

async function initDb() {
  const db = getDb();

  const runSql = async (sql) => {
    if (db.type === 'mysql') {
      await db.exec(sql);
    } else {
      db.exec(sql);
    }
  };

  await runSql(`
    CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(36) PRIMARY KEY,
      username VARCHAR(255) UNIQUE NOT NULL,
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash TEXT,
      password_manual TINYINT DEFAULT 0,
      display_name TEXT,
      avatar TEXT,
      role VARCHAR(50) DEFAULT 'user',
      is_active TINYINT DEFAULT 1,
      mfa_enabled TINYINT DEFAULT 0,
      mfa_secret TEXT,
      totp_verified TINYINT DEFAULT 0,
      department TEXT,
      job_title TEXT,
      phone TEXT,
      employee_id TEXT,
      wechat_userid TEXT,
      dingtalk_userid TEXT,
      wechat_profile_data TEXT,
      source VARCHAR(50) DEFAULT 'local',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      last_login DATETIME
    );
  `);

  for (const sql of [
    'ALTER TABLE users ADD COLUMN wechat_profile_data TEXT',
    'ALTER TABLE users ADD COLUMN email_manual TINYINT DEFAULT 0',
    'ALTER TABLE users ADD COLUMN phone_manual TINYINT DEFAULT 0',
    'ALTER TABLE users ADD COLUMN password_manual TINYINT DEFAULT 0'
  ]) {
    try { await runSql(sql); } catch (e) { /* ignore if exists */ }
  }

  try {
    await runSql(`
      UPDATE users
      SET password_manual = 1
      WHERE (password_manual IS NULL OR password_manual = 0)
        AND password_hash IS NOT NULL
        AND TRIM(password_hash) <> ''
        AND (source IS NULL OR source = '' OR source = 'local')
    `);
  } catch (e) { /* ignore if column missing on older schema */ }

  try {
    await runSql(`
      UPDATE users
      SET password_manual = 0
      WHERE password_hash IS NOT NULL
        AND TRIM(password_hash) <> ''
        AND (password_manual IS NULL OR password_manual = 0)
        AND source IS NOT NULL
        AND source <> ''
        AND source <> 'local'
    `);
  } catch (e) { /* ignore if column missing on older schema */ }

  await runSql(`
    CREATE TABLE IF NOT EXISTS departments (
      id VARCHAR(36) PRIMARY KEY,
      external_id VARCHAR(255) UNIQUE,
      name TEXT NOT NULL,
      parent_id VARCHAR(36),
      source TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await runSql(`
    CREATE TABLE IF NOT EXISTS user_departments (
      user_id VARCHAR(36) NOT NULL,
      department_id VARCHAR(36) NOT NULL,
      is_primary TINYINT DEFAULT 0,
      PRIMARY KEY (user_id, department_id)
    );
  `);

  await runSql(`
    CREATE TABLE IF NOT EXISTS sso_apps (
      id VARCHAR(36) PRIMARY KEY,
      name TEXT NOT NULL,
      entity_id TEXT UNIQUE NOT NULL,
      acs_url TEXT NOT NULL,
      slo_url TEXT,
      metadata_url TEXT,
      logo TEXT,
      description TEXT,
      is_active TINYINT DEFAULT 1,
      allowed_users VARCHAR(2048) DEFAULT '[]',
      sp_cert TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await runSql(`
    CREATE TABLE IF NOT EXISTS login_logs (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36),
      username TEXT,
      ip TEXT,
      user_agent TEXT,
      login_type TEXT,
      status TEXT,
      app_id TEXT,
      error_msg TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  for (const sql of [
    'CREATE INDEX idx_login_logs_created_at ON login_logs (created_at)',
    'CREATE INDEX idx_login_logs_status ON login_logs (status)',
    'CREATE INDEX idx_login_logs_login_type ON login_logs (login_type)'
  ]) {
    try { await runSql(sql); } catch (e) { /* ignore if exists */ }
  }

  // 审计日志表
  await runSql(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36),
      username VARCHAR(255),
      action VARCHAR(100) NOT NULL,
      resource_type VARCHAR(50),
      resource_id VARCHAR(36),
      details TEXT,
      ip VARCHAR(100),
      user_agent TEXT,
      status VARCHAR(20) DEFAULT 'success',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  for (const sql of [
    'CREATE INDEX idx_audit_logs_created_at ON audit_logs (created_at)',
    'CREATE INDEX idx_audit_logs_action ON audit_logs (action)',
    'CREATE INDEX idx_audit_logs_user_id ON audit_logs (user_id)',
    'CREATE INDEX idx_audit_logs_resource_type ON audit_logs (resource_type)'
  ]) {
    try { await runSql(sql); } catch (e) { /* ignore if exists */ }
  }

  await runSql(`
    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      token_hash VARCHAR(128) NOT NULL,
      ip VARCHAR(100),
      user_agent TEXT,
      used TINYINT DEFAULT 0,
      link_opened TINYINT DEFAULT 0,
      reset_nonce_hash VARCHAR(128),
      expires_at DATETIME NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      opened_at DATETIME,
      used_at DATETIME
    );
  `);

  for (const sql of [
    'ALTER TABLE password_reset_tokens ADD COLUMN link_opened TINYINT DEFAULT 0',
    'ALTER TABLE password_reset_tokens ADD COLUMN reset_nonce_hash VARCHAR(128)',
    'ALTER TABLE password_reset_tokens ADD COLUMN opened_at DATETIME'
  ]) {
    try { await runSql(sql); } catch (e) { /* ignore if exists */ }
  }

  await runSql(`
    CREATE TABLE IF NOT EXISTS email_verification_codes (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      email VARCHAR(255) NOT NULL,
      code_hash VARCHAR(128) NOT NULL,
      ip VARCHAR(100),
      user_agent TEXT,
      used TINYINT DEFAULT 0,
      expires_at DATETIME NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      used_at DATETIME
    );
  `);

  for (const sql of [
    'CREATE INDEX idx_email_verification_codes_user_email ON email_verification_codes (user_id, email)',
    'CREATE INDEX idx_email_verification_codes_expires_at ON email_verification_codes (expires_at)',
    'ALTER TABLE users ADD COLUMN manager_id VARCHAR(36)',
    'CREATE INDEX idx_users_manager_id ON users (manager_id)'
  ]) {
    try { await runSql(sql); } catch (e) { /* ignore if exists */ }
  }

  for (const sql of [
    'CREATE INDEX idx_password_reset_tokens_hash ON password_reset_tokens (token_hash)',
    'CREATE INDEX idx_password_reset_tokens_user_id ON password_reset_tokens (user_id)',
    'CREATE INDEX idx_password_reset_tokens_expires_at ON password_reset_tokens (expires_at)'
  ]) {
    try { await runSql(sql); } catch (e) { /* ignore if exists */ }
  }

  await runSql(`
    CREATE TABLE IF NOT EXISTS oauth_connections (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      provider TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      access_token TEXT,
      profile_data TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(provider, provider_id)
    );
  `);

  await runSql(`
    CREATE TABLE IF NOT EXISTS saml_certs (
      id VARCHAR(36) PRIMARY KEY,
      cert TEXT NOT NULL,
      private_key TEXT NOT NULL,
      expires_at DATETIME,
      is_active TINYINT DEFAULT 1,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await runSql(`
    CREATE TABLE IF NOT EXISTS saml_sessions (
      id VARCHAR(255) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      app_id VARCHAR(36),
      relay_state TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      expires_at DATETIME
    );
  `);

  if (DB_TYPE === 'mysql') {
    await runSql(`
      CREATE TABLE IF NOT EXISTS system_settings (
        \`key\` VARCHAR(255) PRIMARY KEY,
        value TEXT,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);
  } else {
    await runSql(`
      CREATE TABLE IF NOT EXISTS system_settings (
        key TEXT PRIMARY KEY,
        value TEXT,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
    `);
  }

  console.log('[DB] 数据库表初始化完成');

  await seedAdmin();
  await seedSamlCert();
  if (process.env.SEED_DEMO_APPS === 'true') {
    await seedDemoApps();
  }
}

async function seedAdmin() {
  const db = getDb();
  const row = await db.prepare('SELECT id FROM users WHERE username = ?').get('admin');
  if (!row) {
    const hash = await bcrypt.hash('Admin@123', 12);
    const id = uuidv4();
    await db.prepare('INSERT INTO users (id, username, email, password_hash, password_manual, display_name, role) VALUES (?, ?, ?, ?, 1, ?, ?)')
      .run(id, 'admin', 'admin@sso.local', hash, 'SSO 管理员', 'admin');

    const userId = uuidv4();
    const userHash = await bcrypt.hash('User@123', 12);
    await db.prepare('INSERT INTO users (id, username, email, password_hash, password_manual, display_name, role) VALUES (?, ?, ?, ?, 1, ?, ?)')
      .run(userId, 'testuser', 'test@sso.local', userHash, '测试用户', 'user');
    console.log('[DB] 初始账号创建完成');
  }
}

async function seedSamlCert() {
  const db = getDb();
  const row = await db.prepare('SELECT id FROM saml_certs WHERE is_active = 1').get();
  if (!row) {
    const keys = forge.pki.rsa.generateKeyPair(2048);
    const certificate = forge.pki.createCertificate();
    certificate.publicKey = keys.publicKey;
    certificate.serialNumber = '01';
    certificate.validity.notBefore = new Date();
    certificate.validity.notAfter = new Date();
    certificate.validity.notAfter.setFullYear(certificate.validity.notBefore.getFullYear() + 10);
    const attrs = [
      { name: 'commonName', value: 'SSO Identity Provider' },
      { name: 'organizationName', value: 'SSO System' },
      { name: 'countryName', value: 'CN' }
    ];
    certificate.setSubject(attrs);
    certificate.setIssuer(attrs);
    certificate.sign(keys.privateKey, forge.md.sha256.create());
    const certPem = forge.pki.certificateToPem(certificate);
    const keyPem = forge.pki.privateKeyToPem(keys.privateKey);
    const id = uuidv4();
    const expiresAt = new Date();
    expiresAt.setFullYear(expiresAt.getFullYear() + 10);
    const expiresForDb = db.type === 'mysql' ? expiresAt.toISOString().slice(0, 19).replace('T', ' ') : expiresAt.toISOString();
    await db.prepare('INSERT INTO saml_certs (id, cert, private_key, expires_at) VALUES (?, ?, ?, ?)')
      .run(id, certPem, keyPem, expiresForDb);
    console.log('[DB] SAML 证书生成完成');
  }
}

async function seedDemoApps() {
  const db = getDb();
  const appA = await db.prepare('SELECT id FROM sso_apps WHERE entity_id = ?').get('http://localhost:5174');
  if (!appA) {
    const id1 = uuidv4();
    await db.prepare('INSERT INTO sso_apps (id, name, entity_id, acs_url, slo_url, description, logo) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id1, '演示系统 A - 人事管理', 'http://localhost:5174', 'http://localhost:5174/saml/acs', 'http://localhost:5174/saml/slo', '模拟企业人事管理系统，支持 SAML SSO 登录', 'HR');

    const id2 = uuidv4();
    await db.prepare('INSERT INTO sso_apps (id, name, entity_id, acs_url, slo_url, description, logo) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id2, '演示系统 B - 项目协作', 'http://localhost:5175', 'http://localhost:5175/saml/acs', 'http://localhost:5175/saml/slo', '模拟项目协作平台，支持 SAML SSO 登录', 'PM');
    console.log('[DB] 演示应用初始化完成');
  }
}

async function getPoolStatus() {
  const db = getDb();
  const status = db.getPoolStatus ? db.getPoolStatus() : { type: DB_TYPE, enabled: false };
  if (db.type === 'mysql' && mysqlPool) {
    try {
      const [rows] = await mysqlPool.query("SHOW STATUS WHERE Variable_name IN ('Threads_connected','Threads_running','Connections','Max_used_connections')");
      status.mysqlStatus = rows.reduce((acc, row) => {
        acc[row.Variable_name] = Number(row.Value);
        return acc;
      }, {});
    } catch (e) {
      status.mysqlError = e.message;
    }
  }
  return status;
}

module.exports = {
  getDb,
  prepare,
  exec,
  initDb,
  getPoolStatus,
  hasUserSetPassword
};
