const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');
const forge = require('node-forge');
const path = require('path');

const host = process.env.DB_HOST || '127.0.0.1';
const port = process.env.DB_PORT ? parseInt(process.env.DB_PORT) : 3306;
const user = process.env.DB_USER || 'root';
const password = process.env.DB_PASS || '';
const database = process.env.DB_NAME || 'sso';

async function main(){
  const conn = await mysql.createConnection({ host, port, user, password, database });
  try{
    console.log('Connected to MySQL');

    // check admin
    const [admins] = await conn.execute("SELECT id FROM users WHERE username = 'admin'");
    if (admins.length === 0) {
      console.log('Creating admin user');
      const id = uuidv4();
      const hash = await bcrypt.hash('Admin@123', 12);
      await conn.execute('INSERT INTO users (id, username, email, password_hash, display_name, role, is_active, created_at) VALUES (?,?,?,?,?,?,1,?)', [id, 'admin', 'admin@sso.local', hash, 'SSO 管理员', 'admin', new Date().toISOString().slice(0,19).replace('T',' ')]);
    } else {
      console.log('Admin user exists');
    }

    // check saml_certs
    const [certs] = await conn.execute('SELECT id FROM saml_certs WHERE is_active = 1');
    if (certs.length === 0) {
      console.log('Generating SAML certificate');
      const keys = forge.pki.rsa.generateKeyPair(2048);
      const certificate = forge.pki.createCertificate();
      certificate.publicKey = keys.publicKey;
      certificate.serialNumber = '01';
      certificate.validity.notBefore = new Date();
      certificate.validity.notAfter = new Date();
      certificate.validity.notAfter.setFullYear(certificate.validity.notBefore.getFullYear() + 10);
      const attrs = [
        { name: 'commonName', value: 'SSO Identity Provider' },
        { name: 'organizationName', value: 'SSO System' },
        { name: 'countryName', value: 'CN' }
      ];
      certificate.setSubject(attrs);
      certificate.setIssuer(attrs);
      certificate.sign(keys.privateKey, forge.md.sha256.create());
      const certPem = forge.pki.certificateToPem(certificate);
      const keyPem = forge.pki.privateKeyToPem(keys.privateKey);
      const id = uuidv4();
      const expiresAt = new Date(); expiresAt.setFullYear(expiresAt.getFullYear()+10);
      await conn.execute('INSERT INTO saml_certs (id, cert, private_key, expires_at, is_active, created_at) VALUES (?,?,?,?,1,?)', [id, certPem, keyPem, expiresAt.toISOString().slice(0,19).replace('T',' '), new Date().toISOString().slice(0,19).replace('T',' ')]);
      console.log('SAML cert created');
    } else {
      console.log('Active SAML cert exists');
    }

    // check demo apps
    const [a1] = await conn.execute('SELECT id FROM sso_apps WHERE entity_id = ?', ['http://localhost:5174']);
    const [a2] = await conn.execute('SELECT id FROM sso_apps WHERE entity_id = ?', ['http://localhost:5175']);
    if (a1.length === 0) {
      console.log('Inserting demo app A');
      await conn.execute('INSERT INTO sso_apps (id, name, entity_id, acs_url, slo_url, description, logo, created_at) VALUES (?,?,?,?,?,?,?,?)', [uuidv4(), '演示系统 A - 人事管理', 'http://localhost:5174', 'http://localhost:5174/saml/acs', 'http://localhost:5174/saml/slo', '模拟企业人事管理系统，支持 SAML SSO 登录', 'HR', new Date().toISOString().slice(0,19).replace('T',' ')]);
    } else console.log('Demo app A exists');
    if (a2.length === 0) {
      console.log('Inserting demo app B');
      await conn.execute('INSERT INTO sso_apps (id, name, entity_id, acs_url, slo_url, description, logo, created_at) VALUES (?,?,?,?,?,?,?,?)', [uuidv4(), '演示系统 B - 项目协作', 'http://localhost:5175', 'http://localhost:5175/saml/acs', 'http://localhost:5175/saml/slo', '模拟项目协作平台，支持 SAML SSO 登录', 'PM', new Date().toISOString().slice(0,19).replace('T',' ')]);
    } else console.log('Demo app B exists');

    console.log('Seed check complete');
  } finally {
    await conn.end();
  }
}

main().catch(e=>{ console.error(e); process.exit(1); });
