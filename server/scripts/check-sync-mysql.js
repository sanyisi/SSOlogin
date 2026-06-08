const SyncMySQL = require('sync-mysql');

const client = new SyncMySQL({
  host: process.env.DB_HOST || '127.0.0.1',
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASS || '',
  database: process.env.DB_NAME || 'sso',
  charset: 'utf8mb4'
});

function run(sql, params = []) {
  try {
    const rows = client.query(sql, params);
    console.log('ok', sql, rows.length, rows.slice(0, 2));
  } catch (e) {
    console.error('fail', sql);
    console.dir(e, { depth: 5 });
  }
}

run('SELECT `key`, value FROM system_settings');
run('SELECT `key`, value FROM system_settings WHERE `key` LIKE ?', ['login_%']);
run('SELECT value FROM system_settings LIMIT 1');
