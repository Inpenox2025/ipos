const { getSQL } = require("../shared/db");
const { extractAuthToken, verifySessionToken, hashPassword } = require("../shared/authSession");
const { toSafeInt, toSafeNum, toSafeDateStr, canAccessRestaurant, resolveTargetRestaurantId, isSuperadminUser, safeErrorPayload } = require("../shared/sqlSafety");
const { withRequestMonitor } = require("../shared/securityMonitor");
const { MODULE_AUDIT_TABLES, ensureAuditColumnsForTables, formatActorDisplayName } = require("../shared/auditTrail");

module.exports = withRequestMonitor("employees", async function handler(req, res) {
  if (req.method === "OPTIONS") return res.status(200).end();
  if (!extractAuthToken(req)) return res.status(401).json({ error: "Unauthorized. Please login." });
  const sql = getSQL();
  const user = await verifySessionToken(req, sql);
  if (!user) return res.status(401).json({ error: "Unauthorized. Please login." });

  await ensureAuditColumnsForTables(sql, "employees", MODULE_AUDIT_TABLES.employees);
  const action = String(req.query.action || req.body?.action || "staff-list").toLowerCase();
  const isSuper = isSuperadminUser(user);
  const restId = resolveTargetRestaurantId(req, user, isSuper ? null : toSafeInt(user.restaurant_id));
  const actorName = formatActorDisplayName(user);

  try {
    // 1. STAFF DIRECTORY
    if (action === "staff-list") {
      const rows = restId
        ? await sql`
            SELECT s.*, r.name AS restaurant_name, u.id AS user_id, u.username, u.role AS login_role, u.is_active AS login_active
            FROM staff s
            LEFT JOIN restaurants r ON s.restaurant_id = r.id
            LEFT JOIN users u ON u.staff_id = s.id
            WHERE s.restaurant_id = ${restId} AND s.is_active = true
            ORDER BY s.id ASC
          `
        : await sql`
            SELECT s.*, r.name AS restaurant_name, u.id AS user_id, u.username, u.role AS login_role, u.is_active AS login_active
            FROM staff s
            LEFT JOIN restaurants r ON s.restaurant_id = r.id
            LEFT JOIN users u ON u.staff_id = s.id
            WHERE s.is_active = true
            ORDER BY s.restaurant_id ASC, s.id ASC
          `;
      return res.status(200).json({ success: true, staff: rows });
    }

    if (action === "staff-save") {
      const b = req.body || {};
      const targetRest = isSuper ? (toSafeInt(b.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRest))) return res.status(403).json({ error: "Access denied" });
      if (!b.full_name || !String(b.full_name).trim()) return res.status(400).json({ error: "Staff full name required" });

      const id = toSafeInt(b.id || req.query.id);
      if (id) {
        await sql`
          UPDATE staff
          SET full_name = ${String(b.full_name).trim()}, role_title = ${b.role_title || "waiter"},
              phone = ${b.phone || null}, email = ${b.email || null},
              salary = ${toSafeNum(b.salary, 0)}, shift = ${b.shift || "Full Day"},
              modified_by = ${user.id}, modified_at = NOW()
          WHERE id = ${id} AND restaurant_id = ${targetRest}
        `;
        return res.status(200).json({ success: true, message: "Staff updated" });
      }
      const code = `STF-${Date.now().toString().slice(-4)}`;
      const rows = await sql`
        INSERT INTO staff (restaurant_id, staff_code, full_name, role_title, phone, email, salary, shift, modified_by, modified_at)
        VALUES (${targetRest}, ${code}, ${String(b.full_name).trim()}, ${b.role_title || "waiter"}, ${b.phone || null}, ${b.email || null}, ${toSafeNum(b.salary, 0)}, ${b.shift || "Full Day"}, ${user.id}, NOW())
        RETURNING *
      `;
      return res.status(200).json({ success: true, staff: rows[0], message: "Staff member added" });
    }

    if (action === "staff-enable-access") {
      const b = req.body || {};
      const staffId = toSafeInt(b.staff_id);
      if (!staffId || !b.username || !b.password || String(b.password).length < 6) {
        return res.status(400).json({ error: "Staff ID, username, and password (min 6 chars) required" });
      }
      const stRows = await sql`SELECT * FROM staff WHERE id = ${staffId} LIMIT 1`;
      if (!stRows.length) return res.status(404).json({ error: "Staff member not found" });
      const st = stRows[0];
      if (!(await canAccessRestaurant(sql, user, st.restaurant_id))) return res.status(403).json({ error: "Access denied" });

      const role = String(b.role || st.role_title || "waiter").toLowerCase();
      if (role === "superadmin" && !isSuper) return res.status(403).json({ error: "Forbidden role" });

      const existing = await sql`SELECT id FROM users WHERE staff_id = ${staffId} LIMIT 1`;
      if (existing.length) {
        await sql`
          UPDATE users SET username = ${String(b.username).trim()}, role = ${role},
          password_hash = ${hashPassword(b.password)}, is_active = true
          WHERE id = ${existing[0].id}
        `;
      } else {
        await sql`
          INSERT INTO users (restaurant_id, staff_id, username, full_name, password_hash, email, phone, role, is_active)
          VALUES (${st.restaurant_id}, ${staffId}, ${String(b.username).trim()}, ${st.full_name}, ${hashPassword(b.password)}, ${st.email}, ${st.phone}, ${role}, true)
        `;
      }
      return res.status(200).json({ success: true, message: "Login credentials enabled for staff member" });
    }

    if (action === "staff-delete") {
      const id = toSafeInt(req.body?.id || req.query?.id);
      if (!id) return res.status(400).json({ error: "Staff ID required" });
      const rows = await sql`SELECT restaurant_id FROM staff WHERE id = ${id} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "Not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });
      await sql`UPDATE staff SET is_active = false WHERE id = ${id}`;
      await sql`UPDATE users SET is_active = false WHERE staff_id = ${id}`;
      return res.status(200).json({ success: true, message: "Staff removed" });
    }

    // 2. CUSTOMERS CRM
    if (action === "customers-list") {
      const rows = restId
        ? await sql`SELECT * FROM customers WHERE restaurant_id = ${restId} ORDER BY total_spent DESC, id DESC LIMIT 200`
        : await sql`SELECT c.*, r.name AS restaurant_name FROM customers c LEFT JOIN restaurants r ON c.restaurant_id = r.id ORDER BY c.total_spent DESC, c.id DESC LIMIT 200`;
      return res.status(200).json({ success: true, customers: rows });
    }

    if (action === "customer-save") {
      const b = req.body || {};
      const targetRest = isSuper ? (toSafeInt(b.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRest))) return res.status(403).json({ error: "Access denied" });
      if (!b.name || !b.phone) return res.status(400).json({ error: "Name and phone required" });
      const rows = await sql`
        INSERT INTO customers (restaurant_id, name, phone, email, notes)
        VALUES (${targetRest}, ${String(b.name).trim()}, ${String(b.phone).trim()}, ${b.email || null}, ${b.notes || null})
        RETURNING *
      `;
      return res.status(200).json({ success: true, customer: rows[0], message: "Guest saved" });
    }

    // 3. EXPENSES & CASH DRAWER
    if (action === "expenses-list") {
      const rows = restId
        ? await sql`SELECT * FROM expenses WHERE restaurant_id = ${restId} ORDER BY expense_date DESC, id DESC LIMIT 150`
        : await sql`SELECT e.*, r.name AS restaurant_name FROM expenses e LEFT JOIN restaurants r ON e.restaurant_id = r.id ORDER BY e.expense_date DESC, e.id DESC LIMIT 150`;
      const todaySummary = await sql`
        SELECT
          COALESCE((SELECT SUM(bp.amount) FROM bill_payments bp JOIN bills bl ON bp.bill_id = bl.id WHERE bl.status='paid' AND bl.bill_date = CURRENT_DATE AND LOWER(bp.payment_mode) = 'cash' AND (${!restId} OR bl.restaurant_id = ${restId})), 0)::numeric(14,2) AS today_cash_sales,
          COALESCE((SELECT SUM(bp.amount) FROM bill_payments bp JOIN bills bl ON bp.bill_id = bl.id WHERE bl.status='paid' AND bl.bill_date = CURRENT_DATE AND LOWER(bp.payment_mode) != 'cash' AND (${!restId} OR bl.restaurant_id = ${restId})), 0)::numeric(14,2) AS today_digital_sales,
          COALESCE((SELECT SUM(amount) FROM expenses WHERE expense_date = CURRENT_DATE AND (${!restId} OR restaurant_id = ${restId})), 0)::numeric(14,2) AS today_expenses
      `;
      return res.status(200).json({ success: true, expenses: rows, cash_summary: todaySummary[0] || {} });
    }

    if (action === "expense-save") {
      const b = req.body || {};
      const targetRest = isSuper ? (toSafeInt(b.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRest))) return res.status(403).json({ error: "Access denied" });
      if (!b.description || toSafeNum(b.amount, 0) <= 0) {
        return res.status(400).json({ error: "Description and positive amount required" });
      }
      await sql`
        INSERT INTO expenses (restaurant_id, category, description, amount, payment_mode, expense_date, created_by, created_by_name)
        VALUES (
          ${targetRest}, ${b.category || "Kitchen Supplies"}, ${String(b.description).trim()},
          ${toSafeNum(b.amount, 0)}, ${b.payment_mode || "cash"},
          ${toSafeDateStr(b.expense_date, new Date().toISOString().slice(0, 10))},
          ${user.id}, ${actorName}
        )
      `;
      return res.status(200).json({ success: true, message: "Expense recorded" });
    }

    if (action === "expense-delete") {
      const id = toSafeInt(req.body?.id || req.query?.id);
      if (!id) return res.status(400).json({ error: "Expense ID required" });
      const rows = await sql`SELECT restaurant_id FROM expenses WHERE id = ${id} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "Not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });
      await sql`DELETE FROM expenses WHERE id = ${id}`;
      return res.status(200).json({ success: true, message: "Expense deleted" });
    }

    return res.status(400).json({ error: `Unknown employees action: ${action}` });
  } catch (err) {
    console.error("Employees API error:", err);
    return res.status(500).json(safeErrorPayload("Operation failed", err));
  }
});
