const fetch = global.fetch;
const SERVER = process.env.SERVER_URL || 'http://localhost:3001';

async function run() {
  console.log('login...');
  let res = await fetch(`${SERVER}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'Admin@123' })
  });
  const j = await res.json();
  if (!j.token) { console.error('login failed', j); process.exit(1); }
  const token = j.token;
  console.log('token ok');

  const tiny = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=';
  console.log('uploading image...');
  res = await fetch(`${SERVER}/api/settings/login-style/image`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
    body: JSON.stringify({ image: tiny })
  });
  console.log('status', res.status);
  try { console.log('json', await res.json()); } catch(e) { console.log('no json'); }
}

run().catch(e=>{ console.error(e); process.exit(1); });
