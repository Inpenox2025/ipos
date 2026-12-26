const { getSQL } = require("../shared/db");
const { extractAuthToken, verifySessionToken } = require("../shared/authSession");
const { toSafeInt, toSafeDateStr, generateRandomToken, canAccessRestaurant, resolveTargetRestaurantId, isSuperadminUser, safeErrorPayload } = require("../shared/sqlSafety");
const { withRequestMonitor } = require("../shared/securityMonitor");
const { MODULE_AUDIT_TABLES, ensureAuditColumnsForTables } = require("../shared/auditTrail");
const { safeEmitNotification } = require("../shared/notificationCenter");

module.exports = withRequestMonitor("tables", async function handler(req, res) {
  if (req.method === "OPTIONS") return res.status(200).end();
  const sql = getSQL();
  const action = String(req.query.action || req.body?.action || "floor-map").toLowerCase();

  try {
    // ═══════════════ PUBLIC TABLE BOOKING ENDPOINTS ═══════════════
    if (action === "public-booking-info") {
      const restParam = req.query.r || req.query.slug || req.query.restaurant_id;
      const restaurants = await sql`
        SELECT id, name, slug, city, address, phone, online_booking_enabled
        FROM restaurants
        WHERE is_active = true AND online_booking_enabled = true
        ORDER BY id ASC
      `;
      let target = restaurants[0] || null;
      if (restParam && restaurants.length > 0) {
        const asInt = toSafeInt(restParam);
        target =
          restaurants.find((r) => (asInt && r.id === asInt) || r.slug === String(restParam).trim().toLowerCase()) ||
          target;
      }
      const floors = target
        ? await sql`
            SELECT f.id, f.name, f.description,
                   COUNT(dt.id)::int AS total_tables,
                   COALESCE(SUM(dt.capacity), 0)::int AS total_seats
            FROM floors f
            LEFT JOIN dining_tables dt ON dt.floor_id = f.id AND dt.is_active = true
            WHERE f.restaurant_id = ${target.id} AND f.is_active = true
            GROUP BY f.id
            ORDER BY f.sort_order ASC, f.id ASC
          `
        : [];
      return res.status(200).json({ success: true, restaurant: target, restaurants, floors });
    }

    if (action === "public-book-table") {
      if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
      const b = req.body || {};
      const restId = toSafeInt(b.restaurant_id, 1);
      const name = String(b.customer_name || "").trim();
      const phone = String(b.customer_phone || "").trim();
      const bDate = toSafeDateStr(b.booking_date);
      const bTime = String(b.booking_time || "").trim().slice(0, 20);
      const partySize = Math.max(1, Math.min(50, toSafeInt(b.party_size, 2)));

      if (!name || !phone || !bDate || !bTime) {
        return res.status(400).json({ error: "Name, phone, booking date, and time are required." });
      }
      const restRows = await sql`SELECT id, name, online_booking_enabled FROM restaurants WHERE id = ${restId} AND is_active = true LIMIT 1`;
      if (!restRows.length || restRows[0].online_booking_enabled === false) {
        return res.status(400).json({ error: "Online table booking is currently unavailable for this restaurant." });
      }

      const bookingCode = `BK-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;
      const inserted = await sql`
        INSERT INTO table_bookings (
          restaurant_id, booking_code, floor_id, customer_name, customer_phone,
          customer_email, party_size, booking_date, booking_time, occasion,
          special_requests, status, source
        ) VALUES (
          ${restId}, ${bookingCode}, ${toSafeInt(b.floor_id)}, ${name.slice(0, 140)}, ${phone.slice(0, 25)},
          ${b.customer_email ? String(b.customer_email).trim().slice(0, 140) : null},
          ${partySize}, ${bDate}, ${bTime}, ${b.occasion ? String(b.occasion).trim().slice(0, 70) : null},
          ${b.special_requests ? String(b.special_requests).trim().slice(0, 400) : null},
          'confirmed', 'website'
        )
        RETURNING *
      `;

      await safeEmitNotification(sql, {
        restaurantId: restId,
        priority: "high",
        module: "floors",
        category: "table_booking",
        icon: "📅",
        title: `New Table Booking ${bookingCode} (${partySize} Guests)`,
        message: `${name} (${phone}) booked for ${bDate} at ${bTime}.`,
        targetRoute: "tbl_bookings",
        referenceType: "table_bookings",
        referenceId: inserted[0].id
      });

      return res.status(200).json({
        success: true,
        message: `Table reservation confirmed! Your booking code is ${bookingCode}.`,
        booking: inserted[0],
        restaurant_name: restRows[0].name
      });
    }

    if (action === "public-booking-lookup") {
      const code = String(req.query.booking_code || "").trim().toUpperCase();
      const phone = String(req.query.phone || "").trim();
      if (!code && !phone) return res.status(400).json({ error: "Booking code or phone required" });
      const rows = await sql`
        SELECT tb.booking_code, tb.customer_name, tb.party_size, tb.booking_date, tb.booking_time,
               tb.status, tb.occasion, f.name AS floor_name, r.name AS restaurant_name, dt.table_code
        FROM table_bookings tb
        LEFT JOIN floors f ON tb.floor_id = f.id
        LEFT JOIN dining_tables dt ON tb.table_id = dt.id
        LEFT JOIN restaurants r ON tb.restaurant_id = r.id
        WHERE (${!code} OR UPPER(tb.booking_code) = ${code})
          AND (${!phone} OR tb.customer_phone = ${phone})
        ORDER BY tb.id DESC LIMIT 5
      `;
      return res.status(200).json({ success: true, bookings: rows });
    }

    // ═══════════════ AUTHENTICATED TABLE & FLOOR ROUTES ═══════════════
    if (!extractAuthToken(req)) return res.status(401).json({ error: "Unauthorized. Please login." });
    const user = await verifySessionToken(req, sql);
    if (!user) return res.status(401).json({ error: "Unauthorized. Please login." });
    await ensureAuditColumnsForTables(sql, "tables", MODULE_AUDIT_TABLES.tables);

    const isSuper = isSuperadminUser(user);
    const restId = resolveTargetRestaurantId(req, user, isSuper ? null : toSafeInt(user.restaurant_id));
    const targetRest = restId || 1;

    if (action === "floor-map") {
      if (!isSuper && !(await canAccessRestaurant(sql, user, targetRest))) {
        return res.status(403).json({ error: "Access denied" });
      }
      const [floors, tables, openOrders, todayBookings] = await Promise.all([
        restId
          ? sql`SELECT * FROM floors WHERE restaurant_id = ${restId} AND is_active = true ORDER BY sort_order ASC, id ASC`
          : sql`SELECT f.*, r.name AS restaurant_name FROM floors f LEFT JOIN restaurants r ON f.restaurant_id = r.id WHERE f.is_active = true ORDER BY f.restaurant_id ASC, f.sort_order ASC, f.id ASC`,
        restId
          ? sql`
              SELECT dt.*, f.name AS floor_name, r.name AS restaurant_name, r.slug AS restaurant_slug
              FROM dining_tables dt
              LEFT JOIN floors f ON dt.floor_id = f.id
              LEFT JOIN restaurants r ON dt.restaurant_id = r.id
              WHERE dt.restaurant_id = ${restId} AND dt.is_active = true
              ORDER BY f.sort_order ASC, dt.table_code ASC, dt.id ASC
            `
          : sql`
              SELECT dt.*, f.name AS floor_name, r.name AS restaurant_name, r.slug AS restaurant_slug
              FROM dining_tables dt
              LEFT JOIN floors f ON dt.floor_id = f.id
              LEFT JOIN restaurants r ON dt.restaurant_id = r.id
              WHERE dt.is_active = true
              ORDER BY dt.restaurant_id ASC, f.sort_order ASC, dt.table_code ASC, dt.id ASC
            `,
        restId
          ? sql`
              SELECT o.id, o.order_number, o.table_id, o.source, o.review_status, o.status,
                     o.grand_total, o.waiter_name, o.customer_name, o.created_at,
                     (SELECT COUNT(*)::int FROM order_items oi WHERE oi.order_id = o.id AND oi.review_state != 'rejected') AS items_count,
                     (SELECT COUNT(*)::int FROM order_items oi WHERE oi.order_id = o.id AND oi.sent_to_kot = false AND oi.review_state != 'rejected') AS unkot_count
              FROM orders o
              WHERE o.restaurant_id = ${restId} AND o.status = 'open'
            `
          : sql`
              SELECT o.id, o.order_number, o.table_id, o.source, o.review_status, o.status,
                     o.grand_total, o.waiter_name, o.customer_name, o.created_at,
                     (SELECT COUNT(*)::int FROM order_items oi WHERE oi.order_id = o.id AND oi.review_state != 'rejected') AS items_count,
                     (SELECT COUNT(*)::int FROM order_items oi WHERE oi.order_id = o.id AND oi.sent_to_kot = false AND oi.review_state != 'rejected') AS unkot_count
              FROM orders o
              WHERE o.status = 'open'
            `,
        sql`
          SELECT * FROM table_bookings
          WHERE (${!restId} OR restaurant_id = ${restId})
            AND booking_date = CURRENT_DATE
            AND status IN ('confirmed', 'seated')
          ORDER BY booking_time ASC
        `
      ]);

      const orderByTable = new Map();
      for (const o of openOrders) {
        if (o.table_id) orderByTable.set(o.table_id, o);
      }
      const bookingByTable = new Map();
      for (const bk of todayBookings) {
        if (bk.table_id && !bookingByTable.has(bk.table_id)) bookingByTable.set(bk.table_id, bk);
      }

      const enrichedTables = tables.map((t) => {
        const activeOrder = orderByTable.get(t.id) || null;
        const activeBooking = bookingByTable.get(t.id) || null;
        return {
          ...t,
          active_order: activeOrder,
          active_booking: activeBooking
        };
      });

      return res.status(200).json({
        success: true,
        floors,
        tables: enrichedTables,
        upcoming_bookings: todayBookings
      });
    }

    if (action === "floors-list") {
      const rows = restId
        ? await sql`SELECT f.*, r.name AS restaurant_name FROM floors f LEFT JOIN restaurants r ON f.restaurant_id = r.id WHERE f.restaurant_id = ${restId} AND f.is_active = true ORDER BY f.sort_order ASC, f.id ASC`
        : await sql`SELECT f.*, r.name AS restaurant_name FROM floors f LEFT JOIN restaurants r ON f.restaurant_id = r.id WHERE f.is_active = true ORDER BY f.restaurant_id ASC, f.sort_order ASC, f.id ASC`;
      return res.status(200).json({ success: true, floors: rows });
    }

    if (action === "floor-save") {
      const b = req.body || {};
      const rId = isSuper ? (toSafeInt(b.restaurant_id) || targetRest) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, rId))) return res.status(403).json({ error: "Access denied" });
      if (!b.name || !String(b.name).trim()) return res.status(400).json({ error: "Floor name required" });
      const id = toSafeInt(b.id);
      if (id) {
        const rows = await sql`
          UPDATE floors SET name = ${String(b.name).trim()}, description = ${b.description || null},
          sort_order = ${toSafeInt(b.sort_order, 0)}, modified_by = ${user.id}, modified_at = NOW()
          WHERE id = ${id} AND restaurant_id = ${rId} RETURNING *
        `;
        return res.status(200).json({ success: true, floor: rows[0], message: "Floor updated" });
      }
      const rows = await sql`
        INSERT INTO floors (restaurant_id, name, description, sort_order, modified_by, modified_at)
        VALUES (${rId}, ${String(b.name).trim()}, ${b.description || null}, ${toSafeInt(b.sort_order, 1)}, ${user.id}, NOW())
        RETURNING *
      `;
      return res.status(200).json({ success: true, floor: rows[0], message: "Floor created" });
    }

    if (action === "floor-delete") {
      const id = toSafeInt(req.body?.id || req.query?.id);
      if (!id) return res.status(400).json({ error: "Floor ID required" });
      const rows = await sql`SELECT restaurant_id FROM floors WHERE id = ${id} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "Floor not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });
      await sql`UPDATE floors SET is_active = false WHERE id = ${id}`;
      await sql`UPDATE dining_tables SET is_active = false WHERE floor_id = ${id}`;
      return res.status(200).json({ success: true, message: "Floor deleted" });
    }

    if (action === "tables-list") {
      const rows = restId
        ? await sql`
            SELECT dt.*, f.name AS floor_name, r.name AS restaurant_name, r.slug AS restaurant_slug
            FROM dining_tables dt
            LEFT JOIN floors f ON dt.floor_id = f.id
            LEFT JOIN restaurants r ON dt.restaurant_id = r.id
            WHERE dt.restaurant_id = ${restId} AND dt.is_active = true
            ORDER BY f.sort_order ASC, dt.table_code ASC
          `
        : await sql`
            SELECT dt.*, f.name AS floor_name, r.name AS restaurant_name, r.slug AS restaurant_slug
            FROM dining_tables dt
            LEFT JOIN floors f ON dt.floor_id = f.id
            LEFT JOIN restaurants r ON dt.restaurant_id = r.id
            WHERE dt.is_active = true
            ORDER BY dt.restaurant_id ASC, f.sort_order ASC, dt.table_code ASC
          `;
      return res.status(200).json({ success: true, tables: rows });
    }

    if (action === "table-save") {
      const b = req.body || {};
      const rId = isSuper ? (toSafeInt(b.restaurant_id) || targetRest) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, rId))) return res.status(403).json({ error: "Access denied" });
      if (!b.table_code || !b.floor_id) return res.status(400).json({ error: "Table code and floor are required" });

      const id = toSafeInt(b.id);
      const cap = Math.max(1, Math.min(40, toSafeInt(b.capacity, 4)));
      const shape = ["square", "round", "rectangle"].includes(String(b.shape || "").toLowerCase()) ? String(b.shape).toLowerCase() : "square";

      if (id) {
        const rows = await sql`
          UPDATE dining_tables
          SET floor_id = ${toSafeInt(b.floor_id)}, table_code = ${String(b.table_code).trim()},
              table_name = ${b.table_name ? String(b.table_name).trim() : String(b.table_code).trim()},
              capacity = ${cap}, shape = ${shape}, modified_by = ${user.id}, modified_at = NOW()
          WHERE id = ${id} AND restaurant_id = ${rId} RETURNING *
        `;
        return res.status(200).json({ success: true, table: rows[0], message: "Table updated" });
      }

      const qrToken = generateRandomToken(12);
      const rows = await sql`
        INSERT INTO dining_tables (
          restaurant_id, floor_id, table_code, table_name, capacity, shape, status, qr_token, modified_by, modified_at
        ) VALUES (
          ${rId}, ${toSafeInt(b.floor_id)}, ${String(b.table_code).trim()},
          ${b.table_name ? String(b.table_name).trim() : String(b.table_code).trim()},
          ${cap}, ${shape}, 'available', ${qrToken}, ${user.id}, NOW()
        ) RETURNING *
      `;
      return res.status(200).json({ success: true, table: rows[0], message: "Table created with QR code" });
    }

    if (action === "table-delete") {
      const id = toSafeInt(req.body?.id || req.query?.id);
      if (!id) return res.status(400).json({ error: "Table ID required" });
      const rows = await sql`SELECT restaurant_id, status FROM dining_tables WHERE id = ${id} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "Table not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });
      if (rows[0].status === "occupied") return res.status(400).json({ error: "Cannot delete an occupied table. Settle or free it first." });
      await sql`UPDATE dining_tables SET is_active = false WHERE id = ${id}`;
      return res.status(200).json({ success: true, message: "Table deleted" });
    }

    if (action === "qr-regenerate") {
      const id = toSafeInt(req.body?.id);
      if (!id) return res.status(400).json({ error: "Table ID required" });
      const rows = await sql`SELECT restaurant_id FROM dining_tables WHERE id = ${id} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "Table not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });
      const nextToken = generateRandomToken(12);
      const updated = await sql`UPDATE dining_tables SET qr_token = ${nextToken}, modified_by = ${user.id}, modified_at = NOW() WHERE id = ${id} RETURNING *`;
      return res.status(200).json({ success: true, table: updated[0], message: "QR code regenerated" });
    }

    if (action === "table-occupy") {
      const id = toSafeInt(req.body?.id);
      if (!id) return res.status(400).json({ error: "Table ID required" });
      const rows = await sql`SELECT * FROM dining_tables WHERE id = ${id} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "Table not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });
      await sql`
        UPDATE dining_tables
        SET status = 'occupied', occupied_since = COALESCE(occupied_since, NOW()),
            assigned_waiter_id = ${toSafeInt(req.body?.waiter_id, user.id)},
            modified_by = ${user.id}, modified_at = NOW()
        WHERE id = ${id}
      `;
      return res.status(200).json({ success: true, message: `Table ${rows[0].table_code} marked occupied` });
    }

    if (action === "table-free") {
      const id = toSafeInt(req.body?.id);
      if (!id) return res.status(400).json({ error: "Table ID required" });
      const rows = await sql`SELECT * FROM dining_tables WHERE id = ${id} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "Table not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });

      if (rows[0].current_order_id) {
        const openOrd = await sql`SELECT id, grand_total FROM orders WHERE id = ${rows[0].current_order_id} AND status = 'open' LIMIT 1`;
        if (openOrd.length > 0 && Number(openOrd[0].grand_total || 0) > 0 && !req.body?.force) {
          return res.status(400).json({ error: "Table has an unpaid open order. Settle bill in POS first." });
        }
      }
      await sql`
        UPDATE dining_tables
        SET status = 'available', current_order_id = NULL, assigned_waiter_id = NULL, occupied_since = NULL,
            modified_by = ${user.id}, modified_at = NOW()
        WHERE id = ${id}
      `;
      return res.status(200).json({ success: true, message: `Table ${rows[0].table_code} is now Available` });
    }

    // BOOKINGS MANAGEMENT
    if (action === "bookings-list") {
      const dateFilter = toSafeDateStr(req.query.date);
      const statusFilter = String(req.query.status || "").trim().toLowerCase();
      const rows = await sql`
        SELECT tb.*, f.name AS floor_name, dt.table_code, r.name AS restaurant_name
        FROM table_bookings tb
        LEFT JOIN floors f ON tb.floor_id = f.id
        LEFT JOIN dining_tables dt ON tb.table_id = dt.id
        LEFT JOIN restaurants r ON tb.restaurant_id = r.id
        WHERE (${!restId} OR tb.restaurant_id = ${restId})
          AND (${!dateFilter} OR tb.booking_date = ${dateFilter})
          AND (${!statusFilter || statusFilter === "all"} OR tb.status = ${statusFilter})
        ORDER BY tb.booking_date DESC, tb.booking_time ASC, tb.id DESC
        LIMIT 150
      `;
      return res.status(200).json({ success: true, bookings: rows });
    }

    if (action === "booking-update-status") {
      const b = req.body || {};
      const id = toSafeInt(b.id);
      const status = String(b.status || "").toLowerCase();
      const tableId = toSafeInt(b.table_id);
      if (!id || !["confirmed", "seated", "completed", "cancelled", "no_show"].includes(status)) {
        return res.status(400).json({ error: "Valid booking ID and status required" });
      }
      const bkRows = await sql`SELECT * FROM table_bookings WHERE id = ${id} LIMIT 1`;
      if (!bkRows.length) return res.status(404).json({ error: "Booking not found" });
      if (!(await canAccessRestaurant(sql, user, bkRows[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });

      await sql`
        UPDATE table_bookings
        SET status = ${status},
            table_id = COALESCE(${tableId}, table_id),
            modified_by = ${user.id}, modified_at = NOW()
        WHERE id = ${id}
      `;

      // When seated at a table, mark table occupied!
      const assignedTable = tableId || bkRows[0].table_id;
      if (status === "seated" && assignedTable) {
        await sql`
          UPDATE dining_tables
          SET status = 'occupied', occupied_since = COALESCE(occupied_since, NOW()), assigned_waiter_id = ${user.id}
          WHERE id = ${assignedTable}
        `;
      } else if (status === "confirmed" && assignedTable) {
        await sql`
          UPDATE dining_tables SET status = 'reserved'
          WHERE id = ${assignedTable} AND status = 'available'
        `;
      } else if ((status === "cancelled" || status === "completed") && assignedTable) {
        await sql`
          UPDATE dining_tables SET status = 'available'
          WHERE id = ${assignedTable} AND status = 'reserved' AND current_order_id IS NULL
        `;
      }

      return res.status(200).json({ success: true, message: `Booking marked ${status}` });
    }

    if (action === "booking-save") {
      const b = req.body || {};
      const id = toSafeInt(b.id);
      const rId = isSuper ? (toSafeInt(b.restaurant_id) || targetRest) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, rId))) return res.status(403).json({ error: "Access denied" });
      if (!b.customer_name || !b.customer_phone) {
        return res.status(400).json({ error: "Guest name and phone are required" });
      }
      const status = ["confirmed", "seated", "completed", "cancelled", "no_show"].includes(String(b.status || "").toLowerCase())
        ? String(b.status).toLowerCase()
        : "confirmed";
      const floorId = toSafeInt(b.floor_id);
      const tableId = toSafeInt(b.table_id);
      const bkDate = toSafeDateStr(b.booking_date, new Date().toISOString().slice(0, 10));
      const bkTime = String(b.booking_time || "07:30 PM").trim().slice(0, 25);
      const party = Math.max(1, Math.min(40, toSafeInt(b.party_size, 4)));

      if (id) {
        const cur = await sql`SELECT restaurant_id FROM table_bookings WHERE id = ${id} LIMIT 1`;
        if (!cur.length) return res.status(404).json({ error: "Booking not found" });
        if (!(await canAccessRestaurant(sql, user, cur[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });
        const rows = await sql`
          UPDATE table_bookings
          SET floor_id = ${floorId},
              table_id = ${tableId},
              customer_name = ${String(b.customer_name).trim()},
              customer_phone = ${String(b.customer_phone).trim()},
              customer_email = ${b.customer_email || null},
              booking_date = ${bkDate},
              booking_time = ${bkTime},
              party_size = ${party},
              occasion = ${b.occasion || null},
              special_requests = ${b.special_requests || null},
              status = ${status},
              modified_by = ${user.id},
              modified_at = NOW()
          WHERE id = ${id}
          RETURNING *
        `;
        return res.status(200).json({ success: true, booking: rows[0], message: "Booking updated" });
      }

      const bkCode = `BK-${generateRandomToken(3).toUpperCase()}`;
      const rows = await sql`
        INSERT INTO table_bookings (
          restaurant_id, floor_id, table_id, booking_code, customer_name, customer_phone,
          customer_email, booking_date, booking_time, party_size, occasion, special_requests, status,
          modified_by, modified_at
        ) VALUES (
          ${rId}, ${floorId}, ${tableId}, ${bkCode}, ${String(b.customer_name).trim()}, ${String(b.customer_phone).trim()},
          ${b.customer_email || null}, ${bkDate}, ${bkTime}, ${party}, ${b.occasion || null}, ${b.special_requests || null}, ${status},
          ${user.id}, NOW()
        ) RETURNING *
      `;
      return res.status(200).json({ success: true, booking: rows[0], message: `Booking ${bkCode} created` });
    }

    return res.status(400).json({ error: `Unknown tables action: ${action}` });
  } catch (err) {
    console.error("Tables API error:", err);
    return res.status(500).json(safeErrorPayload("Tables operation failed", err));
  }
});
