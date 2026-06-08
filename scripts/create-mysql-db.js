const mysql = require('mysql2/promise');
const host = process.env.DB_HOST || '127.0.0.1';
const port = process.env.DB_PORT ? parseInt(process.env.DB_PORT) : 3306;
const user = process.env.DB_USER || 'root';
const password = process.env.DB_PASS || '';
const dbName = process.env.DB_NAME || 'sso';

(async () => {
  try {
    const conn = await mysql.createConnection({ host, port, user, password });
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    console.log('Database ensured:', dbName);
    await conn.end();
  } catch (e) {
    console.error('Create DB failed:', e.message || e);
    process.exit(1);
  }
})();
