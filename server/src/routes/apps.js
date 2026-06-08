const express = require('express');
const { getDb } = require('../models/db');
const { authMiddleware, adminMiddleware } = require('../middleware/auth');
const { logAudit, getAuditContext, ACTIONS } = require('../models/audit');

const router = express.Router();

// 获取应用列表（管理员）
router.get('/', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const apps = await db.prepare('SELECT * FROM sso_apps WHERE is_active != -1 ORDER BY created_at DESC').all();
  res.json({ apps });
});

// 获取公开应用列表（已登录用户可见）
router.get('/public', authMiddleware, async (req, res) => {
  const db = getDb();
  const apps = await db.prepare('SELECT id, name, description, logo, entity_id, acs_url FROM sso_apps WHERE is_active = 1').all();
  res.set('Cache-Control', 'no-store');
  res.json({ apps });
});

// 创建应用
router.post('/', authMiddleware, adminMiddleware, async (req, res) => {
  const { name, entityId, acsUrl, sloUrl, metadataUrl, description, logo } = req.body;
  const db = getDb();

  if (!name || !entityId || !acsUrl) {
    return res.status(400).json({ error: '名称、Entity ID 和 ACS URL 不能为空' });
  }

  const existing = await db.prepare('SELECT id, is_active FROM sso_apps WHERE entity_id = ?').get(entityId);
  if (existing && Number(existing.is_active) !== -1) {
    return res.status(409).json({ error: 'Entity ID 已存在', code: 'DUPLICATE_APP' });
  }

  const { v4: uuidv4 } = require('uuid');
  let id = existing?.id || uuidv4();
  if (existing && Number(existing.is_active) === -1) {
    await db.prepare(`
      UPDATE sso_apps
      SET name = ?, acs_url = ?, slo_url = ?, metadata_url = ?, description = ?, logo = ?, is_active = 1, created_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(name, acsUrl, sloUrl || null, metadataUrl || null, description || null, logo || null, id);
  } else {
    await db.prepare(`
      INSERT INTO sso_apps (id, name, entity_id, acs_url, slo_url, metadata_url, description, logo)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, name, entityId, acsUrl, sloUrl || null, metadataUrl || null, description || null, logo || null);
  }

  const app = await db.prepare('SELECT * FROM sso_apps WHERE id = ?').get(id);

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.APP_CREATE,
    resourceType: 'app',
    resourceId: id,
    details: { name, entityId, acsUrl }
  });

  res.status(201).json({ success: true, app });
});

// 更新应用
router.put('/:id', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const app = await db.prepare('SELECT * FROM sso_apps WHERE id = ? AND is_active != -1').get(req.params.id);
  if (!app) return res.status(404).json({ error: '应用不存在' });

  const { name, acsUrl, sloUrl, description, logo, isActive } = req.body;
  await db.prepare(`
    UPDATE sso_apps SET name = ?, acs_url = ?, slo_url = ?, description = ?, logo = ?, is_active = ?
    WHERE id = ?
  `).run(
    name || app.name,
    acsUrl || app.acs_url,
    sloUrl || app.slo_url,
    description !== undefined ? description : app.description,
    logo !== undefined ? logo : app.logo,
    isActive !== undefined ? (isActive ? 1 : 0) : app.is_active,
    app.id
  );

  const updated = await db.prepare('SELECT * FROM sso_apps WHERE id = ?').get(app.id);

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.APP_UPDATE,
    resourceType: 'app',
    resourceId: app.id,
    details: { fields: Object.keys(req.body).filter(k => req.body[k] !== undefined) }
  });

  res.json({ success: true, app: updated });
});

// 删除应用
router.delete('/:id', authMiddleware, adminMiddleware, async (req, res) => {
  const db = getDb();
  const app = await db.prepare('SELECT * FROM sso_apps WHERE id = ? AND is_active != -1').get(req.params.id);
  if (!app) return res.status(404).json({ error: '应用不存在' });

  await db.prepare('UPDATE sso_apps SET is_active = -1 WHERE id = ?').run(app.id);

  await logAudit({
    ...getAuditContext(req),
    action: ACTIONS.APP_DELETE,
    resourceType: 'app',
    resourceId: app.id,
    details: { name: app.name, entityId: app.entity_id }
  });

  res.json({ success: true });
});

module.exports = router;
