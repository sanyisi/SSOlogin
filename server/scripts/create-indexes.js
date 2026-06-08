const mysql = require('mysql2/promise');
(async function(){
  const host = process.env.DB_HOST || '127.0.0.1';
  const port = process.env.DB_PORT ? parseInt(process.env.DB_PORT) : 3306;
  const user = process.env.DB_USER || 'root';
  const password = process.env.DB_PASS || '';
  const database = process.env.DB_NAME || 'sso';
  const conn = await mysql.createConnection({ host, port, user, password, database });
  try {
    await conn.execute('CREATE INDEX idx_login_logs_created_at ON login_logs (created_at)');
  } catch (e) { console.warn('idx_login_logs_created_at:', e.message); }
  try {
    await conn.execute('CREATE INDEX idx_login_logs_status ON login_logs (status)');
  } catch (e) { console.warn('idx_login_logs_status:', e.message); }
  try {
    await conn.execute('CREATE INDEX idx_login_logs_login_type ON login_logs (login_type)');
  } catch (e) { console.warn('idx_login_logs_login_type:', e.message); }
  console.log('done');
  await conn.end();
})().catch(e=>{ console.error(e); process.exit(1); });
