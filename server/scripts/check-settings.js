const { getDb } = require('../src/models/db');
const { ensureSettingsTable } = require('../src/models/settings');

const db = getDb();
ensureSettingsTable(db);

try {
  const rows = db.prepare('SELECT `key`, value FROM system_settings').all();
  console.log('all ok', rows.length, rows.slice(0, 3));
} catch (e) {
  console.error('all err');
  console.dir(e, { depth: 5 });
}

try {
  const rows = db.prepare('SELECT `key`, value FROM system_settings WHERE `key` LIKE ?').all('login_%');
  console.log('like ok', rows.length, rows.slice(0, 3));
} catch (e) {
  console.error('like err');
  console.dir(e, { depth: 5 });
}
