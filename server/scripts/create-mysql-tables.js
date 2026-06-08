const mysql = require('mysql2/promise');
const host = process.env.DB_HOST || '127.0.0.1';
const port = process.env.DB_PORT ? parseInt(process.env.DB_PORT) : 3306;
const user = process.env.DB_USER || 'root';
const password = process.env.DB_PASS || '';
const database = process.env.DB_NAME || 'sso';

async function main() {
  const conn = await mysql.createConnection({ host, port, user, password, database });
  try {
    const stmts = [
`CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(36) PRIMARY KEY,
  username VARCHAR(255) UNIQUE NOT NULL,
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash TEXT,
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
  source VARCHAR(255) DEFAULT 'local',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  last_login DATETIME
);`,
`CREATE TABLE IF NOT EXISTS departments (
  id VARCHAR(36) PRIMARY KEY,
  external_id VARCHAR(255) UNIQUE,
  name TEXT NOT NULL,
  parent_id VARCHAR(36),
  source TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);`,
`CREATE TABLE IF NOT EXISTS user_departments (
  user_id VARCHAR(36) NOT NULL,
  department_id VARCHAR(36) NOT NULL,
  is_primary TINYINT DEFAULT 0,
  PRIMARY KEY (user_id, department_id)
);`,
`CREATE TABLE IF NOT EXISTS sso_apps (
  id VARCHAR(36) PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  entity_id VARCHAR(512) UNIQUE NOT NULL,
  acs_url VARCHAR(512) NOT NULL,
  slo_url VARCHAR(512),
  metadata_url VARCHAR(512),
  logo VARCHAR(255),
  description TEXT,
  is_active TINYINT DEFAULT 1,
  allowed_users TEXT,
  sp_cert TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);`,
`CREATE TABLE IF NOT EXISTS login_logs (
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
);`,
`CREATE TABLE IF NOT EXISTS oauth_connections (
  id VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  provider VARCHAR(255) NOT NULL,
  provider_id VARCHAR(512) NOT NULL,
  access_token TEXT,
  profile_data TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(provider, provider_id)
);`,
`CREATE TABLE IF NOT EXISTS saml_certs (
  id VARCHAR(36) PRIMARY KEY,
  cert TEXT NOT NULL,
  private_key TEXT NOT NULL,
  expires_at DATETIME,
  is_active TINYINT DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);`,
`CREATE TABLE IF NOT EXISTS saml_sessions (
  id VARCHAR(255) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  app_id VARCHAR(36),
  relay_state TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME
);`,
"CREATE TABLE IF NOT EXISTS system_settings (\n  `key` VARCHAR(255) PRIMARY KEY,\n  value TEXT,\n  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP\n);"
    ];

    for (const s of stmts) {
      await conn.execute(s);
    }
    console.log('MySQL tables created');
  } finally {
    await conn.end();
  }
}

main().catch(e => { console.error(e); process.exit(1); });
