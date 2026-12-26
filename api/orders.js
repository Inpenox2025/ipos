const { getSQL } = require("../shared/db");
const { extractAuthToken, verifySessionToken } = require("../shared/authSession");
const { parsePaginationParams, buildPaginationMeta } = require("../shared/pagination");
const { toSafeInt, generateRandomToken, canAccessRestaurant, resolveTargetRestaurantId, isSuperadminUser, safeErrorPayload } = require("../shared/sqlSafety");
const { withRequestMonitor } = require("../shared/securityMonitor");
const { MODULE_AUDIT_TABLES, ensureAuditColumnsForTables, formatActorDisplayName } = require("../shared/auditTrail");
const { safeEmitNotification } = require("../shared/notificationCenter");

async function nextSequence(sql, restaurantId, docType, prefix) {
  const rows = await sql`
    INSERT INTO document_sequences (restaurant_id, document_type, prefix, current_number)
    VALUES (${restaurantId}, ${docType}, ${prefix}, 1)
    ON CONFLICT (restaurant_id, document_type) DO UPDATE
      SET current_number = document_sequences.current_number + 1
    RETURNING current_number
  `;
  const num = rows[0]?.current_number || 1;
  return `${prefix}${String(num).padStart(4, "0")}`;
}

async function recalculateOrderTotals(sql, orderId, serviceChargePct = 0) {
  const items = await sql`
    SELECT line_total, gst_rate
    FROM order_items
    WHERE order_id = ${orderId} AND review_state != 'rejected'
  `;
  let subtotal = 0;
  let taxAmt = 0;
  for (const it of items) {
    const line = Number(it.line_total || 0);
    const rate = Number(it.gst_rate || 5);
    subtotal += line;
    taxAmt += (line * rate) / 100;
  }
  subtotal = Math.round(subtotal * 100) / 100;
  taxAmt = Math.round(taxAmt * 100) / 100;
  const svcCharge = Math.round(((subtotal * Number(serviceChargePct || 0)) / 100) * 100) / 100;
  const grandTotal = Math.round((subtotal + taxAmt + svcCharge) * 100) / 100;

  await sql`
    UPDATE orders
    SET subtotal = ${subtotal}, tax_amount = ${taxAmt}, service_charge = ${svcCharge}, grand_total = ${grandTotal}
    WHERE id = ${orderId}
  `;
  return { subtotal, taxAmt, svcCharge, grandTotal };
}

