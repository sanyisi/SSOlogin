const mysql = require('mysql2/promise');

(async () => {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASS || '',
    database: process.env.DB_NAME || 'sso',
  });
  try {
    const [rows1] = await conn.execute('SELECT `key`, value FROM system_settings');
    console.log('all ok', rows1.length, rows1.slice(0, 2));
    const [rows2] = await conn.execute('SELECT `key`, value FROM system_settings WHERE `key` LIKE ?', ['login_%']);
    console.log('like ok', rows2.length, rows2.slice(0, 2));
  } catch (e) {
    console.error('err', e.message, e.code);
  } finally {
    await conn.end();
  }
})();
