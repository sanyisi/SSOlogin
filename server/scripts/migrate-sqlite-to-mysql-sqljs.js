const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');
const mysql = require('mysql2/promise');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '../../sso.db');
const host = process.env.DB_HOST || '127.0.0.1';
const port = process.env.DB_PORT ? parseInt(process.env.DB_PORT) : 3306;
const user = process.env.DB_USER || 'root';
const password = process.env.DB_PASS || '';
const database = process.env.DB_NAME || 'sso';

async function main() {
  if (!fs.existsSync(DB_PATH)) {
    console.error('SQLite DB not found at', DB_PATH);
    process.exit(1);
  }

  const fileBuffer = fs.readFileSync(DB_PATH);
  const SQL = await initSqlJs();
  const db = new SQL.Database(fileBuffer);

  const tablesRes = db.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%';");
  if (!tablesRes || !tablesRes[0]) {
    console.error('No tables found in sqlite DB');
    process.exit(1);
  }
  const tableNames = tablesRes[0].values.map(r => r[0]);

  const conn = await mysql.createConnection({ host, port, user, password, database, multipleStatements: true });
  try {
    await conn.execute('SET FOREIGN_KEY_CHECKS=0');

    for (const table of tableNames) {
      console.log('Migrating table', table);
      const colRes = db.exec(`PRAGMA table_info(${table});`);
      if (!colRes || !colRes[0]) {
        console.log('  skipping (no columns)');
        continue;
      }
      const cols = colRes[0].values.map(r => r[1]);
      // detect primary key columns from PRAGMA table_info (pk field at index 5)
      const pkCols = colRes[0].values.filter(r => r[5] && r[5] > 0).map(r => r[1]);

      const rowsRes = db.exec(`SELECT * FROM \"${table}\";`);
      const rows = (rowsRes && rowsRes[0]) ? rowsRes[0].values : [];

      if (rows.length === 0) {
        console.log('  no rows');
        continue;
      }

      const placeholders = cols.map(_ => '?').join(',');
      let insertSql = `INSERT INTO \`${table}\` (${cols.map(c=>"\`"+c+"\`").join(',')}) VALUES (${placeholders})`;
      // Build ON DUPLICATE KEY UPDATE clause for MySQL to make migration idempotent
      const nonPkCols = cols.filter(c => !pkCols.includes(c));
      if (nonPkCols.length > 0) {
        const updates = nonPkCols.map(c => `\`${c}\`=VALUES(\`${c}\`)`).join(',');
        insertSql += ` ON DUPLICATE KEY UPDATE ${updates}`;
      } else {
        // If table only has PK columns, use INSERT IGNORE to skip duplicates
        insertSql = `INSERT IGNORE INTO \`${table}\` (${cols.map(c=>"\`"+c+"\`").join(',')}) VALUES (${placeholders})`;
      }

      for (const row of rows) {
        // convert sql.js typed arrays / Uint8Array to Buffer for mysql2
        const params = row.map(v => {
          if (v && v.buffer && v instanceof Uint8Array) return Buffer.from(v);
          // convert ISO date strings to MySQL DATETIME format
          if (typeof v === 'string') {
            const iso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(v);
            if (iso) {
              const dt = new Date(v);
              return dt.toISOString().slice(0,19).replace('T',' ');
            }
          }
          return v;
        });
        try {
          await conn.execute(insertSql, params);
        } catch (e) {
          console.error('    insert error:', e.message);
        }
      }
      console.log(`  migrated ${rows.length} rows`);
    }

    await conn.execute('SET FOREIGN_KEY_CHECKS=1');
    console.log('Migration complete');
  } finally {
    await conn.end();
  }
}

main().catch(err => { console.error(err); process.exit(1); });
