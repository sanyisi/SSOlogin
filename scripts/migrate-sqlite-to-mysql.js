// Usage: node scripts/migrate-sqlite-to-mysql.js
const Database = require('better-sqlite3');
const SyncMySQL = require('sync-mysql');
const path = require('path');

const sqlitePath = process.env.DB_PATH || path.join(__dirname, '../sso.db');
const mysqlHost = process.env.DB_HOST || '127.0.0.1';
const mysqlPort = process.env.DB_PORT ? parseInt(process.env.DB_PORT) : 3306;
const mysqlUser = process.env.DB_USER || 'root';
const mysqlPass = process.env.DB_PASS || '';
const mysqlDb = process.env.DB_NAME || 'sso';

const sqlite = new Database(sqlitePath, { readonly: true });
const mysql = new SyncMySQL({ host: mysqlHost, port: mysqlPort, user: mysqlUser, password: mysqlPass, database: mysqlDb, charset: 'utf8mb4' });

function rows(name) { return sqlite.prepare(`SELECT * FROM ${name}`).all(); }

try {
  console.log('Starting migration from', sqlitePath, '->', `${mysqlUser}@${mysqlHost}:${mysqlPort}/${mysqlDb}`);

  const tables = ['users', 'departments', 'user_departments', 'sso_apps', 'login_logs', 'oauth_connections', 'saml_certs', 'saml_sessions', 'system_settings'];
  for (const t of tables) {
    console.log('Migrating table', t);
    const rs = rows(t);
    for (const r of rs) {
      const keys = Object.keys(r).map(k => `\`${k}\``).join(',');
      const vals = Object.keys(r).map(k => mysql.escape(r[k])).join(',');
      const sql = `REPLACE INTO \`${t}\` (${keys}) VALUES (${vals})`;
      mysql.query(sql);
    }
    console.log(`  migrated ${rs.length} rows`);
  }
  console.log('Migration complete');
} catch (e) {
  console.error('Migration failed:', e);
  process.exit(1);
}
