const mysql = require('mysql2/promise');

async function main(){
  const c = await mysql.createConnection({ host: process.env.DB_HOST || '127.0.0.1', user: process.env.DB_USER || 'root', password: process.env.DB_PASS || '' });
  try{
    const [rows] = await c.query("SELECT User, Host, plugin FROM mysql.user WHERE User = 'root'");
    console.log('root entries:', rows);
    for(const r of rows){
      const host = r.Host;
      try{
        console.log('Altering root@' + host);
        await c.execute(`ALTER USER 'root'@'${host}' IDENTIFIED WITH mysql_native_password BY 'password'`);
        console.log('Altered root@' + host);
      }catch(e){
        console.error('Failed to alter root@' + host, e.message || e);
      }
    }
  }finally{
    await c.end();
  }
}

main().catch(e=>{ console.error(e); process.exit(1); });
