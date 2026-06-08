const mysql = require('mysql2/promise');
(async function(){
  const host = process.env.DB_HOST || '127.0.0.1';
  const port = process.env.DB_PORT ? parseInt(process.env.DB_PORT) : 3306;
  const user = process.env.DB_USER || 'root';
  const password = process.env.DB_PASS || '';
  const database = process.env.DB_NAME || 'sso';
  const conn = await mysql.createConnection({ host, port, user, password, database });
  try {
    const [cols] = await conn.execute("SELECT COLUMN_NAME, DATA_TYPE, COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'login_logs'", [database]);
    const colMap = {};
    cols.forEach(c => { colMap[c.COLUMN_NAME] = c; });
    if (colMap['status'] && colMap['status'].DATA_TYPE.toLowerCase() === 'text') {
      console.log('Altering status to VARCHAR(64)');
      await conn.execute("ALTER TABLE login_logs MODIFY COLUMN status VARCHAR(64)");
    }
    if (colMap['login_type'] && colMap['login_type'].DATA_TYPE.toLowerCase() === 'text') {
      console.log('Altering login_type to VARCHAR(128)');
      await conn.execute("ALTER TABLE login_logs MODIFY COLUMN login_type VARCHAR(128)");
    }
    try { await conn.execute('CREATE INDEX idx_login_logs_created_at ON login_logs (created_at)'); } catch (e) { console.warn('created_at index:', e.message); }
    try { await conn.execute('CREATE INDEX idx_login_logs_status ON login_logs (status)'); } catch (e) { console.warn('status index:', e.message); }
    try { await conn.execute('CREATE INDEX idx_login_logs_login_type ON login_logs (login_type)'); } catch (e) { console.warn('login_type index:', e.message); }
    console.log('indexes ensured');
  } finally {
    await conn.end();
  }
})().catch(e=>{ console.error(e); process.exit(1); });
