const { getSQL } = require("../shared/db");
const { extractAuthToken, verifySessionToken, hashPassword, revokeUserSessions } = require("../shared/authSession");
const { ensureMenuCatalogSynced, seedDefaultRoleMenusForRestaurant } = require("../shared/menuCatalog");
const { validateAndNormalizeUpload, parseStoredDataUrlForDownload, applyNoIndexSecurityHeaders } = require("../shared/uploadSecurity");
const { parsePaginationParams, buildPaginationMeta } = require("../shared/pagination");
const { toSafeInt, toSafeDateStr, isSuperadminUser, safeErrorPayload } = require("../shared/sqlSafety");
const { handleSecurityAdminAction } = require("../shared/securityAdminHandler");
const { SECURITY_ONLY_MENU_KEYS, withRequestMonitor } = require("../shared/securityMonitor");
const { MODULE_AUDIT_TABLES, ensureAuditColumnsForTables } = require("../shared/auditTrail");

function makeSlug(name) {
  return (
    String(name || "restaurant")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || `rest-${Date.now()}`
  );
}

module.exports = withRequestMonitor("super", async function handler(req, res) {
  if (req.method === "OPTIONS") return res.status(200).end();
  const action = String(req.query.action || req.body?.action || "dashboard-stats").toLowerCase();

  // Public restaurant logo fetch
  if (action === "restaurant-logo") {
    const id = toSafeInt(req.query.id);
    if (!id) return res.status(400).json({ error: "Invalid restaurant id" });
    try {
      const sql = getSQL();
      const rows = await sql`SELECT name, logo_data FROM restaurants WHERE id = ${id} LIMIT 1`;
      if (!rows.length || !rows[0].logo_data) return res.status(404).end();
      const parsed = parseStoredDataUrlForDownload(rows[0].logo_data, "image");
      if (!parsed) return res.status(404).end();
      applyNoIndexSecurityHeaders(res, `${makeSlug(rows[0].name)}-logo`, parsed.mime, false);
      res.setHeader("Cache-Control", "public, max-age=86400");
      return res.status(200).send(parsed.buffer);
    } catch (_) {
      return res.status(500).end();
    }
  }

  if (!extractAuthToken(req)) return res.status(401).json({ error: "Unauthorized. Please login." });
  const sql = getSQL();
  const user = await verifySessionToken(req, sql);
  if (!user) return res.status(401).json({ error: "Unauthorized. Please login." });

  await ensureAuditColumnsForTables(sql, "super", MODULE_AUDIT_TABLES.super);

  if (action.startsWith("security-")) {
    return handleSecurityAdminAction(sql, req, res, action, user);
  }

  const isSuper = isSuperadminUser(user);

  try {
    // 1. CONSOLIDATED EXECUTIVE DASHBOARD STATS (Superadmin / Multi-Restaurant)
    if (action === "dashboard-stats") {
      if (!isSuper) {
        return res.status(403).json({ error: "Superadmin access required for executive multi-restaurant dashboard." });
      }
      const requestedRest = req.query.restaurant_id || req.query.company_id || "all";
      const rId = requestedRest !== "all" ? toSafeInt(requestedRest) : null;
      const startDate = toSafeDateStr(req.query.start_date, "1970-01-01");
      const endDate = toSafeDateStr(req.query.end_date, "2099-12-31");

      const startMs = Date.parse(`${startDate}T00:00:00Z`);
      const endMs = Date.parse(`${endDate}T00:00:00Z`);
      const spanDays = !isNaN(startMs) && !isNaN(endMs) ? Math.max(0, Math.round((endMs - startMs) / 86400000)) : 365;
      const isDaily = spanDays <= 62;
      const granularity = isDaily ? "day" : "month";
      const safeRestId = rId || 0;
      const noRestFilter = !rId;

      const [
        billsAgg,
        ordersAgg,
        expensesAgg,
        tablesAgg,
        restCountAgg,
        restBreakdown,
        billsTrendRows,
        expensesTrendRows,
        paymentMixRows
      ] = await Promise.all([
        sql`
          SELECT COALESCE(SUM(grand_total), 0)::numeric(14,2) AS total_revenue,
                 COUNT(*)::int AS total_bills,
                 COALESCE(SUM(tax_amount), 0)::numeric(14,2) AS total_tax
          FROM bills
          WHERE status = 'paid'
            AND bill_date BETWEEN ${startDate}::date AND ${endDate}::date
            AND (${noRestFilter} OR restaurant_id = ${safeRestId})
        `,
        sql`
          SELECT
            COUNT(*)::int AS total_orders,
            COUNT(*) FILTER (WHERE review_status = 'pending_review' AND status != 'cancelled')::int AS pending_qr_reviews,
            COUNT(*) FILTER (WHERE source = 'qr')::int AS qr_orders,
            COUNT(*) FILTER (WHERE status = 'open')::int AS open_orders
          FROM orders
          WHERE created_at::date BETWEEN ${startDate}::date AND ${endDate}::date
            AND (${noRestFilter} OR restaurant_id = ${safeRestId})
        `,
        sql`
          SELECT COALESCE(SUM(amount), 0)::numeric(14,2) AS total_expenses
          FROM expenses
          WHERE expense_date BETWEEN ${startDate}::date AND ${endDate}::date
            AND (${noRestFilter} OR restaurant_id = ${safeRestId})
        `,
        sql`
          SELECT COUNT(*)::int AS total_tables,
                 COUNT(*) FILTER (WHERE status = 'occupied')::int AS occupied_tables
          FROM dining_tables
          WHERE is_active = true
            AND (${noRestFilter} OR restaurant_id = ${safeRestId})
        `,
        sql`SELECT COUNT(*)::int AS total_restaurants, COUNT(*) FILTER (WHERE is_active = true)::int AS active_restaurants FROM restaurants`,
        sql`
          SELECT r.id, r.name, r.city, r.is_active,
                 COALESCE(b.revenue, 0)::numeric(14,2) AS revenue,
                 COALESCE(b.bill_count, 0)::int AS bill_count,
                 COALESCE(e.expenses, 0)::numeric(14,2) AS expenses,
                 COALESCE(t.occupied_tables, 0)::int AS occupied_tables,
                 COALESCE(t.total_tables, 0)::int AS total_tables
          FROM restaurants r
          LEFT JOIN (
            SELECT restaurant_id, SUM(grand_total) AS revenue, COUNT(*) AS bill_count
            FROM bills
            WHERE status = 'paid' AND bill_date BETWEEN ${startDate}::date AND ${endDate}::date
            GROUP BY restaurant_id
          ) b ON r.id = b.restaurant_id
          LEFT JOIN (
            SELECT restaurant_id, SUM(amount) AS expenses
            FROM expenses
            WHERE expense_date BETWEEN ${startDate}::date AND ${endDate}::date
            GROUP BY restaurant_id
          ) e ON r.id = e.restaurant_id
          LEFT JOIN (
            SELECT restaurant_id, COUNT(*) AS total_tables, COUNT(*) FILTER (WHERE status = 'occupied') AS occupied_tables
            FROM dining_tables WHERE is_active = true
            GROUP BY restaurant_id
          ) t ON r.id = t.restaurant_id
          WHERE (${noRestFilter} OR r.id = ${safeRestId})
          ORDER BY r.id ASC
        `,
        sql`
          SELECT CASE WHEN ${isDaily} THEN TO_CHAR(bill_date::timestamp, 'YYYY-MM-DD') ELSE TO_CHAR(bill_date::timestamp, 'YYYY-MM') END AS bucket,
                 COALESCE(SUM(grand_total), 0)::numeric(14,2) AS inflow,
                 COUNT(*)::int AS orders_cnt
          FROM bills
          WHERE status = 'paid'
            AND bill_date BETWEEN ${startDate}::date AND ${endDate}::date
            AND (${noRestFilter} OR restaurant_id = ${safeRestId})
          GROUP BY 1
          ORDER BY 1 ASC
        `,
        sql`
          SELECT CASE WHEN ${isDaily} THEN TO_CHAR(expense_date::timestamp, 'YYYY-MM-DD') ELSE TO_CHAR(expense_date::timestamp, 'YYYY-MM') END AS bucket,
                 COALESCE(SUM(amount), 0)::numeric(14,2) AS outflow
          FROM expenses
          WHERE expense_date BETWEEN ${startDate}::date AND ${endDate}::date
            AND (${noRestFilter} OR restaurant_id = ${safeRestId})
          GROUP BY 1
          ORDER BY 1 ASC
        `,
        sql`
          SELECT LOWER(COALESCE(bp.payment_mode, 'cash')) AS mode, COALESCE(SUM(bp.amount), 0)::numeric(14,2) AS total
          FROM bill_payments bp
          JOIN bills b ON bp.bill_id = b.id
          WHERE b.status = 'paid'
            AND b.bill_date BETWEEN ${startDate}::date AND ${endDate}::date
            AND (${noRestFilter} OR b.restaurant_id = ${safeRestId})
          GROUP BY 1
        `
      ]);

      const trendMap = new Map();
      for (const b of billsTrendRows) {
        trendMap.set(b.bucket, { bucket: b.bucket, inflow: Number(b.inflow || 0), outflow: 0, orders_cnt: Number(b.orders_cnt || 0) });
      }
      for (const e of expensesTrendRows) {
        const cur = trendMap.get(e.bucket) || { bucket: e.bucket, inflow: 0, outflow: 0, orders_cnt: 0 };
        cur.outflow = Number(e.outflow || 0);
        trendMap.set(e.bucket, cur);
      }
      const trendRows = Array.from(trendMap.values()).sort((a, b) => String(a.bucket).localeCompare(String(b.bucket)));

      const rev = Number(billsAgg[0]?.total_revenue || 0);
      const exp = Number(expensesAgg[0]?.total_expenses || 0);
      const billsCnt = Number(billsAgg[0]?.total_bills || 0);

      return res.status(200).json({
        success: true,
        stats: {
          total_revenue: rev,
          total_bills: billsCnt,
          avg_ticket: billsCnt > 0 ? Math.round((rev / billsCnt) * 100) / 100 : 0,
          total_tax: Number(billsAgg[0]?.total_tax || 0),
          total_expenses: exp,
          net_profit: Math.round((rev - exp) * 100) / 100,
          total_orders: ordersAgg[0]?.total_orders || 0,
          pending_qr_reviews: ordersAgg[0]?.pending_qr_reviews || 0,
          qr_orders: ordersAgg[0]?.qr_orders || 0,
          open_orders: ordersAgg[0]?.open_orders || 0,
          total_tables: tablesAgg[0]?.total_tables || 0,
          occupied_tables: tablesAgg[0]?.occupied_tables || 0,
          total_restaurants: restCountAgg[0]?.total_restaurants || 0,
          active_restaurants: restCountAgg[0]?.active_restaurants || 0
        },
        restaurant_breakdown: restBreakdown,
        chart_series: trendRows,
        chart_meta: { granularity },
        payment_mix: paymentMixRows
      });
    }

    // 2. RESTAURANTS CRUD
    if (action === "restaurants-list" || action === "companies-list") {
      const pg = parsePaginationParams(req, 10);
      const userRestId = toSafeInt(user.restaurant_id);

      if (!pg.isPaged) {
        const rows = await sql`
          SELECT r.id, r.parent_restaurant_id, r.name, r.slug, r.tagline, r.gstin, r.pan, r.fssai_no,
                 r.address, r.city, r.state, r.state_code, r.pincode, r.phone, r.email, r.website,
                 r.upi_id, r.catering_note, r.gst_rate_default, r.service_charge_pct,
                 r.kot_printer_width, r.auto_print_kot, r.prep_sla_minutes,
                 r.qr_self_order_enabled, r.online_booking_enabled, r.is_active,
                 (r.logo_data IS NOT NULL AND LENGTH(r.logo_data) > 0) AS has_logo,
                 p.name AS parent_name, r.created_at
          FROM restaurants r
          LEFT JOIN restaurants p ON r.parent_restaurant_id = p.id
          WHERE (${isSuper} OR r.id = ${userRestId} OR r.parent_restaurant_id = ${userRestId})
          ORDER BY r.id ASC
        `;
        return res.status(200).json({ success: true, restaurants: rows, companies: rows });
      }

      const [cntRows, rows] = await Promise.all([
        sql`
          SELECT COUNT(*)::int AS cnt
          FROM restaurants r
          WHERE (${isSuper} OR r.id = ${userRestId} OR r.parent_restaurant_id = ${userRestId})
        `,
        sql`
          SELECT r.id, r.parent_restaurant_id, r.name, r.slug, r.tagline, r.gstin, r.pan, r.fssai_no,
                 r.address, r.city, r.state, r.state_code, r.pincode, r.phone, r.email, r.website,
                 r.upi_id, r.catering_note, r.gst_rate_default, r.service_charge_pct,
                 r.kot_printer_width, r.auto_print_kot, r.prep_sla_minutes,
                 r.qr_self_order_enabled, r.online_booking_enabled, r.is_active,
                 (r.logo_data IS NOT NULL AND LENGTH(r.logo_data) > 0) AS has_logo,
                 p.name AS parent_name, r.created_at
          FROM restaurants r
          LEFT JOIN restaurants p ON r.parent_restaurant_id = p.id
          WHERE (${isSuper} OR r.id = ${userRestId} OR r.parent_restaurant_id = ${userRestId})
          ORDER BY r.id ASC
          LIMIT ${pg.limit} OFFSET ${pg.offset}
        `
      ]);
      const pagination = buildPaginationMeta(cntRows[0]?.cnt || 0, pg.page, pg.limit);
      return res.status(200).json({ success: true, restaurants: rows, companies: rows, pagination });
    }

    if (action === "restaurant-create" || action === "restaurant-update") {
      if (!isSuper) return res.status(403).json({ error: "Superadmin access required" });
      const b = req.body || {};
      const editId = toSafeInt(req.query.id || b.id);
      if (!b.name || !String(b.name).trim()) {
        return res.status(400).json({ error: "Restaurant name is required" });
      }
      let logoData = undefined;
      if (b.logo_data !== undefined) {
        const check = validateAndNormalizeUpload(b.logo_data, { mode: "image", allowEmpty: true, label: "Restaurant Logo" });
        if (!check.ok) return res.status(400).json({ error: check.error });
        logoData = check.value;
      }

      const slug = b.slug ? makeSlug(b.slug) : makeSlug(b.name);
      const parentId = toSafeInt(b.parent_restaurant_id);
      const gstDefault = Math.max(0, Math.min(28, Number(b.gst_rate_default ?? 5)));
      const svcPct = Math.max(0, Math.min(25, Number(b.service_charge_pct ?? 0)));
      const slaMins = Math.max(5, Math.min(120, parseInt(b.prep_sla_minutes || 15, 10)));
      const kotWidth = b.kot_printer_width === "58mm" ? "58mm" : "80mm";

      if (action === "restaurant-create") {
        const inserted = await sql`
          INSERT INTO restaurants (
            parent_restaurant_id, name, slug, tagline, gstin, pan, fssai_no,
            address, city, state, state_code, pincode, phone, email, website,
            upi_id, catering_note, logo_data, gst_rate_default, service_charge_pct,
            kot_printer_width, auto_print_kot, prep_sla_minutes,
            qr_self_order_enabled, online_booking_enabled, is_active,
            modified_by, modified_by_name, modified_at
          ) VALUES (
            ${parentId}, ${String(b.name).trim()}, ${slug}, ${b.tagline || null},
            ${b.gstin || null}, ${b.pan || null}, ${b.fssai_no || null},
            ${b.address || null}, ${b.city || null}, ${b.state || null},
            ${b.state_code || null}, ${b.pincode || null}, ${b.phone || null},
            ${b.email || null}, ${b.website || null}, ${b.upi_id || null},
            ${b.catering_note || null}, ${logoData || null}, ${gstDefault}, ${svcPct},
            ${kotWidth}, ${b.auto_print_kot !== false}, ${slaMins},
            ${b.qr_self_order_enabled !== false}, ${b.online_booking_enabled !== false}, true,
            ${user.id}, ${user.username}, NOW()
          )
          RETURNING *
        `;
        await seedDefaultRoleMenusForRestaurant(sql, inserted[0].id);
        return res.status(200).json({
          success: true,
          message: `Restaurant "${inserted[0].name}" created with default role menus.`,
          restaurant: inserted[0]
        });
      }

      if (!editId) return res.status(400).json({ error: "Restaurant ID required" });
      const updated = await sql`
        UPDATE restaurants
        SET parent_restaurant_id = ${parentId},
            name = ${String(b.name).trim()},
            slug = ${slug},
            tagline = ${b.tagline ?? null},
            gstin = ${b.gstin ?? null},
            pan = ${b.pan ?? null},
            fssai_no = ${b.fssai_no ?? null},
            address = ${b.address ?? null},
            city = ${b.city ?? null},
            state = ${b.state ?? null},
            state_code = ${b.state_code ?? null},
            pincode = ${b.pincode ?? null},
            phone = ${b.phone ?? null},
            email = ${b.email ?? null},
            website = ${b.website ?? null},
            upi_id = ${b.upi_id ?? null},
            catering_note = ${b.catering_note ?? null},
            logo_data = CASE WHEN ${logoData !== undefined} THEN ${logoData || null} ELSE logo_data END,
            gst_rate_default = ${gstDefault},
            service_charge_pct = ${svcPct},
            kot_printer_width = ${kotWidth},
            auto_print_kot = ${b.auto_print_kot !== false},
            prep_sla_minutes = ${slaMins},
            qr_self_order_enabled = ${b.qr_self_order_enabled !== false},
            online_booking_enabled = ${b.online_booking_enabled !== false},
            is_active = ${b.is_active !== false},
            modified_by = ${user.id},
            modified_by_name = ${user.username},
            modified_at = NOW()
        WHERE id = ${editId}
        RETURNING *
      `;
      if (!updated.length) return res.status(404).json({ error: "Restaurant not found" });
      return res.status(200).json({ success: true, message: "Restaurant updated.", restaurant: updated[0] });
    }

    if (action === "restaurant-toggle-active") {
      if (!isSuper) return res.status(403).json({ error: "Superadmin required" });
      const id = toSafeInt(req.body?.id);
      const active = Boolean(req.body?.is_active);
      if (!id) return res.status(400).json({ error: "Restaurant ID required" });
      await sql`UPDATE restaurants SET is_active = ${active}, modified_by = ${user.id}, modified_at = NOW() WHERE id = ${id}`;
      return res.status(200).json({ success: true, message: `Restaurant ${active ? "activated" : "deactivated"}` });
    }

    // 3. SYSTEM CONTROLS & THERMAL SETTINGS (per restaurant)
    if (action === "system-settings-get") {
      const restId = toSafeInt(req.query.restaurant_id) || toSafeInt(user.restaurant_id) || 1;
      if (!isSuper && restId !== toSafeInt(user.restaurant_id)) {
        return res.status(403).json({ error: "Access denied" });
      }
      const rows = await sql`
        SELECT id, name, gst_rate_default, service_charge_pct, kot_printer_width,
               auto_print_kot, prep_sla_minutes, qr_self_order_enabled, online_booking_enabled, upi_id
        FROM restaurants WHERE id = ${restId} LIMIT 1
      `;
      return res.status(200).json({ success: true, settings: rows[0] || null });
    }

    if (action === "system-settings-save") {
      if (!isSuper) return res.status(403).json({ error: "Superadmin access required" });
      const b = req.body || {};
      const restId = toSafeInt(b.restaurant_id);
      if (!restId) return res.status(400).json({ error: "Restaurant ID required" });
      await sql`
        UPDATE restaurants
        SET gst_rate_default = ${Number(b.gst_rate_default ?? 5)},
            service_charge_pct = ${Number(b.service_charge_pct ?? 0)},
            kot_printer_width = ${b.kot_printer_width === "58mm" ? "58mm" : "80mm"},
            auto_print_kot = ${b.auto_print_kot !== false},
            prep_sla_minutes = ${Math.max(5, parseInt(b.prep_sla_minutes || 15, 10))},
            qr_self_order_enabled = ${b.qr_self_order_enabled !== false},
            online_booking_enabled = ${b.online_booking_enabled !== false},
            upi_id = ${b.upi_id ?? null},
            modified_by = ${user.id},
            modified_at = NOW()
        WHERE id = ${restId}
      `;
      return res.status(200).json({ success: true, message: "Thermal & Store system toggles saved." });
    }

    // 4. ROLE & USER MENU PERMISSIONS MATRIX (SUPERADMIN CONTROLLED)
    if (action === "menu-categories-list") {
      await ensureMenuCatalogSynced(sql);
      const [cats, menus] = await Promise.all([
        sql`SELECT * FROM menu_categories ORDER BY sort_order ASC, id ASC`,
        sql`SELECT * FROM menus WHERE is_active = true ORDER BY sort_order ASC, id ASC`
      ]);
      const grouped = cats.map((c) => ({
        ...c,
        menus: menus.filter((m) => m.category_id === c.id && !SECURITY_ONLY_MENU_KEYS.includes(m.menu_key) && c.category_key !== "superadmin")
      })).filter((c) => c.menus.length > 0);
      return res.status(200).json({ success: true, categories: grouped });
    }

    if (action === "get-role-menu-mapping") {
      if (!isSuper) return res.status(403).json({ error: "Superadmin access required" });
      const restId = toSafeInt(req.query.restaurant_id || req.query.company_id);
      const roleName = String(req.query.role_name || "storeadmin").toLowerCase().trim();
      if (!restId) return res.status(400).json({ error: "Restaurant ID required" });
      const rows = await sql`
        SELECT menu_key FROM role_menu_mappings
        WHERE restaurant_id = ${restId} AND LOWER(role_name) = ${roleName}
      `;
      return res.status(200).json({ success: true, mapped_keys: rows.map((r) => r.menu_key) });
    }

    if (action === "save-role-menu-mapping") {
      if (!isSuper) return res.status(403).json({ error: "Superadmin access required" });
      const { restaurant_id, company_id, role_name, menu_keys } = req.body || {};
      const restId = toSafeInt(restaurant_id || company_id);
      const roleLower = String(role_name || "").toLowerCase().trim();
      if (!restId || !roleLower || !Array.isArray(menu_keys)) {
        return res.status(400).json({ error: "restaurant_id, role_name, and menu_keys[] are required" });
      }
      if (roleLower === "superadmin") {
        return res.status(400).json({ error: "Superadmin menus cannot be restricted" });
      }

      const safeKeys = menu_keys.filter(
        (k) => typeof k === "string" && !SECURITY_ONLY_MENU_KEYS.includes(k) && !k.startsWith("sa_")
      );
      await sql`
        DELETE FROM role_menu_mappings
        WHERE restaurant_id = ${restId} AND LOWER(role_name) = ${roleLower}
      `;
      if (safeKeys.length > 0) {
        const metaRows = await sql`SELECT menu_key, menu_label, icon FROM menus WHERE menu_key = ANY(${safeKeys})`;
        for (const m of metaRows) {
          await sql`
            INSERT INTO role_menu_mappings (restaurant_id, role_name, menu_key, menu_label, menu_icon)
            VALUES (${restId}, ${roleLower}, ${m.menu_key}, ${m.menu_label}, ${m.icon})
            ON CONFLICT DO NOTHING
          `;
        }
      }
      return res.status(200).json({
        success: true,
        message: `Saved ${safeKeys.length} menu permissions for role "${roleLower}".`
      });
    }

    if (action === "get-user-menu-mapping") {
      if (!isSuper) return res.status(403).json({ error: "Superadmin access required" });
      const userId = toSafeInt(req.query.user_id);
      if (!userId) return res.status(400).json({ error: "user_id required" });
      const uRows = await sql`SELECT id, username, full_name, role, restaurant_id, custom_menus_json FROM users WHERE id = ${userId} LIMIT 1`;
      if (!uRows.length) return res.status(404).json({ error: "User not found" });
      const target = uRows[0];

      let isCustom = false;
      let mappedKeys = [];
      if (target.custom_menus_json && String(target.custom_menus_json).trim() !== "") {
        try {
          const arr = JSON.parse(target.custom_menus_json);
          if (Array.isArray(arr)) {
            isCustom = true;
            mappedKeys = arr;
          }
        } catch (_) {}
      }
      if (!isCustom && target.restaurant_id) {
        const rRows = await sql`
          SELECT menu_key FROM role_menu_mappings
          WHERE restaurant_id = ${target.restaurant_id} AND LOWER(role_name) = ${String(target.role || "").toLowerCase()}
        `;
        mappedKeys = rRows.map((r) => r.menu_key);
      }

      return res.status(200).json({ success: true, user: target, is_custom: isCustom, mapped_keys: mappedKeys });
    }

    if (action === "save-user-menu-mapping") {
      if (!isSuper) return res.status(403).json({ error: "Superadmin access required" });
      const { user_id, menu_keys } = req.body || {};
      const uid = toSafeInt(user_id);
      if (!uid || !Array.isArray(menu_keys)) {
        return res.status(400).json({ error: "user_id and menu_keys[] required" });
      }
      const safeKeys = menu_keys.filter((k) => typeof k === "string" && !SECURITY_ONLY_MENU_KEYS.includes(k) && !k.startsWith("sa_"));
      await sql`UPDATE users SET custom_menus_json = ${JSON.stringify(safeKeys)} WHERE id = ${uid}`;
      return res.status(200).json({ success: true, message: `Custom menu override (${safeKeys.length} items) saved for user.` });
    }

    if (action === "reset-user-menu-mapping") {
      if (!isSuper) return res.status(403).json({ error: "Superadmin access required" });
      const uid = toSafeInt(req.body?.user_id || req.query?.user_id);
      if (!uid) return res.status(400).json({ error: "user_id required" });
      await sql`UPDATE users SET custom_menus_json = NULL WHERE id = ${uid}`;
      return res.status(200).json({ success: true, message: "User reverted to role default menus." });
    }

    // 5. USER ACCOUNTS CRUD
    if (action === "users-list") {
      if (!isSuper) return res.status(403).json({ error: "Superadmin access required" });
      const restFilter = toSafeInt(req.query.restaurant_id || req.query.company_id);
      const users = restFilter
        ? await sql`
            SELECT u.id, u.username, u.full_name, u.email, u.phone, u.role, u.restaurant_id,
                   u.custom_menus_json, u.is_active, u.last_login_at, u.created_at,
                   r.name AS restaurant_name
            FROM users u
            LEFT JOIN restaurants r ON u.restaurant_id = r.id
            WHERE u.restaurant_id = ${restFilter}
            ORDER BY u.id ASC
          `
        : await sql`
            SELECT u.id, u.username, u.full_name, u.email, u.phone, u.role, u.restaurant_id,
                   u.custom_menus_json, u.is_active, u.last_login_at, u.created_at,
                   r.name AS restaurant_name
            FROM users u
            LEFT JOIN restaurants r ON u.restaurant_id = r.id
            ORDER BY u.id ASC
          `;
      return res.status(200).json({ success: true, users });
    }

    if (action === "user-create") {
      if (!isSuper) return res.status(403).json({ error: "Superadmin access required" });
      const b = req.body || {};
      if (!b.username || !b.password || String(b.password).length < 6) {
        return res.status(400).json({ error: "Username and password (min 6 chars) required" });
      }
      const role = String(b.role || "waiter").toLowerCase().trim();
      const restId = role === "superadmin" ? null : toSafeInt(b.restaurant_id || b.company_id);
      if (role !== "superadmin" && !restId) {
        return res.status(400).json({ error: "Please assign a restaurant for non-superadmin users" });
      }
      const inserted = await sql`
        INSERT INTO users (restaurant_id, username, full_name, password_hash, email, phone, role, is_active)
        VALUES (
          ${restId}, ${String(b.username).trim()}, ${String(b.full_name || b.username).trim()},
          ${hashPassword(b.password)}, ${b.email || null}, ${b.phone || null}, ${role}, true
        )
        RETURNING id, username, full_name, email, phone, role, restaurant_id, is_active
      `;
      return res.status(200).json({ success: true, message: "User created", user: inserted[0] });
    }

    if (action === "user-update") {
      if (!isSuper) return res.status(403).json({ error: "Superadmin access required" });
      const b = req.body || {};
      const uid = toSafeInt(b.id);
      if (!uid) return res.status(400).json({ error: "User ID required" });
      const role = String(b.role || "waiter").toLowerCase().trim();
      const restId = role === "superadmin" ? null : toSafeInt(b.restaurant_id || b.company_id);
      await sql`
        UPDATE users
        SET full_name = ${b.full_name || null},
            email = ${b.email || null},
            phone = ${b.phone || null},
            role = ${role},
            restaurant_id = ${restId}
        WHERE id = ${uid}
      `;
      return res.status(200).json({ success: true, message: "User updated" });
    }

    if (action === "user-toggle-active") {
      if (!isSuper) return res.status(403).json({ error: "Superadmin access required" });
      const uid = toSafeInt(req.body?.id);
      const active = Boolean(req.body?.is_active);
      if (!uid || uid === user.id) return res.status(400).json({ error: "Cannot deactivate yourself" });
      await sql`UPDATE users SET is_active = ${active} WHERE id = ${uid}`;
      if (!active) await revokeUserSessions(sql, uid, { bumpVersion: true });
      return res.status(200).json({ success: true, message: `User ${active ? "enabled" : "disabled"}` });
    }

    if (action === "user-reset-password") {
      if (!isSuper) return res.status(403).json({ error: "Superadmin access required" });
      const uid = toSafeInt(req.body?.id);
      const pw = req.body?.new_password;
      if (!uid || !pw || String(pw).length < 6) {
        return res.status(400).json({ error: "User ID and password (min 6 chars) required" });
      }
      await sql`UPDATE users SET password_hash = ${hashPassword(pw)} WHERE id = ${uid}`;
      await revokeUserSessions(sql, uid, { bumpVersion: true });
      return res.status(200).json({ success: true, message: "Password reset and active sessions revoked" });
    }

    if (action === "user-delete") {
      if (!isSuper) return res.status(403).json({ error: "Superadmin access required" });
      const uid = toSafeInt(req.body?.id || req.query?.id);
      if (!uid || uid === user.id) return res.status(400).json({ error: "Cannot delete active self" });
      await sql`DELETE FROM users WHERE id = ${uid}`;
      return res.status(200).json({ success: true, message: "User deleted" });
    }

    return res.status(400).json({ error: `Unknown super action: ${action}` });
  } catch (err) {
    console.error("Super API error:", err);
    const reason = String(err?.message || "Unknown error")
      .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "[REDACTED_DATABASE_URL]");
    return res.status(500).json({
      ...safeErrorPayload("Superadmin operation failed", err),
      reason,
      code: err?.code || undefined
    });
  }
});