module.exports = withRequestMonitor("orders", async function handler(req, res) {
  if (req.method === "OPTIONS") return res.status(200).end();
  const sql = getSQL();
  const action = String(req.query.action || req.body?.action || "list").toLowerCase();

  try {
    // ═══════════════ PUBLIC SHOWCASE & QR MENU ENDPOINTS ═══════════════
    if (action === "public-showcase" || action === "public-menu") {
      const restParam = req.query.r || req.query.slug || req.query.restaurant_id;
      const tableParam = toSafeInt(req.query.t || req.query.table_id);
      const qrToken = String(req.query.code || req.query.token || "").trim();

      const allRestaurants = await sql`
        SELECT id, name, slug, tagline, address, city, state, phone, email, website,
               upi_id, catering_note, gst_rate_default, prep_sla_minutes,
               qr_self_order_enabled, online_booking_enabled,
               (logo_data IS NOT NULL AND LENGTH(logo_data) > 0) AS has_logo
        FROM restaurants
        WHERE is_active = true
        ORDER BY id ASC
      `;
      if (!allRestaurants.length) {
        return res.status(200).json({ success: true, restaurant: null, restaurants: [], categories: [], items: [] });
      }

      let rest = allRestaurants[0];
      if (restParam) {
        const asInt = toSafeInt(restParam);
        const found = allRestaurants.find(
          (r) => (asInt && r.id === asInt) || String(r.slug).toLowerCase() === String(restParam).trim().toLowerCase()
        );
        if (found) rest = found;
      }

      let tableInfo = null;
      let activeTableOrder = null;
      if (tableParam) {
        const tRows = await sql`
          SELECT dt.id, dt.restaurant_id, dt.floor_id, dt.table_code, dt.table_name, dt.capacity, dt.status, dt.qr_token,
                 dt.current_order_id, f.name AS floor_name
          FROM dining_tables dt
          LEFT JOIN floors f ON dt.floor_id = f.id
          WHERE dt.id = ${tableParam} AND dt.is_active = true
          LIMIT 1
        `;
        if (tRows.length > 0 && (!qrToken || tRows[0].qr_token === qrToken)) {
          rest = allRestaurants.find((r) => r.id === tRows[0].restaurant_id) || rest;
          tableInfo = {
            id: tRows[0].id,
            table_code: tRows[0].table_code,
            table_name: tRows[0].table_name,
            floor_name: tRows[0].floor_name,
            capacity: tRows[0].capacity,
            status: tRows[0].status,
            token_verified: Boolean(qrToken && tRows[0].qr_token === qrToken)
          };
          if (tRows[0].current_order_id) {
            const oRows = await sql`
              SELECT id, order_number, tracking_token, status, review_status, subtotal, tax_amount, grand_total, created_at
              FROM orders WHERE id = ${tRows[0].current_order_id} AND status = 'open' LIMIT 1
            `;
            if (oRows.length) {
              const oItems = await sql`
                SELECT id, item_name, food_type, variant, quantity, unit_price, line_total, review_state, sent_to_kot
                FROM order_items WHERE order_id = ${oRows[0].id} AND review_state != 'rejected'
                ORDER BY id ASC
              `;
              const kots = await sql`
                SELECT kot_number, round_no, status, created_at FROM kot_tickets WHERE order_id = ${oRows[0].id} ORDER BY id DESC
              `;
              activeTableOrder = { ...oRows[0], items: oItems, kots };
            }
          }
        }
      }

      const [categories, items] = await Promise.all([
        sql`
          SELECT id, name, icon, food_type, sort_order
          FROM dish_categories
          WHERE restaurant_id = ${rest.id} AND is_active = true
          ORDER BY sort_order ASC, id ASC
        `,
        sql`
          SELECT mi.id, mi.category_id, mi.sku, mi.name, mi.description, mi.food_type, mi.spice_level,
                 mi.price, mi.half_price, mi.gst_rate, mi.prep_time_mins, mi.is_available,
                 mi.is_featured, mi.show_on_landing, mi.has_image, mi.sort_order,
                 dc.name AS category_name
          FROM menu_items mi
          LEFT JOIN dish_categories dc ON mi.category_id = dc.id
          WHERE mi.restaurant_id = ${rest.id} AND mi.is_active = true
            AND (${action === "public-menu"} OR mi.show_on_landing = true)
          ORDER BY dc.sort_order ASC NULLS LAST, mi.sort_order ASC, mi.id ASC
        `
      ]);

      const mappedItems = items.map((it) => ({
        ...it,
        image_url: it.has_image ? `/api/inventory?action=dish-image&id=${it.id}&size=thumb` : null,
        full_image_url: it.has_image ? `/api/inventory?action=dish-image&id=${it.id}&size=full` : null
      }));

      return res.status(200).json({
        success: true,
        restaurant: {
          ...rest,
          logo_url: rest.has_logo ? `/api/super?action=restaurant-logo&id=${rest.id}` : null
        },
        restaurants: allRestaurants,
        table: tableInfo,
        active_order: activeTableOrder,
        categories,
        items: mappedItems
      });
    }

    if (action === "public-qr-order") {
      if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
      const b = req.body || {};
      const tableId = toSafeInt(b.table_id);
      const qrToken = String(b.qr_token || b.code || "").trim();
      const rawItems = Array.isArray(b.items) ? b.items : [];

      if (!tableId || !qrToken) {
        return res.status(400).json({ error: "Valid table QR code is required to place a table order." });
      }
      if (rawItems.length === 0) {
        return res.status(400).json({ error: "Please add at least one dish to your order." });
      }

      const tblRows = await sql`
        SELECT dt.*, f.name AS floor_name, r.qr_self_order_enabled, r.service_charge_pct
        FROM dining_tables dt
        LEFT JOIN floors f ON dt.floor_id = f.id
        JOIN restaurants r ON dt.restaurant_id = r.id
        WHERE dt.id = ${tableId} AND dt.is_active = true
        LIMIT 1
      `;
      if (!tblRows.length || tblRows[0].qr_token !== qrToken) {
        return res.status(403).json({ error: "Invalid or expired table QR code. Please rescan the QR on your table." });
      }
      const tbl = tblRows[0];
      if (tbl.qr_self_order_enabled === false) {
        return res.status(400).json({ error: "QR self-ordering is currently disabled by the restaurant." });
      }

      const dishIds = rawItems.map((x) => toSafeInt(x.menu_item_id || x.id)).filter(Boolean);
      if (!dishIds.length) return res.status(400).json({ error: "No valid dishes selected." });

      const dbDishes = await sql`
        SELECT id, name, food_type, price, half_price, gst_rate, is_available
        FROM menu_items
        WHERE restaurant_id = ${tbl.restaurant_id} AND id = ANY(${dishIds}) AND is_active = true
      `;
      const dishMap = new Map(dbDishes.map((d) => [d.id, d]));

      const normalizedLines = [];
      for (const reqIt of rawItems) {
        const dId = toSafeInt(reqIt.menu_item_id || reqIt.id);
        const dish = dishMap.get(dId);
        if (!dish || !dish.is_available) continue;
        const qty = Math.max(1, Math.min(50, toSafeInt(reqIt.quantity, 1)));
        const isHalf = String(reqIt.variant || "").toLowerCase() === "half" && dish.half_price !== null;
        const unitPrice = isHalf ? Number(dish.half_price) : Number(dish.price);
        normalizedLines.push({
          menu_item_id: dish.id,
          item_name: dish.name,
          food_type: dish.food_type,
          variant: isHalf ? "Half" : "Regular",
          quantity: qty,
          unit_price: unitPrice,
          gst_rate: Number(dish.gst_rate || 5),
          line_total: Math.round(unitPrice * qty * 100) / 100,
          notes: reqIt.notes ? String(reqIt.notes).trim().slice(0, 180) : null
        });
      }
      if (!normalizedLines.length) {
        return res.status(400).json({ error: "Selected dishes are unavailable." });
      }

      // Check if table already has an open order
      let orderId = null;
      let orderNumber = null;
      let trackingToken = null;
      if (tbl.current_order_id) {
        const openChk = await sql`
          SELECT id, order_number, tracking_token FROM orders
          WHERE id = ${tbl.current_order_id} AND status = 'open' LIMIT 1
        `;
        if (openChk.length) {
          orderId = openChk[0].id;
          orderNumber = openChk[0].order_number;
          trackingToken = openChk[0].tracking_token;
        }
      }

      const custName = b.customer_name ? String(b.customer_name).trim().slice(0, 120) : `Table ${tbl.table_code} Guest`;
      const custPhone = b.customer_phone ? String(b.customer_phone).trim().slice(0, 25) : null;
      const orderNotes = b.notes ? String(b.notes).trim().slice(0, 300) : null;

      if (!orderId) {
        orderNumber = await nextSequence(sql, tbl.restaurant_id, "order", "ORD-");
        trackingToken = generateRandomToken(12);
        const ordRows = await sql`
          INSERT INTO orders (
            restaurant_id, order_number, tracking_token, table_id, floor_id,
            customer_name, customer_phone, order_type, source, review_status,
            status, payment_status, notes
          ) VALUES (
            ${tbl.restaurant_id}, ${orderNumber}, ${trackingToken}, ${tbl.id}, ${tbl.floor_id},
            ${custName}, ${custPhone}, 'dine_in', 'qr', 'pending_review',
            'open', 'unpaid', ${orderNotes}
          )
          RETURNING id
        `;
        orderId = ordRows[0].id;
      } else {
        await sql`
          UPDATE orders
          SET review_status = 'pending_review',
              notes = COALESCE(NULLIF(${orderNotes}, ''), notes),
              customer_name = COALESCE(NULLIF(${b.customer_name ? String(b.customer_name).trim() : ""}, ''), customer_name),
              customer_phone = COALESCE(NULLIF(${custPhone || ""}, ''), customer_phone)
          WHERE id = ${orderId}
        `;
      }

      for (const ln of normalizedLines) {
        await sql`
          INSERT INTO order_items (
            order_id, menu_item_id, item_name, food_type, variant, quantity,
            unit_price, gst_rate, line_total, notes, sent_to_kot, batch_source, review_state
          ) VALUES (
            ${orderId}, ${ln.menu_item_id}, ${ln.item_name}, ${ln.food_type}, ${ln.variant},
            ${ln.quantity}, ${ln.unit_price}, ${ln.gst_rate}, ${ln.line_total}, ${ln.notes},
            false, 'qr', 'pending_review'
          )
        `;
      }

      const totals = await recalculateOrderTotals(sql, orderId, tbl.service_charge_pct);

      // Occupy table immediately
      await sql`
        UPDATE dining_tables
        SET status = 'occupied',
            current_order_id = ${orderId},
            occupied_since = COALESCE(occupied_since, NOW())
        WHERE id = ${tbl.id}
      `;

      await safeEmitNotification(sql, {
        restaurantId: tbl.restaurant_id,
        priority: "critical",
        module: "pos",
        category: "qr_order",
        icon: "📲",
        title: `New QR Order at Table ${tbl.table_code} (${tbl.floor_name || ""})`,
        message: `${normalizedLines.length} item(s) • ₹${totals.grandTotal.toFixed(2)} — Review & send KOT to Kitchen.`,
        targetRoute: "pos_qr_review",
        referenceType: "orders",
        referenceId: orderId
      });

      return res.status(200).json({
        success: true,
        message: "Order sent to Cashier/Waiter for quick review and kitchen KOT!",
        order: {
          id: orderId,
          order_number: orderNumber,
          tracking_token: trackingToken,
          review_status: "pending_review",
          table_code: tbl.table_code,
          ...totals
        }
      });
    }

    if (action === "public-order-status") {
      const orderId = toSafeInt(req.query.order_id);
      const token = String(req.query.tracking_token || "").trim();
      if (!orderId || !token) return res.status(400).json({ error: "order_id and tracking_token required" });
      const rows = await sql`
        SELECT o.id, o.order_number, o.status, o.review_status, o.payment_status, o.subtotal,
               o.tax_amount, o.grand_total, o.rejection_reason, o.created_at, dt.table_code, f.name AS floor_name
        FROM orders o
        LEFT JOIN dining_tables dt ON o.table_id = dt.id
        LEFT JOIN floors f ON o.floor_id = f.id
        WHERE o.id = ${orderId} AND o.tracking_token = ${token}
        LIMIT 1
      `;
      if (!rows.length) return res.status(404).json({ error: "Order not found" });
      const [items, kots] = await Promise.all([
        sql`SELECT id, item_name, food_type, variant, quantity, unit_price, line_total, review_state, sent_to_kot FROM order_items WHERE order_id = ${orderId} ORDER BY id ASC`,
        sql`SELECT kot_number, round_no, status, created_at, ready_at, served_at FROM kot_tickets WHERE order_id = ${orderId} ORDER BY id DESC`
      ]);
      return res.status(200).json({ success: true, order: rows[0], items, kots });
    }

    // ═══════════════ AUTHENTICATED STAFF / POS / KOT ROUTES ═══════════════
    if (!extractAuthToken(req)) return res.status(401).json({ error: "Unauthorized. Please login." });
    const user = await verifySessionToken(req, sql);
    if (!user) return res.status(401).json({ error: "Unauthorized. Please login." });
    await ensureAuditColumnsForTables(sql, "orders", MODULE_AUDIT_TABLES.orders);

    const isSuper = isSuperadminUser(user);
    const restId = resolveTargetRestaurantId(req, user, isSuper ? null : toSafeInt(user.restaurant_id));
    const actorName = formatActorDisplayName(user);

    if (action === "list") {
      const pg = parsePaginationParams(req, 10, 200);
      const status = String(req.query.status || "").trim().toLowerCase();
      const reviewStatus = String(req.query.review_status || "").trim().toLowerCase();

      const noRest = !restId;
      const noStatus = !status || status === "all";
      const noReview = !reviewStatus || reviewStatus === "all";

      const [cntRows, orders] = await Promise.all([
        sql`
          SELECT COUNT(*)::int AS cnt
          FROM orders o
          WHERE (${noRest} OR o.restaurant_id = ${restId})
            AND (${noStatus} OR o.status = ${status})
            AND (${noReview} OR o.review_status = ${reviewStatus})
        `,
        pg.isPaged
          ? sql`
              SELECT o.*, dt.table_code, f.name AS floor_name, r.name AS restaurant_name,
                     (SELECT COUNT(*)::int FROM order_items oi WHERE oi.order_id = o.id AND oi.review_state != 'rejected') AS items_count,
                     (SELECT COUNT(*)::int FROM kot_tickets k WHERE k.order_id = o.id) AS kot_count
              FROM orders o
              LEFT JOIN dining_tables dt ON o.table_id = dt.id
              LEFT JOIN floors f ON o.floor_id = f.id
              LEFT JOIN restaurants r ON o.restaurant_id = r.id
              WHERE (${noRest} OR o.restaurant_id = ${restId})
                AND (${noStatus} OR o.status = ${status})
                AND (${noReview} OR o.review_status = ${reviewStatus})
              ORDER BY o.id DESC
              LIMIT ${pg.limit} OFFSET ${pg.offset}
            `
          : sql`
              SELECT o.*, dt.table_code, f.name AS floor_name, r.name AS restaurant_name,
                     (SELECT COUNT(*)::int FROM order_items oi WHERE oi.order_id = o.id AND oi.review_state != 'rejected') AS items_count,
                     (SELECT COUNT(*)::int FROM kot_tickets k WHERE k.order_id = o.id) AS kot_count
              FROM orders o
              LEFT JOIN dining_tables dt ON o.table_id = dt.id
              LEFT JOIN floors f ON o.floor_id = f.id
              LEFT JOIN restaurants r ON o.restaurant_id = r.id
              WHERE (${noRest} OR o.restaurant_id = ${restId})
                AND (${noStatus} OR o.status = ${status})
                AND (${noReview} OR o.review_status = ${reviewStatus})
              ORDER BY o.id DESC
              LIMIT 100
            `
      ]);
      return res.status(200).json({
        success: true,
        orders,
        ...(pg.isPaged ? { pagination: buildPaginationMeta(cntRows[0]?.cnt || 0, pg.page, pg.limit) } : {})
      });
    }

    if (action === "pending-review-list") {
      const orders = await sql`
        SELECT o.*, dt.table_code, f.name AS floor_name, r.name AS restaurant_name
        FROM orders o
        LEFT JOIN dining_tables dt ON o.table_id = dt.id
        LEFT JOIN floors f ON o.floor_id = f.id
        LEFT JOIN restaurants r ON o.restaurant_id = r.id
        WHERE (${!restId} OR o.restaurant_id = ${restId})
          AND o.status = 'open'
          AND o.review_status = 'pending_review'
        ORDER BY o.created_at ASC
      `;
      const orderIds = orders.map((o) => o.id);
      const items = orderIds.length
        ? await sql`SELECT * FROM order_items WHERE order_id = ANY(${orderIds}) ORDER BY id ASC`
        : [];
      const itemsByOrder = new Map();
      for (const it of items) {
        if (!itemsByOrder.has(it.order_id)) itemsByOrder.set(it.order_id, []);
        itemsByOrder.get(it.order_id).push(it);
      }
      const enriched = orders.map((o) => ({
        ...o,
        items: itemsByOrder.get(o.id) || [],
        pending_items: (itemsByOrder.get(o.id) || []).filter((it) => !it.sent_to_kot && it.review_state !== "rejected")
      }));
      return res.status(200).json({ success: true, orders: enriched });
    }

    if (action === "get-details") {
      const id = toSafeInt(req.query.id);
      if (!id) return res.status(400).json({ error: "Order ID required" });
      const rows = await sql`
        SELECT o.*, dt.table_code, f.name AS floor_name, r.name AS restaurant_name,
               r.address AS restaurant_address, r.phone AS restaurant_phone, r.gstin AS restaurant_gstin,
               r.upi_id AS restaurant_upi, r.kot_printer_width, r.service_charge_pct
        FROM orders o
        LEFT JOIN dining_tables dt ON o.table_id = dt.id
        LEFT JOIN floors f ON o.floor_id = f.id
        LEFT JOIN restaurants r ON o.restaurant_id = r.id
        WHERE o.id = ${id} LIMIT 1
      `;
      if (!rows.length) return res.status(404).json({ error: "Order not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });

      const [items, kots] = await Promise.all([
        sql`SELECT * FROM order_items WHERE order_id = ${id} AND review_state != 'rejected' ORDER BY id ASC`,
        sql`SELECT * FROM kot_tickets WHERE order_id = ${id} ORDER BY id DESC`
      ]);
      return res.status(200).json({ success: true, order: rows[0], items, kots });
    }

    // CREATE DIRECT POS ORDER (AND OPTIONALLY FIRE KOT IMMEDIATELY)
    if (action === "create-pos-order") {
      if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
      const b = req.body || {};
      const targetRest = isSuper ? (toSafeInt(b.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRest))) return res.status(403).json({ error: "Access denied" });

      const rawItems = Array.isArray(b.items) ? b.items : [];
      if (!rawItems.length) return res.status(400).json({ error: "Add at least one item" });

      const tableId = toSafeInt(b.table_id);
      let floorId = toSafeInt(b.floor_id);
      let tableCode = null;
      let floorName = null;

      if (tableId) {
        const tRows = await sql`
          SELECT dt.*, f.name AS floor_name FROM dining_tables dt
          LEFT JOIN floors f ON dt.floor_id = f.id
          WHERE dt.id = ${tableId} AND dt.restaurant_id = ${targetRest} LIMIT 1
        `;
        if (!tRows.length) return res.status(404).json({ error: "Table not found" });
        floorId = tRows[0].floor_id;
        tableCode = tRows[0].table_code;
        floorName = tRows[0].floor_name;
      }

      const restRows = await sql`SELECT * FROM restaurants WHERE id = ${targetRest} LIMIT 1`;
      const rest = restRows[0] || {};

      const dishIds = rawItems.map((x) => toSafeInt(x.menu_item_id || x.id)).filter(Boolean);
      const dbDishes = dishIds.length
        ? await sql`SELECT id, name, food_type, price, half_price, gst_rate FROM menu_items WHERE restaurant_id = ${targetRest} AND id = ANY(${dishIds})`
        : [];
      const dishMap = new Map(dbDishes.map((d) => [d.id, d]));

      const lines = [];
      for (const reqIt of rawItems) {
        const dId = toSafeInt(reqIt.menu_item_id || reqIt.id);
        const dish = dishMap.get(dId);
        const qty = Math.max(1, toSafeInt(reqIt.quantity, 1));
        const isHalf = String(reqIt.variant || "").toLowerCase() === "half" && dish?.half_price !== null;
        const unitPrice = dish ? (isHalf ? Number(dish.half_price) : Number(dish.price)) : Math.max(0, Number(reqIt.unit_price || 0));
        const itemName = dish ? dish.name : String(reqIt.item_name || "Custom Item");
        const foodType = dish ? dish.food_type : reqIt.food_type || "veg";
        const gstRate = dish ? Number(dish.gst_rate || 5) : Number(reqIt.gst_rate || 5);
        lines.push({
          menu_item_id: dish ? dish.id : null,
          item_name: itemName,
          food_type: foodType,
          variant: isHalf ? "Half" : reqIt.variant || "Regular",
          quantity: qty,
          unit_price: unitPrice,
          gst_rate: gstRate,
          line_total: Math.round(unitPrice * qty * 100) / 100,
          notes: reqIt.notes ? String(reqIt.notes).trim().slice(0, 180) : null
        });
      }

      // Check existing open order on table if appending
      let orderId = toSafeInt(b.order_id);
      if (!orderId && tableId) {
        const tblChk = await sql`SELECT current_order_id FROM dining_tables WHERE id = ${tableId} LIMIT 1`;
        if (tblChk[0]?.current_order_id) {
          const ordChk = await sql`SELECT id FROM orders WHERE id = ${tblChk[0].current_order_id} AND status = 'open' LIMIT 1`;
          if (ordChk.length) orderId = ordChk[0].id;
        }
      }

      let orderNumber = null;
      if (!orderId) {
        orderNumber = await nextSequence(sql, targetRest, "order", "ORD-");
        const oRows = await sql`
          INSERT INTO orders (
            restaurant_id, order_number, tracking_token, table_id, floor_id,
            customer_name, customer_phone, order_type, source, review_status,
            status, payment_status, waiter_id, waiter_name,
            reviewed_by, reviewed_by_name, reviewed_at, notes, created_by
          ) VALUES (
            ${targetRest}, ${orderNumber}, ${generateRandomToken(10)}, ${tableId}, ${floorId},
            ${b.customer_name || (tableCode ? `Table ${tableCode}` : "Walk-in Guest")},
            ${b.customer_phone || null}, ${b.order_type || (tableId ? "dine_in" : "takeaway")},
            'pos', 'approved', 'open', 'unpaid',
            ${user.id}, ${b.waiter_name || actorName},
            ${user.id}, ${actorName}, NOW(), ${b.notes || null}, ${user.id}
          )
          RETURNING *
        `;
        orderId = oRows[0].id;
      }

      const sendKot = b.send_kot !== false;
      const insertedItemIds = [];
      for (const ln of lines) {
        const ir = await sql`
          INSERT INTO order_items (
            order_id, menu_item_id, item_name, food_type, variant, quantity,
            unit_price, gst_rate, line_total, notes, sent_to_kot, batch_source, review_state
          ) VALUES (
            ${orderId}, ${ln.menu_item_id}, ${ln.item_name}, ${ln.food_type}, ${ln.variant},
            ${ln.quantity}, ${ln.unit_price}, ${ln.gst_rate}, ${ln.line_total}, ${ln.notes},
            ${sendKot}, 'pos', 'approved'
          )
          RETURNING *
        `;
        insertedItemIds.push(ir[0]);
      }

      await recalculateOrderTotals(sql, orderId, rest.service_charge_pct || 0);

      if (tableId) {
        await sql`
          UPDATE dining_tables
          SET status = 'occupied', current_order_id = ${orderId},
              occupied_since = COALESCE(occupied_since, NOW()),
              assigned_waiter_id = COALESCE(assigned_waiter_id, ${user.id})
          WHERE id = ${tableId}
        `;
      }

      let kot = null;
      let kotItems = [];
      if (sendKot && insertedItemIds.length > 0) {
        const existingKots = await sql`SELECT COUNT(*)::int AS cnt FROM kot_tickets WHERE order_id = ${orderId}`;
        const roundNo = (existingKots[0]?.cnt || 0) + 1;
        const kotNumber = await nextSequence(sql, targetRest, "kot", "KOT-");
        const kRows = await sql`
          INSERT INTO kot_tickets (
            restaurant_id, order_id, kot_number, round_no, table_id, table_code, floor_name,
            order_type, waiter_name, notes, status, created_by
          ) VALUES (
            ${targetRest}, ${orderId}, ${kotNumber}, ${roundNo}, ${tableId}, ${tableCode || "COUNTER"},
            ${floorName || "Takeaway"}, ${b.order_type || (tableId ? "dine_in" : "takeaway")},
            ${b.waiter_name || actorName}, ${b.notes || null}, 'pending', ${user.id}
          )
          RETURNING *
        `;
        kot = kRows[0];
        for (const oi of insertedItemIds) {
          const ki = await sql`
            INSERT INTO kot_items (kot_id, order_item_id, item_name, food_type, variant, quantity, notes, status)
            VALUES (${kot.id}, ${oi.id}, ${oi.item_name}, ${oi.food_type}, ${oi.variant}, ${oi.quantity}, ${oi.notes}, 'pending')
            RETURNING *
          `;
          kotItems.push(ki[0]);
          await sql`UPDATE order_items SET kot_id = ${kot.id} WHERE id = ${oi.id}`;
        }
      }

      const fullOrd = await sql`SELECT * FROM orders WHERE id = ${orderId} LIMIT 1`;
      return res.status(200).json({
        success: true,
        message: kot ? `Order & ${kot.kot_number} created!` : "Order saved",
        order: fullOrd[0],
        kot,
        kot_items: kotItems,
        restaurant: rest
      });
    }

    // CASHIER / WAITER REVIEWS QR ORDER -> APPROVES & GENERATES KOT (OR REJECTS)
    if (action === "review-qr-order") {
      if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
      const b = req.body || {};
      const orderId = toSafeInt(b.order_id);
      const decision = String(b.decision || "approve").toLowerCase();
      if (!orderId) return res.status(400).json({ error: "Order ID required" });

      const ordRows = await sql`
        SELECT o.*, dt.table_code, f.name AS floor_name
        FROM orders o
        LEFT JOIN dining_tables dt ON o.table_id = dt.id
        LEFT JOIN floors f ON o.floor_id = f.id
        WHERE o.id = ${orderId} LIMIT 1
      `;
      if (!ordRows.length) return res.status(404).json({ error: "Order not found" });
      const ord = ordRows[0];
      if (!(await canAccessRestaurant(sql, user, ord.restaurant_id))) return res.status(403).json({ error: "Access denied" });

      const restRows = await sql`SELECT * FROM restaurants WHERE id = ${ord.restaurant_id} LIMIT 1`;
      const rest = restRows[0] || {};

      if (decision === "reject") {
        const reason = b.rejection_reason ? String(b.rejection_reason).trim().slice(0, 240) : "Cancelled during review";
        const kotsCount = await sql`SELECT COUNT(*)::int AS cnt FROM kot_tickets WHERE order_id = ${orderId}`;
        if ((kotsCount[0]?.cnt || 0) === 0) {
          await sql`
            UPDATE orders SET status = 'cancelled', review_status = 'rejected', rejection_reason = ${reason},
            reviewed_by = ${user.id}, reviewed_by_name = ${actorName}, reviewed_at = NOW()
            WHERE id = ${orderId}
          `;
          if (ord.table_id) {
            await sql`
              UPDATE dining_tables SET status = 'available', current_order_id = NULL, occupied_since = NULL
              WHERE id = ${ord.table_id} AND current_order_id = ${orderId}
            `;
          }
        } else {
          await sql`
            UPDATE order_items SET review_state = 'rejected'
            WHERE order_id = ${orderId} AND sent_to_kot = false
          `;
          await sql`UPDATE orders SET review_status = 'approved' WHERE id = ${orderId}`;
          await recalculateOrderTotals(sql, orderId, rest.service_charge_pct || 0);
        }
        return res.status(200).json({ success: true, message: "Pending QR items rejected" });
      }

      // Optional adjustments from Cashier/Waiter before approving
      if (Array.isArray(b.adjustments)) {
        for (const adj of b.adjustments) {
          const oiId = toSafeInt(adj.order_item_id || adj.id);
          if (!oiId) continue;
          const q = toSafeInt(adj.quantity, 0);
          if (q <= 0 || adj.remove === true) {
            await sql`UPDATE order_items SET review_state = 'rejected' WHERE id = ${oiId} AND order_id = ${orderId} AND sent_to_kot = false`;
          } else {
            await sql`
              UPDATE order_items
              SET quantity = ${q}, line_total = ROUND(unit_price * ${q}, 2),
                  notes = COALESCE(${adj.notes ?? null}, notes)
              WHERE id = ${oiId} AND order_id = ${orderId} AND sent_to_kot = false
            `;
          }
        }
      }

      const pendingItems = await sql`
        SELECT * FROM order_items
        WHERE order_id = ${orderId} AND sent_to_kot = false AND review_state != 'rejected'
        ORDER BY id ASC
      `;
      if (!pendingItems.length) {
        return res.status(400).json({ error: "No pending items left to send to kitchen KOT." });
      }

      const existingKots = await sql`SELECT COUNT(*)::int AS cnt FROM kot_tickets WHERE order_id = ${orderId}`;
      const roundNo = (existingKots[0]?.cnt || 0) + 1;
      const kotNumber = await nextSequence(sql, ord.restaurant_id, "kot", "KOT-");

      const kRows = await sql`
        INSERT INTO kot_tickets (
          restaurant_id, order_id, kot_number, round_no, table_id, table_code, floor_name,
          order_type, waiter_name, notes, status, created_by
        ) VALUES (
          ${ord.restaurant_id}, ${orderId}, ${kotNumber}, ${roundNo}, ${ord.table_id},
          ${ord.table_code || "COUNTER"}, ${ord.floor_name || "Main"},
          ${ord.order_type || "dine_in"}, ${b.waiter_name || ord.waiter_name || actorName},
          ${b.notes || ord.notes || null}, 'pending', ${user.id}
        )
        RETURNING *
      `;
      const kot = kRows[0];
      const kotItems = [];
      for (const oi of pendingItems) {
        const ki = await sql`
          INSERT INTO kot_items (kot_id, order_item_id, item_name, food_type, variant, quantity, notes, status)
          VALUES (${kot.id}, ${oi.id}, ${oi.item_name}, ${oi.food_type}, ${oi.variant}, ${oi.quantity}, ${oi.notes}, 'pending')
          RETURNING *
        `;
        kotItems.push(ki[0]);
        await sql`UPDATE order_items SET sent_to_kot = true, kot_id = ${kot.id}, review_state = 'approved' WHERE id = ${oi.id}`;
      }

      await sql`
        UPDATE orders
        SET review_status = 'approved',
            waiter_id = COALESCE(waiter_id, ${user.id}),
            waiter_name = COALESCE(NULLIF(${b.waiter_name || ""}, ''), waiter_name, ${actorName}),
            reviewed_by = ${user.id},
            reviewed_by_name = ${actorName},
            reviewed_at = NOW(),
            notes = COALESCE(NULLIF(${b.notes || ""}, ''), notes)
        WHERE id = ${orderId}
      `;
      await recalculateOrderTotals(sql, orderId, rest.service_charge_pct || 0);

      if (ord.table_id) {
        await sql`
          UPDATE dining_tables
          SET status = 'occupied', current_order_id = ${orderId}, occupied_since = COALESCE(occupied_since, NOW())
          WHERE id = ${ord.table_id}
        `;
      }

      await safeEmitNotification(sql, {
        restaurantId: ord.restaurant_id,
        priority: "high",
        module: "pos",
        category: "kot_fired",
        icon: "🔥",
        title: `${kotNumber} Sent to Kitchen (Table ${ord.table_code || "Counter"})`,
        message: `${kotItems.length} item(s) approved by ${actorName}.`,
        targetRoute: "pos_kot",
        referenceType: "kot_tickets",
        referenceId: kot.id
      });

      const updatedOrder = await sql`SELECT * FROM orders WHERE id = ${orderId} LIMIT 1`;
      return res.status(200).json({
        success: true,
        message: `Order approved! ${kotNumber} generated for Kitchen.`,
        order: updatedOrder[0],
        kot,
        kot_items: kotItems,
        restaurant: rest
      });
    }

    // KITCHEN KOT LIST & KDS WORKFLOW
    if (action === "kot-list") {
      const statusFilter = String(req.query.status || "active").toLowerCase();
      const isActiveKot = statusFilter === "active";
      const isAllKot = statusFilter === "all";

      const kots = await sql`
        SELECT k.*, o.order_number, o.source, o.customer_name,
               r.name AS restaurant_name, r.kot_printer_width, r.prep_sla_minutes
        FROM kot_tickets k
        LEFT JOIN orders o ON k.order_id = o.id
        LEFT JOIN restaurants r ON k.restaurant_id = r.id
        WHERE (${!restId} OR k.restaurant_id = ${restId})
          AND (${isAllKot} OR (${isActiveKot} AND k.status IN ('pending', 'preparing', 'ready')) OR (${!isActiveKot && !isAllKot} AND k.status = ${statusFilter}))
        ORDER BY k.id DESC
        LIMIT 80
      `;
      const kotIds = kots.map((k) => k.id);
      const kotItems = kotIds.length
        ? await sql`SELECT * FROM kot_items WHERE kot_id = ANY(${kotIds}) ORDER BY id ASC`
        : [];
      const itemsByKot = new Map();
      for (const ki of kotItems) {
        if (!itemsByKot.has(ki.kot_id)) itemsByKot.set(ki.kot_id, []);
        itemsByKot.get(ki.kot_id).push(ki);
      }
      return res.status(200).json({
        success: true,
        kots: kots.map((k) => ({ ...k, items: itemsByKot.get(k.id) || [] }))
      });
    }

    if (action === "kot-update-status") {
      const id = toSafeInt(req.body?.id);
      const status = String(req.body?.status || "").toLowerCase();
      if (!id || !["pending", "preparing", "ready", "served", "cancelled"].includes(status)) {
        return res.status(400).json({ error: "Valid KOT ID and status required" });
      }
      const rows = await sql`SELECT * FROM kot_tickets WHERE id = ${id} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "KOT not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });

      await sql`
        UPDATE kot_tickets
        SET status = ${status},
            started_at = CASE WHEN ${status === "preparing"} AND started_at IS NULL THEN NOW() ELSE started_at END,
            ready_at = CASE WHEN ${status === "ready"} AND ready_at IS NULL THEN NOW() ELSE ready_at END,
            served_at = CASE WHEN ${status === "served"} AND served_at IS NULL THEN NOW() ELSE served_at END
        WHERE id = ${id}
      `;
      await sql`UPDATE kot_items SET status = ${status} WHERE kot_id = ${id}`;

      if (status === "ready") {
        await safeEmitNotification(sql, {
          restaurantId: rows[0].restaurant_id,
          priority: "high",
          module: "pos",
          category: "kot_ready",
          icon: "🍽️",
          title: `${rows[0].kot_number} Ready for Pickup!`,
          message: `Table ${rows[0].table_code || "Counter"} (${rows[0].floor_name || ""}) is ready to serve.`,
          targetRoute: "pos_kot",
          referenceType: "kot_tickets",
          referenceId: id
        });
      }
      return res.status(200).json({ success: true, message: `${rows[0].kot_number} marked ${status}` });
    }

    if (action === "kot-mark-printed") {
      const id = toSafeInt(req.body?.id);
      if (!id) return res.status(400).json({ error: "KOT ID required" });
      await sql`UPDATE kot_tickets SET print_count = COALESCE(print_count, 0) + 1, printed_at = NOW() WHERE id = ${id}`;
      return res.status(200).json({ success: true });
    }

    if (action === "cancel-order") {
      const id = toSafeInt(req.body?.id);
      if (!id) return res.status(400).json({ error: "Order ID required" });
      const rows = await sql`SELECT * FROM orders WHERE id = ${id} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "Order not found" });
      if (!(await canAccessRestaurant(sql, user, rows[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });
      if (rows[0].payment_status === "paid") return res.status(400).json({ error: "Paid orders cannot be cancelled" });

      await sql`UPDATE orders SET status = 'cancelled', rejection_reason = ${req.body?.reason || "Cancelled"} WHERE id = ${id}`;
      await sql`UPDATE kot_tickets SET status = 'cancelled' WHERE order_id = ${id}`;
      if (rows[0].table_id) {
        await sql`
          UPDATE dining_tables SET status = 'available', current_order_id = NULL, occupied_since = NULL
          WHERE id = ${rows[0].table_id} AND current_order_id = ${id}
        `;
      }
      return res.status(200).json({ success: true, message: "Order cancelled and table freed" });
    }

    return res.status(400).json({ error: `Unknown orders action: ${action}` });
  } catch (err) {
    console.error("Orders API error:", err);
    return res.status(500).json(safeErrorPayload("Orders operation failed", err));
  }
});
