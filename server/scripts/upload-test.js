const fetch = global.fetch;
const SERVER = process.env.SERVER_URL || 'http://localhost:3001';

const img = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=';

async function run() {
  console.log('Server:', SERVER);
  const res = await fetch(`${SERVER}/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'Admin@123' })
  });
  console.log('login status', res.status);
  const j = await res.json();
  console.log('login json', j);
  const token = j.token;
  if (!token) {
    console.error('no token, aborting upload');
    process.exit(1);
  }

  const up = await fetch(`${SERVER}/api/settings/login-style/image`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
    body: JSON.stringify({ image: img })
  });
  console.log('upload status', up.status);
  try { console.log('upload json', await up.json()); } catch (e) { console.log('upload no json', e.message); }
}

run().catch(e => { console.error(e); process.exit(1); });
