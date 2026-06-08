-- 默认管理员：admin / Admin@123
SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

DROP TABLE IF EXISTS email_verification_codes;
DROP TABLE IF EXISTS password_reset_tokens;
DROP TABLE IF EXISTS saml_sessions;
DROP TABLE IF EXISTS saml_certs;
DROP TABLE IF EXISTS oauth_connections;
DROP TABLE IF EXISTS audit_logs;
DROP TABLE IF EXISTS login_logs;
DROP TABLE IF EXISTS user_departments;
DROP TABLE IF EXISTS departments;
DROP TABLE IF EXISTS sso_apps;
DROP TABLE IF EXISTS system_settings;
DROP TABLE IF EXISTS users;

CREATE TABLE users (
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
  email_manual TINYINT DEFAULT 0,
  phone_manual TINYINT DEFAULT 0,
  manager_id VARCHAR(36),
  source VARCHAR(50) DEFAULT 'local',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  last_login DATETIME
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_users_manager_id ON users (manager_id);

CREATE TABLE departments (
  id VARCHAR(36) PRIMARY KEY,
  external_id VARCHAR(255) UNIQUE,
  name TEXT NOT NULL,
  parent_id VARCHAR(36),
  source TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE user_departments (
  user_id VARCHAR(36) NOT NULL,
  department_id VARCHAR(36) NOT NULL,
  is_primary TINYINT DEFAULT 0,
  PRIMARY KEY (user_id, department_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE sso_apps (
  id VARCHAR(36) PRIMARY KEY,
  name TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  acs_url TEXT NOT NULL,
  slo_url TEXT,
  metadata_url TEXT,
  logo TEXT,
  description TEXT,
  is_active TINYINT DEFAULT 1,
  allowed_users VARCHAR(2048) DEFAULT '[]',
  sp_cert TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_sso_apps_entity_id (entity_id(255))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE login_logs (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_login_logs_created_at ON login_logs (created_at);
CREATE INDEX idx_login_logs_status ON login_logs (status(32));
CREATE INDEX idx_login_logs_login_type ON login_logs (login_type(64));

CREATE TABLE audit_logs (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_audit_logs_created_at ON audit_logs (created_at);
CREATE INDEX idx_audit_logs_action ON audit_logs (action);
CREATE INDEX idx_audit_logs_user_id ON audit_logs (user_id);
CREATE INDEX idx_audit_logs_resource_type ON audit_logs (resource_type);

CREATE TABLE password_reset_tokens (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_password_reset_tokens_hash ON password_reset_tokens (token_hash);
CREATE INDEX idx_password_reset_tokens_user_id ON password_reset_tokens (user_id);
CREATE INDEX idx_password_reset_tokens_expires_at ON password_reset_tokens (expires_at);

CREATE TABLE email_verification_codes (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE INDEX idx_email_verification_codes_user_email ON email_verification_codes (user_id, email);
CREATE INDEX idx_email_verification_codes_expires_at ON email_verification_codes (expires_at);

CREATE TABLE oauth_connections (
  id VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  provider VARCHAR(50) NOT NULL,
  provider_id VARCHAR(255) NOT NULL,
  access_token TEXT,
  profile_data TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_oauth_provider_id (provider, provider_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE saml_certs (
  id VARCHAR(36) PRIMARY KEY,
  cert TEXT NOT NULL,
  private_key TEXT NOT NULL,
  expires_at DATETIME,
  is_active TINYINT DEFAULT 1,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE saml_sessions (
  id VARCHAR(255) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL,
  app_id VARCHAR(36),
  relay_state TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  expires_at DATETIME
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE system_settings (
  `key` VARCHAR(255) PRIMARY KEY,
  value TEXT,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO users (
  id, username, email, password_hash, password_manual, display_name, role, is_active, source, created_at, updated_at, last_login
) VALUES (
  '00000000-0000-0000-0000-000000000001',
  'admin',
  'admin@sso.local',
  '$2a$12$9cbVFIxuS1oJd19rMy9KSO26g21FLNLto.7uTaH771v8ZzEpHUsvW',
  1,
  'SSO 管理员',
  'admin',
  1,
  'local',
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP,
  NULL
);

INSERT INTO system_settings (`key`, value) VALUES
  ('site_name', 'SSO 统一登录系统'),
  ('allow_register', '1'),
  ('register_email_verification_required', '1'),
  ('allow_profile_contact_edit', '1'),
  ('allow_profile_email_edit', '1'),
  ('allow_profile_phone_edit', '1'),
  ('mfa_required', '0'),
  ('session_timeout', '7200'),
  ('password_min_length', '8'),
  ('password_require_special', '1'),
  ('max_login_attempts', '5'),
  ('lockout_duration', '300'),
  ('smtp_enabled', '0'),
  ('server_protocol', 'http'),
  ('server_host', 'localhost'),
  ('server_port', '3001'),
  ('client_protocol', 'http'),
  ('client_host', 'localhost'),
  ('client_port', '5173'),
  ('wechat_work_enabled', '0'),
  ('feishu_enabled', '0'),
  ('dingtalk_enabled', '0'),
  ('audit_log_retention_days', '90'),
  ('login_log_retention_days', '180'),
  ('log_cleanup_enabled', '1'),
  ('log_cleanup_cron', '0 3 * * *')
ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = CURRENT_TIMESTAMP;

SET FOREIGN_KEY_CHECKS = 1;
