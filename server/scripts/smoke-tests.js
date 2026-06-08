const fetch = global.fetch;
const { URL } = require('url');

const SERVER = process.env.SERVER_URL || 'http://localhost:3001';

async function run(){
  console.log('1) GET /health');
  let res = await fetch(`${SERVER}/health`);
  console.log(' status', res.status);
  console.log(' body', await res.text());

  console.log('\n2) GET /api/info');
  res = await fetch(`${SERVER}/api/info`);
  console.log(' status', res.status);
  console.log(' json', await res.json());

  console.log('\n3) GET /test-login (HTML)');
  res = await fetch(`${SERVER}/test-login`);
  console.log(' status', res.status);
  const html = await res.text();
  console.log(' length', html.length);

  console.log('\n4) POST /auth/login (admin)');
  res = await fetch(`${SERVER}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'Admin@123' }),
  });
  console.log(' status', res.status);
  try{ console.log(' json', await res.json()); } catch(e){ console.log(' no json'); }

  console.log('\n5) GET /auth/login simple redirect (simulate SP)');
  const redirectUrl = encodeURIComponent('http://localhost:5174/callback');
  const url = `${SERVER}/auth/login?redirect=${redirectUrl}&username=admin&password=Admin@123`;
  res = await fetch(url, { redirect: 'manual' });
  console.log(' status', res.status);
  console.log(' location', res.headers.get('location'));
}

run().catch(e=>{ console.error(e); process.exit(1); });
