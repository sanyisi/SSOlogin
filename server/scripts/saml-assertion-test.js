const SERVER = process.env.SERVER_URL || 'http://localhost:3001';

async function run(){
  // login
  let res = await fetch(`${SERVER}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'Admin@123' }) });
  if (res.status !== 200) {
    console.error('login failed', res.status);
    console.error(await res.text());
    process.exit(1);
  }
  const j = await res.json();
  const token = j.token;
  console.log('got token');

  // request assertion
  res = await fetch(`${SERVER}/saml/assertion`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, spEntityId: 'http://localhost:5174' }) });
  console.log('status', res.status);
  const body = await res.json();
  console.log('response keys', Object.keys(body));
  if (body.samlResponse) {
    console.log('samlResponse length', body.samlResponse.length);
    console.log('acsUrl', body.acsUrl);
  } else {
    console.log('no samlResponse', body);
  }
}

run().catch(e=>{ console.error(e); process.exit(1); });
