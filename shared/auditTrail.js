const AUDITED_TABLES = new Set([
  "restaurants", "floors", "dining_tables", "table_bookings",
  "menu_categories", "menu_items", "raw_materials", "suppliers",
  "orders", "order_items", "kot_tickets", "bills", "bill_payments",
  "expenses", "customers", "staff", "users"
]);

const MODULE_AUDIT_TABLES = {
  super: ["restaurants", "users", "role_menu_mappings"],
  inventory: ["menu_categories", "menu_items", "raw_materials", "suppliers"],
  tables: ["floors", "dining_tables", "table_bookings"],
  orders: ["orders", "order_items", "kot_tickets", "dining_tables"],
  pos: ["bills", "bill_payments", "orders", "dining_tables"],
  employees: ["staff", "customers", "expenses", "users"]
};

const ensuredTables = new Set();
let auditLogsSchemaEnsured = false;

function formatActorDisplayName(user) {
  if (!user) return "system";
  const fn = String(user.full_name || "").trim();
  const un = String(user.username || "").trim();
  if (fn && un && fn.toLowerCase() !== un.toLowerCase()) {
    return `${fn} (${un})`.slice(0, 145);
  }
  return (fn || un || "system").slice(0, 145);
}

function isMutatingAuditRequest(req, serviceName, action) {
  if (!req) return false;
  const m = String(req.method || "GET").toUpperCase();
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(m)) return false;
  const a = String(action || "").toLowerCase();
  if (["heartbeat", "login", "logout", "poll", "public-qr-order", "public-book-table"].includes(a)) return false;
  return true;
}

function buildSanitizedRequestSummary(req) {
  try {
    const b = req?.body || {};
    const out = {};
    for (const [k, v] of Object.entries(b)) {
      if (/(password|token|secret|image_data|image_thumb|logo_data|pin)/i.test(k)) continue;
      if (typeof v === "string" && v.length > 180) out[k] = v.slice(0, 180) + "...";
      else out[k] = v;
    }
    return JSON.stringify(out).slice(0, 1500);
  } catch (_) {
    return "{}";
  }
}

async function ensureAuditLogsSchema(sql) {
  if (auditLogsSchemaEnsured || !sql) return;
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS audit_logs (
        id SERIAL PRIMARY KEY,
        restaurant_id INT,
        user_id INT,
        username VARCHAR(120),
        user_full_name VARCHAR(150),
        action VARCHAR(80) NOT NULL,
        module VARCHAR(60),
        entity VARCHAR(60),
        record_id INT,
        new_value_json TEXT,
        ip_address VARCHAR(80),
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC)`.catch(() => {});
    auditLogsSchemaEnsured = true;
  } catch (_) {}
}

async function ensureAuditColumnsForTables(sql, _tag, tables = []) {
  if (!sql || !Array.isArray(tables)) return;
  const pending = tables.filter((tbl) => AUDITED_TABLES.has(tbl) && !ensuredTables.has(tbl));
  if (pending.length === 0) return;
  await Promise.all(
    pending.map(async (tbl) => {
      try {
        await sql.unsafe(`ALTER TABLE ${tbl} ADD COLUMN IF NOT EXISTS modified_by INT, ADD COLUMN IF NOT EXISTS modified_by_name VARCHAR(150), ADD COLUMN IF NOT EXISTS modified_at TIMESTAMP DEFAULT NOW()`);
        ensuredTables.add(tbl);
      } catch (_) {}
    })
  );
}

async function inspectAndStampSqlMutation(_baseSql, store, queryText, res) {
  if (!store?.audit?.shouldAudit || !queryText) return;
  const m = /^\s*(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+([a-z_][a-z0-9_]*)/i.exec(queryText);
  if (!m) return;
  const op = m[1].toUpperCase();
  const table = m[2].toLowerCase();
  if (!AUDITED_TABLES.has(table)) return;
  const firstId = Array.isArray(res) && res[0] && res[0].id ? parseInt(res[0].id, 10) : null;
  store.audit.mutations.push({ op, table, recordId: firstId });
}

async function flushRequestAuditLog(baseSql, store) {
  if (!baseSql || !store?.audit || store.audit.mutations.length === 0) return;
  try {
    await ensureAuditLogsSchema(baseSql);
    const a = store.audit;
    const primary = a.mutations[a.mutations.length - 1];
    const query = `INSERT INTO audit_logs (restaurant_id, user_id, username, user_full_name, action, module, entity, record_id, new_value_json, ip_address)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`;
    const params = [
      a.restaurantId || null,
      a.actorId || null,
      a.actorUsername || "system",
      a.actorName || "system",
      a.action || a.method || "mutate",
      a.module || "api",
      primary.table || null,
      primary.recordId || null,
      a.payloadSummary || "{}",
      a.ip || "unknown"
    ];
    if (typeof baseSql.query === "function") {
      await baseSql.query(query, params);
    } else if (typeof baseSql.unsafe === "function") {
      await baseSql.unsafe(query, params);
    } else {
      await baseSql(query, params);
    }
  } catch (_) {}
}

module.exports = {
  AUDITED_TABLES,
  MODULE_AUDIT_TABLES,
  formatActorDisplayName,
  isMutatingAuditRequest,
  buildSanitizedRequestSummary,
  ensureAuditLogsSchema,
  ensureAuditColumnsForTables,
  inspectAndStampSqlMutation,
  flushRequestAuditLog
};
