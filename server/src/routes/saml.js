const express = require('express');
const { create } = require('xmlbuilder2');
const forge = require('node-forge');
const { v4: uuidv4 } = require('uuid');
const jwt = require('jsonwebtoken');
const { getDb } = require('../models/db');
const { ensureSettingsTable, getSetting, getServerUrl, getClientUrl } = require('../models/settings');

const router = express.Router();

function escapeXml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

async function getSamlCert() {
  const db = getDb();
  return await db.prepare('SELECT * FROM saml_certs WHERE is_active = 1 ORDER BY created_at DESC LIMIT 1').get();
}

function getCertDerBase64(certPem) {
  const cert = forge.pki.certificateFromPem(certPem);
  const der = forge.asn1.toDer(forge.pki.certificateToAsn1(cert));
  return forge.util.encode64(der.getBytes());
}

// IdP 元数据
router.get('/metadata', async (req, res) => {
  const cert = await getSamlCert();
  if (!cert) {
    return res.status(500).json({ error: 'SAML 证书未配置' });
  }

  const db = getDb();
  await ensureSettingsTable(db);
  const serverUrl = await getServerUrl(db);
  const entityId = process.env.SAML_ENTITY_ID || `${serverUrl}/saml/metadata`;
  const certDer = getCertDerBase64(cert.cert);

  const metadata = create({ version: '1.0', encoding: 'UTF-8' })
    .ele('md:EntityDescriptor', {
      'xmlns:md': 'urn:oasis:names:tc:SAML:2.0:metadata',
      'xmlns:ds': 'http://www.w3.org/2000/09/xmldsig#',
      'entityID': entityId
    })
    .ele('md:IDPSSODescriptor', {
      'WantAuthnRequestsSigned': 'false',
      'protocolSupportEnumeration': 'urn:oasis:names:tc:SAML:2.0:protocol'
    })
    .ele('md:KeyDescriptor', { 'use': 'signing' })
      .ele('ds:KeyInfo', { 'xmlns:ds': 'http://www.w3.org/2000/09/xmldsig#' })
        .ele('ds:X509Data')
          .ele('ds:X509Certificate').txt(certDer).up()
        .up()
      .up()
    .up()
    .ele('md:KeyDescriptor', { 'use': 'encryption' })
      .ele('ds:KeyInfo', { 'xmlns:ds': 'http://www.w3.org/2000/09/xmldsig#' })
        .ele('ds:X509Data')
          .ele('ds:X509Certificate').txt(certDer).up()
        .up()
      .up()
    .up()
    .ele('md:SingleLogoutService', {
      'Binding': 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect',
      'Location': `${entityId.replace('/metadata', '')}/slo`
    }).up()
    .ele('md:NameIDFormat').txt('urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress').up()
    .ele('md:SingleSignOnService', {
      'Binding': 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect',
      'Location': `${entityId.replace('/metadata', '')}/sso`
    }).up()
    .ele('md:SingleSignOnService', {
      'Binding': 'urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST',
      'Location': `${entityId.replace('/metadata', '')}/sso`
    }).up()
  .end({ prettyPrint: true });

  res.setHeader('Content-Type', 'application/xml');
  res.send(metadata);
});

// SSO 登录入口（SP 重定向到 IdP）
router.get('/sso', async (req, res) => {
  const { SAMLRequest, RelayState, entityId } = req.query;
  const db = getDb();
  await ensureSettingsTable(db);
  const clientUrl = await getClientUrl(db);

  const requestedEntityId = typeof entityId === 'string' ? entityId.trim() : '';
  if (requestedEntityId) {
    const app = await db.prepare('SELECT id FROM sso_apps WHERE entity_id = ? AND is_active = 1').get(requestedEntityId);
    if (!app) {
      return res.status(400).json({ error: '未知或未启用的 SP EntityID', code: 'INVALID_SP_ENTITY' });
    }
    if (req.session) req.session.pendingSpEntityId = requestedEntityId;
  }

  // 构造登录页面 URL，携带 SAML 请求
  const loginUrl = new URL(`${clientUrl}/login`);
  if (SAMLRequest) loginUrl.searchParams.set('SAMLRequest', SAMLRequest);
  if (RelayState) loginUrl.searchParams.set('RelayState', RelayState);
  if (requestedEntityId) loginUrl.searchParams.set('entityId', requestedEntityId);

  res.redirect(loginUrl.toString());
});

// 处理 SAML POST (SP 发起)
router.post('/sso', async (req, res) => {
  const { SAMLRequest, RelayState } = req.body;
  const db = getDb();
  await ensureSettingsTable(db);
  const clientUrl = await getClientUrl(db);

  const loginUrl = new URL(`${clientUrl}/login`);
  if (SAMLRequest) loginUrl.searchParams.set('SAMLRequest', SAMLRequest);
  if (RelayState) loginUrl.searchParams.set('RelayState', RelayState);

  res.redirect(loginUrl.toString());
});

