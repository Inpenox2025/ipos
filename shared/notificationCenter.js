const { getSQL } = require("./db");
const { extractAuthToken, verifySessionToken } = require("./authSession");
const { toSafeInt, isSuperadminUser, safeErrorPayload } = require("./sqlSafety");

let notifSchemaEnsured = false;

async function ensureNotificationsSchema(sql) {
  if (notifSchemaEnsured || !sql) return;
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS notifications (
        id SERIAL PRIMARY KEY,
        restaurant_id INT,
        user_id INT,
        priority VARCHAR(20) DEFAULT 'medium',
        module VARCHAR(40) DEFAULT 'system',
        category VARCHAR(60),
        icon VARCHAR(20) DEFAULT '🔔',
        title VARCHAR(255) NOT NULL,
        message TEXT,
        target_route VARCHAR(80),
        reference_type VARCHAR(60),
        reference_id INT,
        dedup_key VARCHAR(160),
        is_read BOOLEAN DEFAULT false,
        is_dismissed BOOLEAN DEFAULT false,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_notif_rest_created ON notifications(restaurant_id, created_at DESC)`.catch(() => {});
    await sql`CREATE INDEX IF NOT EXISTS idx_notif_dedup ON notifications(dedup_key)`.catch(() => {});
    notifSchemaEnsured = true;
  } catch (_) {}
}

async function safeEmitNotification(sql, opts = {}) {
  try {
    if (!sql) sql = getSQL();
    await ensureNotificationsSchema(sql);
    const dedupKey = opts.dedupKey ? String(opts.dedupKey).slice(0, 150) : null;
    if (dedupKey) {
      const exists = await sql`
        SELECT id FROM notifications
        WHERE dedup_key = ${dedupKey} AND created_at > NOW() - INTERVAL '1 hour'
        LIMIT 1
      `.catch(() => []);
      if (exists.length > 0) return null;
    }

    const rows = await sql`
      INSERT INTO notifications (
        restaurant_id, user_id, priority, module, category, icon, title, message,
        target_route, reference_type, reference_id, dedup_key
      ) VALUES (
        ${opts.restaurantId ?? opts.companyId ?? null},
        ${opts.userId ?? null},
        ${String(opts.priority || "medium").slice(0, 20)},
        ${String(opts.module || "pos").slice(0, 40)},
        ${opts.category ? String(opts.category).slice(0, 60) : null},
        ${String(opts.icon || "🔔").slice(0, 20)},
        ${String(opts.title || "Notification").slice(0, 250)},
        ${opts.message ? String(opts.message).slice(0, 1500) : ""},
        ${opts.targetRoute ? String(opts.targetRoute).slice(0, 80) : "gen_notifications"},
        ${opts.referenceType ? String(opts.referenceType).slice(0, 60) : null},
        ${opts.referenceId ? parseInt(opts.referenceId, 10) : null},
        ${dedupKey}
      )
      RETURNING id
    `;
    return rows[0]?.id || null;
  } catch (_) {
    return null;
  }
}

async function handleNotifications(req, res) {
  if (!extractAuthToken(req)) return res.status(401).json({ error: "Unauthorized" });
  const sql = getSQL();
  await ensureNotificationsSchema(sql);
  const user = await verifySessionToken(req, sql);
  if (!user) return res.status(401).json({ error: "Unauthorized" });

  const action = String(req.query.action || req.body?.action || "poll").toLowerCase();
  const isSuper = isSuperadminUser(user);
  const userRestId = toSafeInt(user.restaurant_id ?? user.company_id);

  try {
    if (action === "poll" || action === "notifications-poll" || action === "list") {
      const limit = Math.min(100, Math.max(10, parseInt(req.query.limit || 25, 10) || 25));
      const sinceId = toSafeInt(req.query.since_id, 0);

      const rows = isSuper
        ? await sql`
            SELECT * FROM notifications
            WHERE is_dismissed = false AND (user_id IS NULL OR user_id = ${user.id})
            ORDER BY id DESC LIMIT ${limit}
          `
        : await sql`
            SELECT * FROM notifications
            WHERE is_dismissed = false
              AND (user_id = ${user.id} OR (user_id IS NULL AND (restaurant_id IS NULL OR restaurant_id = ${userRestId})))
            ORDER BY id DESC LIMIT ${limit}
          `;

      const unreadRows = rows.filter((r) => !r.is_read);
      const newItems = sinceId > 0 ? rows.filter((r) => r.id > sinceId) : [];
      const maxId = rows.length > 0 ? Math.max(...rows.map((r) => r.id)) : sinceId;

      return res.status(200).json({
        success: true,
        notifications: rows,
        new_items: newItems,
        summary: {
          total: rows.length,
          unread: unreadRows.length,
          critical_unread: unreadRows.filter((r) => r.priority === "critical").length,
          max_id: maxId
        }
      });
    }

    if (action === "mark-read" || action === "notifications-mark-read") {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((x) => parseInt(x, 10)).filter(Boolean) : [];
      if (ids.length > 0) {
        await sql`UPDATE notifications SET is_read = true WHERE id = ANY(${ids})`;
      }
      return res.status(200).json({ success: true });
    }

    if (action === "mark-all-read" || action === "notifications-mark-all-read") {
      if (isSuper) {
        await sql`UPDATE notifications SET is_read = true WHERE is_read = false`;
      } else {
        await sql`
          UPDATE notifications SET is_read = true
          WHERE is_read = false AND (user_id = ${user.id} OR restaurant_id = ${userRestId})
        `;
      }
      return res.status(200).json({ success: true });
    }

    if (action === "dismiss" || action === "notifications-dismiss") {
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map((x) => parseInt(x, 10)).filter(Boolean) : [];
      if (ids.length > 0) {
        await sql`UPDATE notifications SET is_dismissed = true WHERE id = ANY(${ids})`;
      }
      return res.status(200).json({ success: true });
    }

    if (action === "clear-read" || action === "notifications-clear-read") {
      if (isSuper) {
        await sql`UPDATE notifications SET is_dismissed = true WHERE is_read = true`;
      } else {
        await sql`
          UPDATE notifications SET is_dismissed = true
          WHERE is_read = true AND (user_id = ${user.id} OR restaurant_id = ${userRestId})
        `;
      }
      return res.status(200).json({ success: true });
    }

    return res.status(400).json({ error: "Unknown notifications action" });
  } catch (err) {
    return res.status(500).json(safeErrorPayload("Notifications error", err));
  }
}

module.exports = {
  ensureNotificationsSchema,
  safeEmitNotification,
  handleNotifications
};