// 生成 SAML 断言（用户登录成功后调用）
router.post('/assertion', async (req, res) => {
  const { token, spEntityId, relayState } = req.body;
  const db = getDb();

  if (!spEntityId || typeof spEntityId !== 'string') {
    return res.status(400).json({ error: '缺少或非法的 spEntityId', code: 'INVALID_SP_ENTITY' });
  }

  const expectedSpEntityId = req.session?.pendingSpEntityId;
  if (expectedSpEntityId && expectedSpEntityId !== spEntityId) {
    return res.status(403).json({ error: 'SP EntityID 与登录发起方不一致', code: 'SP_ENTITY_MISMATCH' });
  }

  let user;
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'sso-jwt-secret');
    user = await db.prepare('SELECT * FROM users WHERE id = ?').get(decoded.sub);
  } catch (e) {
    return res.status(401).json({ error: '未登录或 Token 无效', code: 'UNAUTHORIZED' });
  }

  if (!user) {
    return res.status(401).json({ error: '用户不存在', code: 'USER_NOT_FOUND' });
  }

  // 查找 SP 配置
  const app = await db.prepare('SELECT * FROM sso_apps WHERE entity_id = ? AND is_active = 1').get(spEntityId);
  if (!app) {
    return res.status(404).json({ error: '未找到已注册的服务提供商', code: 'SP_NOT_FOUND' });
  }
  if (req.session?.pendingSpEntityId) {
    delete req.session.pendingSpEntityId;
  }

  const cert = await getSamlCert();
  if (!cert) {
    return res.status(500).json({ error: 'SAML 证书未配置' });
  }

  const issueInstant = new Date().toISOString();
  const assertionId = '_' + uuidv4().replace(/-/g, '');
  const responseId = '_' + uuidv4().replace(/-/g, '');
  const notBefore = new Date(Date.now() - 60000).toISOString();
  const notOnOrAfter = new Date(Date.now() + 5 * 60000).toISOString();
  const sessionNotOnOrAfter = new Date(Date.now() + 8 * 3600000).toISOString();
  const serverUrl = await getServerUrl(db);
  const entityId = process.env.SAML_ENTITY_ID || `${serverUrl}/saml/metadata`;

  // 构建 SAML Response XML
  const samlResponseXml = `<?xml version="1.0" encoding="UTF-8"?>
<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"
    xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"
    ID="${responseId}"
    Version="2.0"
    IssueInstant="${issueInstant}"
    Destination="${app.acs_url}"
    InResponseTo="">
  <saml:Issuer>${entityId}</saml:Issuer>
  <samlp:Status>
    <samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/>
  </samlp:Status>
  <saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion"
      ID="${assertionId}"
      Version="2.0"
      IssueInstant="${issueInstant}">
    <saml:Issuer>${entityId}</saml:Issuer>
    <saml:Subject>
      <saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${escapeXml(user.email)}</saml:NameID>
      <saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">
        <saml:SubjectConfirmationData
            NotOnOrAfter="${notOnOrAfter}"
            Recipient="${app.acs_url}"/>
      </saml:SubjectConfirmation>
    </saml:Subject>
    <saml:Conditions NotBefore="${notBefore}" NotOnOrAfter="${notOnOrAfter}">
      <saml:AudienceRestriction>
        <saml:Audience>${app.entity_id}</saml:Audience>
      </saml:AudienceRestriction>
    </saml:Conditions>
    <saml:AuthnStatement AuthnInstant="${issueInstant}" SessionNotOnOrAfter="${sessionNotOnOrAfter}">
      <saml:AuthnContext>
        <saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef>
      </saml:AuthnContext>
    </saml:AuthnStatement>
    <saml:AttributeStatement>
      <saml:Attribute Name="username" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:basic">
        <saml:AttributeValue>${escapeXml(user.username)}</saml:AttributeValue>
      </saml:Attribute>
      <saml:Attribute Name="email" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:basic">
        <saml:AttributeValue>${escapeXml(user.email)}</saml:AttributeValue>
      </saml:Attribute>
      <saml:Attribute Name="displayName" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:basic">
        <saml:AttributeValue>${escapeXml(user.display_name || user.username)}</saml:AttributeValue>
      </saml:Attribute>
      <saml:Attribute Name="role" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:basic">
        <saml:AttributeValue>${escapeXml(user.role)}</saml:AttributeValue>
      </saml:Attribute>
    </saml:AttributeStatement>
  </saml:Assertion>
</samlp:Response>`;

  // Base64 编码
  const samlResponseBase64 = Buffer.from(samlResponseXml).toString('base64');

  // 记录 SAML 会话
  const sessionId = uuidv4();
  const expiresAtIso = new Date(Date.now() + 8 * 3600000).toISOString();
  const expiresAtForDb = db.type === 'mysql' ? expiresAtIso.slice(0, 19).replace('T', ' ') : expiresAtIso;
  if (db.type === 'mysql') {
    await db.prepare(
      'INSERT INTO saml_sessions (id, user_id, app_id, relay_state, expires_at) VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE user_id=VALUES(user_id), app_id=VALUES(app_id), relay_state=VALUES(relay_state), expires_at=VALUES(expires_at)'
    ).run(sessionId, user.id, app.id, relayState || null, expiresAtForDb);
  } else {
    await db.prepare(`
      INSERT OR REPLACE INTO saml_sessions (id, user_id, app_id, relay_state, expires_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(sessionId, user.id, app.id, relayState || null, expiresAtForDb);
  }

  res.json({
    success: true,
    samlResponse: samlResponseBase64,
    acsUrl: app.acs_url,
    relayState: relayState || '',
    appName: app.name
  });
});

// SLO 单点登出
router.get('/slo', async (req, res) => {
  req.session.destroy();
  const db = getDb();
  await ensureSettingsTable(db);
  const clientUrl = await getClientUrl(db);
  res.redirect(`${clientUrl}/login?slo=success`);
});

// 获取 IdP 公钥（供 SP 验签使用）
router.get('/cert', async (req, res) => {
  const cert = await getSamlCert();
  if (!cert) {
    return res.status(500).json({ error: 'SAML 证书未配置' });
  }
  res.setHeader('Content-Type', 'application/x-pem-file');
  res.send(cert.cert);
});

module.exports = router;
