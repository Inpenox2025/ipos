const { getSQL } = require("../shared/db");
const { extractAuthToken, verifySessionToken } = require("../shared/authSession");
const { parsePaginationParams, buildPaginationMeta } = require("../shared/pagination");
const { toSafeInt, toSafeNum, generateRandomToken, canAccessRestaurant, resolveTargetRestaurantId, isSuperadminUser, safeErrorPayload } = require("../shared/sqlSafety");
const { withRequestMonitor } = require("../shared/securityMonitor");
const { MODULE_AUDIT_TABLES, ensureAuditColumnsForTables, formatActorDisplayName } = require("../shared/auditTrail");
const { safeEmitNotification } = require("../shared/notificationCenter");
const { ensureCustomerAndLoyaltySchema, upsertCustomerProfile, getOrCreateLoyaltyCard, getOrCreateLoyaltyProgram } = require("../shared/loyaltyEngine");
const {
  ensureAggregatorSchema,
  getOrCreateAggregatorConfig,
  verifyAggregatorSignature,
  mapPlatformStatusLabel,
  appendHistoryEntry,
  logWebhookEvent,
  pushRemoteAggregatorStatus
} = require("../shared/aggregatorEngine");

let orderBatchColEnsured = false;
async function ensureOrderBatchColumn(sql) {
  if (orderBatchColEnsured || !sql) return;
  try {
    await sql`ALTER TABLE order_items ADD COLUMN IF NOT EXISTS batch_no INT DEFAULT 1`;
    orderBatchColEnsured = true;
  } catch (_) {}
}

async function buildOrderTrackingPayload(sql, { orderRow, tableId = null, qrVerified = false, customerPhone = null, restaurantId = null }) {
  await ensureOrderBatchColumn(sql);
  let items = [];
  let kots = [];
  let rounds = [];

  if (orderRow) {
    const [oItems, oKots] = await Promise.all([
      sql`SELECT id, item_name, food_type, variant, quantity, unit_price, line_total, notes, review_state, sent_to_kot, kot_id, COALESCE(batch_no, 1) AS batch_no, created_at FROM order_items WHERE order_id = ${orderRow.id} ORDER BY id ASC`,
      sql`SELECT id, kot_number, round_no, status, notes, created_at, started_at, ready_at, served_at FROM kot_tickets WHERE order_id = ${orderRow.id} ORDER BY round_no ASC, id ASC`
    ]);
    items = oItems;
    kots = oKots;

    const kotById = new Map(oKots.map((k) => [k.id, k]));
    const groupMap = new Map();
    for (const it of oItems) {
      const key = it.kot_id ? `kot_${it.kot_id}` : it.review_state === "rejected" ? "rejected" : `pending_${it.batch_no || 1}`;
      if (!groupMap.has(key)) {
        const k = it.kot_id ? kotById.get(it.kot_id) : null;
        groupMap.set(key, {
          key,
          round_no: k ? k.round_no : Number(it.batch_no || 1),
          kot_number: k ? k.kot_number : null,
          kot_status: k ? k.status : null,
          created_at: k ? k.created_at : it.created_at,
          ready_at: k ? k.ready_at : null,
          served_at: k ? k.served_at : null,
          items: []
        });
      }
      groupMap.get(key).items.push(it);
    }

    let rIdx = 0;
    for (const grp of groupMap.values()) {
      if (grp.key === "rejected" && orderRow.status !== "cancelled") {
        rounds.push({
          ...grp,
          round_no: ++rIdx,
          status: "rejected",
          stage_step: 0,
          stage_label: "❌ Declined / Adjusted by Staff",
          round_total: 0
        });
        continue;
      }
      rIdx++;
      const activeItems = grp.items.filter((x) => x.review_state !== "rejected");
      const roundTotal = Math.round(activeItems.reduce((s, x) => s + Number(x.line_total || 0), 0) * 100) / 100;
      let status = "pending_review";
      let stageStep = 1;
      let stageLabel = "⏳ Waiting Staff Review";

      if (orderRow.status === "cancelled") {
        status = "cancelled"; stageStep = 0; stageLabel = "❌ Order Cancelled";
      } else if (orderRow.status === "completed" || orderRow.payment_status === "paid") {
        status = "settled"; stageStep = 5; stageLabel = "✅ Served & Bill Settled";
      } else if (grp.kot_number) {
        if (grp.kot_status === "served") { status = "served"; stageStep = 5; stageLabel = "🍽️ Served at Table"; }
        else if (grp.kot_status === "ready") { status = "ready"; stageStep = 4; stageLabel = "🔔 Ready to Serve!"; }
        else if (grp.kot_status === "preparing") { status = "preparing"; stageStep = 3; stageLabel = `🔥 Cooking in Kitchen (${grp.kot_number})`; }
        else { status = "approved"; stageStep = 2; stageLabel = `✅ Sent to Kitchen (${grp.kot_number})`; }
      } else if (!activeItems.some((x) => x.review_state === "pending") && orderRow.review_status === "approved") {
        status = "approved"; stageStep = 2; stageLabel = "✅ Confirmed";
      }

      rounds.push({
        key: grp.key,
        round_no: rIdx,
        kot_number: grp.kot_number,
        status,
        stage_step: stageStep,
        stage_label: stageLabel,
        created_at: grp.created_at,
        ready_at: grp.ready_at,
        served_at: grp.served_at,
        round_total: roundTotal,
        items: grp.items
      });
    }
  }

  let tableHistory = [];
  const cleanPhone = customerPhone && String(customerPhone).trim().length >= 7 ? String(customerPhone).trim() : null;
  if ((qrVerified && tableId) || (cleanPhone && restaurantId)) {
    const histRows = qrVerified && tableId
      ? await sql`
          SELECT o.id, o.order_number, o.tracking_token, o.status, o.review_status, o.payment_status,
                 o.customer_name, o.customer_phone, o.grand_total, o.created_at, o.completed_at,
                 dt.table_code, b.bill_number,
                 (SELECT STRING_AGG(oi.item_name || ' ×' || oi.quantity, ', ') FROM order_items oi WHERE oi.order_id = o.id AND oi.review_state != 'rejected') AS items_summary
          FROM orders o
          LEFT JOIN dining_tables dt ON o.table_id = dt.id
          LEFT JOIN bills b ON b.order_id = o.id AND b.status = 'paid'
          WHERE o.table_id = ${tableId} OR (${Boolean(cleanPhone)} AND o.restaurant_id = ${restaurantId || 0} AND o.customer_phone = ${cleanPhone || ""})
          ORDER BY o.id DESC
          LIMIT 25
        `
      : await sql`
          SELECT o.id, o.order_number, o.tracking_token, o.status, o.review_status, o.payment_status,
                 o.customer_name, o.customer_phone, o.grand_total, o.created_at, o.completed_at,
                 dt.table_code, b.bill_number,
                 (SELECT STRING_AGG(oi.item_name || ' ×' || oi.quantity, ', ') FROM order_items oi WHERE oi.order_id = o.id AND oi.review_state != 'rejected') AS items_summary
          FROM orders o
          LEFT JOIN dining_tables dt ON o.table_id = dt.id
          LEFT JOIN bills b ON b.order_id = o.id AND b.status = 'paid'
          WHERE o.restaurant_id = ${restaurantId || 1} AND o.customer_phone = ${cleanPhone}
          ORDER BY o.id DESC
          LIMIT 25
        `;
    tableHistory = histRows;
  }

  return { items, kots, rounds, tableHistory };
}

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

async function fireKotForPendingItems(sql, {
  restaurantId,
  orderId,
  tableId = null,
  tableCode = "COUNTER",
  floorName = "Main",
  orderType = "dine_in",
  waiterName = "POS",
  notes = null,
  userId = null
}) {
  const pendingItems = await sql`
    SELECT * FROM order_items
    WHERE order_id = ${orderId} AND sent_to_kot = false AND review_state != 'rejected'
    ORDER BY id ASC
  `;
  if (!pendingItems.length) return null;

  const existingKots = await sql`SELECT COUNT(*)::int AS cnt FROM kot_tickets WHERE order_id = ${orderId}`;
  const roundNo = (existingKots[0]?.cnt || 0) + 1;
  const kotNumber = await nextSequence(sql, restaurantId, "kot", "KOT-");

  const kRows = await sql`
    INSERT INTO kot_tickets (
      restaurant_id, order_id, kot_number, round_no, table_id, table_code, floor_name,
      order_type, waiter_name, notes, status, created_by
    ) VALUES (
      ${restaurantId}, ${orderId}, ${kotNumber}, ${roundNo}, ${tableId},
      ${tableCode || "COUNTER"}, ${floorName || "Main"},
      ${orderType || "dine_in"}, ${waiterName || "POS"},
      ${notes || null}, 'pending', ${userId}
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
  return { kot, kotItems };
}

async function upsertIncomingAggregatorOrder(sql, {
  restId,
  platform,
  payload = {},
  isSimulation = false,
  actorId = null,
  actorName = null
}) {
  await ensureAggregatorSchema(sql);
  const cfg = await getOrCreateAggregatorConfig(sql, restId);
  const cleanPlatform = platform === "swiggy" ? "swiggy" : "zomato";
  const extId = String(
    payload.external_order_id || payload.order_id || payload.id ||
    `${cleanPlatform === "swiggy" ? "SWG" : "ZOM"}-${Date.now().toString().slice(-6)}`
  ).trim().slice(0, 120);
  const shortCode = String(payload.short_code || payload.external_short_code || extId.slice(-4)).trim().slice(0, 40);

  const existing = await sql`
    SELECT * FROM aggregator_orders
    WHERE restaurant_id = ${restId} AND platform = ${cleanPlatform} AND external_order_id = ${extId}
    LIMIT 1
  `;

  if (existing.length > 0) {
    const cur = existing[0];
    const nextStRaw = String(payload.status || payload.event || "").toLowerCase();
    const statusMap = {
      accepted: "accepted",
      preparing: "preparing",
      food_ready: "ready_for_pickup",
      ready: "ready_for_pickup",
      ready_for_pickup: "ready_for_pickup",
      rider_assigned: cur.aggregator_status === "placed" ? "accepted" : cur.aggregator_status,
      rider_arrived: cur.aggregator_status,
      picked_up: "dispatched",
      dispatched: "dispatched",
      delivered: "delivered",
      cancelled: "cancelled",
      rejected: "rejected"
    };
    const nextStatus = statusMap[nextStRaw] || cur.aggregator_status;
    const riderName = payload.rider_name ? String(payload.rider_name).slice(0, 120) : cur.rider_name;
    const riderPhone = payload.rider_phone ? String(payload.rider_phone).slice(0, 30) : cur.rider_phone;
    const riderOtp = payload.rider_otp ? String(payload.rider_otp).slice(0, 20) : cur.rider_otp;
    const nextHist = appendHistoryEntry(
      cur.status_history_json,
      nextStatus,
      payload.note || `Webhook: ${nextStRaw || "rider_update"}${riderName ? ` (Rider: ${riderName})` : ""}`,
      cleanPlatform
    );

    const updatedAgg = await sql`
      UPDATE aggregator_orders
      SET aggregator_status = ${nextStatus},
          rider_name = ${riderName},
          rider_phone = ${riderPhone},
          rider_otp = ${riderOtp},
          status_history_json = ${nextHist},
          synced_at = NOW(),
          updated_at = NOW()
      WHERE id = ${cur.id}
      RETURNING *
    `;

    if (cur.order_id && (nextStatus === "cancelled" || nextStatus === "rejected")) {
      await sql`UPDATE orders SET status = 'cancelled', rejection_reason = ${payload.rejection_reason || `Cancelled via ${cleanPlatform}`} WHERE id = ${cur.order_id}`;
      await sql`UPDATE kot_tickets SET status = 'cancelled' WHERE order_id = ${cur.order_id}`;
    } else if (cur.order_id && nextStatus === "delivered") {
      await sql`UPDATE orders SET status = 'completed', payment_status = 'paid', completed_at = COALESCE(completed_at, NOW()) WHERE id = ${cur.order_id}`;
      await sql`UPDATE kot_tickets SET status = 'served', served_at = COALESCE(served_at, NOW()) WHERE order_id = ${cur.order_id} AND status != 'cancelled'`;
    }

    return { created: false, aggregator_order: updatedAgg[0], order_id: cur.order_id };
  }

  const rawItems = Array.isArray(payload.items) ? payload.items : [];
  if (!rawItems.length) {
    const err = new Error("Order payload must include at least one item.");
    err.statusCode = 400;
    throw err;
  }

  const dbDishes = await sql`
    SELECT id, name, food_type, price, gst_rate
    FROM menu_items
    WHERE restaurant_id = ${restId} AND is_active = true
  `;
  const byId = new Map(dbDishes.map((d) => [d.id, d]));
  const byLower = new Map(dbDishes.map((d) => [String(d.name || "").trim().toLowerCase(), d]));

  const lines = [];
  let subtotal = 0;
  let taxAmt = 0;
  for (const rIt of rawItems) {
    const qty = Math.max(1, Math.min(50, toSafeInt(rIt.quantity, 1)));
    const matched = byId.get(toSafeInt(rIt.menu_item_id || rIt.id)) || byLower.get(String(rIt.name || rIt.item_name || "").trim().toLowerCase()) || null;
    const itemName = String(rIt.name || rIt.item_name || matched?.name || "Menu Item").trim().slice(0, 180);
    const unitPrice = rIt.unit_price !== undefined ? Math.max(0, toSafeNum(rIt.unit_price, 0)) : rIt.price !== undefined ? Math.max(0, toSafeNum(rIt.price, 0)) : Number(matched?.price || 0);
    const gstRate = matched?.gst_rate !== undefined ? Number(matched.gst_rate) : 5;
    const lineTotal = Math.round(unitPrice * qty * 100) / 100;
    subtotal += lineTotal;
    taxAmt += (lineTotal * gstRate) / 100;
    lines.push({
      menu_item_id: matched?.id || null,
      item_name: itemName,
      food_type: matched?.food_type || rIt.food_type || "veg",
      variant: String(rIt.variant || "Regular").slice(0, 30),
      quantity: qty,
      unit_price: unitPrice,
      gst_rate: gstRate,
      line_total: lineTotal,
      notes: rIt.notes ? String(rIt.notes).slice(0, 200) : null
    });
  }

  subtotal = Math.round(subtotal * 100) / 100;
  taxAmt = Math.round(taxAmt * 100) / 100;
  const packCharge = Math.max(0, toSafeNum(payload.packaging_charge, 0));
  const aggDisc = Math.max(0, toSafeNum(payload.aggregator_discount || payload.discount_amount, 0));
  const grandTotal = payload.grand_total !== undefined
    ? Math.max(0, toSafeNum(payload.grand_total, 0))
    : Math.max(0, Math.round(subtotal + taxAmt + packCharge - aggDisc));

  const commPct = Number(cleanPlatform === "swiggy" ? cfg.swiggy_commission_pct : cfg.zomato_commission_pct) || 22;
  const commissionAmt = Math.round((subtotal * commPct) / 100 * 100) / 100;
  const netPayout = Math.max(0, Math.round((grandTotal - commissionAmt) * 100) / 100);

  const autoAccept = cleanPlatform === "swiggy" ? Boolean(cfg.swiggy_auto_accept) : Boolean(cfg.zomato_auto_accept);
  const initialStatus = autoAccept ? "accepted" : "placed";
  const orderPrefix = cleanPlatform === "swiggy" ? "SWG-" : "ZOM-";
  const orderNumber = await nextSequence(sql, restId, "order", orderPrefix);
  const trackingToken = generateRandomToken(10);

  const custName = String(payload.customer_name || `${cleanPlatform.toUpperCase()} Guest`).trim().slice(0, 140);
  const custPhone = payload.customer_phone ? String(payload.customer_phone).trim().slice(0, 30) : null;
  const prepMins = Math.max(5, Math.min(90, toSafeInt(payload.prep_time_mins, 20)));
  const deliveryAddr = payload.delivery_address ? String(payload.delivery_address).trim().slice(0, 400) : null;

  const ordRows = await sql`
    INSERT INTO orders (
      restaurant_id, order_number, tracking_token, customer_name, customer_phone,
      order_type, source, review_status, status, payment_status,
      waiter_name, notes, subtotal, tax_amount, discount_amount, service_charge, grand_total, created_by
    ) VALUES (
      ${restId}, ${orderNumber}, ${trackingToken}, ${custName}, ${custPhone},
      'delivery', ${cleanPlatform}, ${autoAccept ? "approved" : "pending_review"},
      'open', ${payload.prepaid === false ? "unpaid" : "paid"},
      ${actorName || cleanPlatform.toUpperCase()}, ${payload.notes || null},
      ${subtotal}, ${taxAmt}, ${aggDisc}, ${packCharge}, ${grandTotal}, ${toSafeInt(actorId)}
    )
    RETURNING *
  `;
  const ord = ordRows[0];

  for (const ln of lines) {
    await sql`
      INSERT INTO order_items (
        order_id, menu_item_id, item_name, food_type, variant, quantity,
        unit_price, gst_rate, line_total, notes, sent_to_kot, batch_source, review_state
      ) VALUES (
        ${ord.id}, ${ln.menu_item_id}, ${ln.item_name}, ${ln.food_type}, ${ln.variant},
        ${ln.quantity}, ${ln.unit_price}, ${ln.gst_rate}, ${ln.line_total}, ${ln.notes},
        false, ${cleanPlatform}, ${autoAccept ? "approved" : "pending"}
      )
    `;
  }

  let kot = null;
  if (autoAccept) {
    const fired = await fireKotForPendingItems(sql, {
      restaurantId: restId,
      orderId: ord.id,
      tableCode: `${cleanPlatform.toUpperCase()} #${shortCode}`,
      floorName: "Online Delivery",
      orderType: "delivery",
      waiterName: `${cleanPlatform.toUpperCase()} Auto`,
      notes: payload.notes || null,
      userId: toSafeInt(actorId)
    });
    kot = fired?.kot || null;
  }

  const initHist = appendHistoryEntry(
    "[]",
    initialStatus,
    autoAccept ? `Order received via ${cleanPlatform} & Auto-Accepted (KOT fired)` : `New order received via ${cleanPlatform} webhook`,
    actorName || cleanPlatform
  );

  const aggRows = await sql`
    INSERT INTO aggregator_orders (
      restaurant_id, order_id, platform, external_order_id, external_short_code,
      aggregator_status, rider_name, rider_phone, rider_otp, prep_time_mins,
      delivery_address, packaging_charge, aggregator_discount, commission_amount, net_payout,
      raw_payload_json, status_history_json, synced_at
    ) VALUES (
      ${restId}, ${ord.id}, ${cleanPlatform}, ${extId}, ${shortCode},
      ${initialStatus}, ${payload.rider_name || null}, ${payload.rider_phone || null},
      ${payload.rider_otp || null}, ${prepMins}, ${deliveryAddr},
      ${packCharge}, ${aggDisc}, ${commissionAmt}, ${netPayout},
      ${JSON.stringify(payload).slice(0, 8000)}, ${initHist}, NOW()
    )
    RETURNING *
  `;

  await safeEmitNotification(sql, {
    restaurantId: restId,
    priority: "high",
    module: "pos",
    category: "aggregator_order",
    icon: cleanPlatform === "swiggy" ? "🧡" : "🔴",
    title: `${isSimulation ? "[Test] " : ""}New ${cleanPlatform.toUpperCase()} Order #${shortCode} (₹${grandTotal})`,
    message: `${custName} • ${lines.length} dish(es)${autoAccept ? " • Auto-KOT sent" : " • Tap to Accept & Fire KOT"}`,
    targetRoute: "pos_aggregators",
    referenceType: "aggregator_orders",
    referenceId: aggRows[0].id
  });

  return { created: true, aggregator_order: aggRows[0], order: ord, kot };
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
              SELECT id, order_number, tracking_token, customer_name, customer_phone, status, review_status, payment_status, subtotal, tax_amount, grand_total, created_at
              FROM orders WHERE id = ${tRows[0].current_order_id} AND status = 'open' LIMIT 1
            `;
            if (oRows.length) {
              const built = await buildOrderTrackingPayload(sql, {
                orderRow: oRows[0],
                tableId: tRows[0].id,
                qrVerified: tableInfo.token_verified,
                customerPhone: oRows[0].customer_phone,
                restaurantId: rest.id
              });
              activeTableOrder = { ...oRows[0], items: built.items, kots: built.kots, rounds: built.rounds, table_history: built.tableHistory };
            }
          }
        }
      }

      const loyaltyProg = await getOrCreateLoyaltyProgram(sql, rest.id).catch(() => null);
      const guestPhoneParam = String(req.query.phone || "").trim();
      let restoredLoyalty = null;
      const lookupPhone = guestPhoneParam.length >= 7 ? guestPhoneParam : activeTableOrder?.customer_phone || "";
      if (lookupPhone.length >= 7) {
        const lcRows = await sql`
          SELECT lc.card_code, lc.card_token, lc.stamps_count, lc.rewards_available, lc.referral_code, c.name AS customer_name, c.phone AS customer_phone
          FROM loyalty_cards lc
          JOIN customers c ON lc.customer_id = c.id
          WHERE lc.restaurant_id = ${rest.id} AND c.phone = ${lookupPhone}
          LIMIT 1
        `.catch(() => []);
        if (lcRows.length) restoredLoyalty = lcRows[0];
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
        image_url: `/api/inventory?action=dish-image&id=${it.id}&size=thumb`,
        full_image_url: `/api/inventory?action=dish-image&id=${it.id}&size=full`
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
        loyalty_program: loyaltyProg,
        loyalty_card: restoredLoyalty,
        categories,
        items: mappedItems
      });
    }

    if (action === "public-guest-login") {
      if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
      await ensureCustomerAndLoyaltySchema(sql);
      const b = req.body || {};
      const name = String(b.customer_name || b.name || "").trim();
      const rawPhone = String(b.customer_phone || b.phone || "").trim();
      const digits = rawPhone.replace(/\D/g, "");
      if (name.length < 2 || digits.length < 7) {
        return res.status(400).json({ error: "Please enter your Name and a valid Mobile Number (minimum 7 digits)." });
      }
      const restId = toSafeInt(b.restaurant_id, 1);
      const tableId = toSafeInt(b.table_id);
      const qrToken = String(b.qr_token || b.code || "").trim();

      let targetRestId = restId;
      let qrVerified = false;
      let currentOrderId = null;

      if (tableId && qrToken) {
        const tRows = await sql`SELECT id, restaurant_id, qr_token, current_order_id FROM dining_tables WHERE id = ${tableId} AND is_active = true LIMIT 1`;
        if (tRows.length && tRows[0].qr_token === qrToken) {
          targetRestId = tRows[0].restaurant_id;
          qrVerified = true;
          currentOrderId = tRows[0].current_order_id;
        }
      }

      const cust = await upsertCustomerProfile(sql, targetRestId, { name, phone: rawPhone, visitIncrement: 0, spentIncrement: 0 });
      const { card } = await getOrCreateLoyaltyCard(sql, targetRestId, cust.id);
      const program = await getOrCreateLoyaltyProgram(sql, targetRestId);

      let activeOrder = null;
      if (currentOrderId) {
        const oRows = await sql`
          SELECT id, order_number, tracking_token, customer_name, customer_phone, status, review_status, payment_status, subtotal, tax_amount, grand_total, created_at
          FROM orders WHERE id = ${currentOrderId} AND status = 'open' LIMIT 1
        `;
        if (oRows.length) {
          await sql`
            UPDATE orders
            SET customer_id = COALESCE(customer_id, ${cust.id}),
                customer_name = ${name},
                customer_phone = ${rawPhone}
            WHERE id = ${oRows[0].id}
          `.catch(() => {});
          const built = await buildOrderTrackingPayload(sql, {
            orderRow: oRows[0], tableId, qrVerified, customerPhone: rawPhone, restaurantId: targetRestId
          });
          activeOrder = { ...oRows[0], customer_name: name, customer_phone: rawPhone, ...built };
        }
      }

      if (!activeOrder) {
        const openByPhone = await sql`
          SELECT o.id, o.order_number, o.tracking_token, o.customer_name, o.customer_phone, o.status, o.review_status, o.payment_status, o.subtotal, o.tax_amount, o.grand_total, o.created_at, dt.table_code, f.name AS floor_name
          FROM orders o
          LEFT JOIN dining_tables dt ON o.table_id = dt.id
          LEFT JOIN floors f ON o.floor_id = f.id
          WHERE o.restaurant_id = ${targetRestId} AND o.customer_phone = ${rawPhone} AND o.status = 'open'
          ORDER BY o.id DESC LIMIT 1
        `;
        if (openByPhone.length) {
          const built = await buildOrderTrackingPayload(sql, {
            orderRow: openByPhone[0], tableId, qrVerified, customerPhone: rawPhone, restaurantId: targetRestId
          });
          activeOrder = { ...openByPhone[0], ...built };
        }
      }

      const histOnly = activeOrder?.tableHistory || (await buildOrderTrackingPayload(sql, {
        orderRow: null, tableId, qrVerified, customerPhone: rawPhone, restaurantId: targetRestId
      })).tableHistory;

      return res.status(200).json({
        success: true,
        guest: { id: cust.id, name: cust.name, phone: cust.phone },
        active_order: activeOrder,
        table_history: histOnly,
        loyalty_program: program,
        loyalty_card: {
          card_code: card.card_code,
          card_token: card.card_token,
          stamps_count: card.stamps_count,
          rewards_available: card.rewards_available,
          referral_code: card.referral_code
        }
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

      const custName = b.customer_name ? String(b.customer_name).trim().slice(0, 120) : "";
      const custPhone = b.customer_phone ? String(b.customer_phone).trim().slice(0, 25) : "";
      const phoneDigits = custPhone.replace(/\D/g, "");
      if (custName.length < 2 || phoneDigits.length < 7) {
        return res.status(400).json({
          error: "Name and valid Mobile Number are mandatory to place an order.",
          requires_guest_login: true
        });
      }
      const orderNotes = b.notes ? String(b.notes).trim().slice(0, 300) : null;

      await ensureOrderBatchColumn(sql);
      await ensureCustomerAndLoyaltySchema(sql);
      const cust = await upsertCustomerProfile(sql, tbl.restaurant_id, {
        name: custName, phone: custPhone, visitIncrement: 0, spentIncrement: 0
      });
      const { card: guestCard } = await getOrCreateLoyaltyCard(sql, tbl.restaurant_id, cust.id);

      if (!orderId) {
        orderNumber = await nextSequence(sql, tbl.restaurant_id, "order", "ORD-");
        trackingToken = generateRandomToken(12);
        const ordRows = await sql`
          INSERT INTO orders (
            restaurant_id, order_number, tracking_token, table_id, floor_id,
            customer_id, customer_name, customer_phone, order_type, source, review_status,
            status, payment_status, notes
          ) VALUES (
            ${tbl.restaurant_id}, ${orderNumber}, ${trackingToken}, ${tbl.id}, ${tbl.floor_id},
            ${cust.id}, ${custName}, ${custPhone}, 'dine_in', 'qr', 'pending_review',
            'open', 'unpaid', ${orderNotes}
          )
          RETURNING id
        `;
        orderId = ordRows[0].id;
      } else {
        await sql`
          UPDATE orders
          SET review_status = 'pending_review',
              customer_id = COALESCE(${cust.id}, customer_id),
              notes = COALESCE(NULLIF(${orderNotes || ""}, ''), notes),
              customer_name = COALESCE(NULLIF(${custName}, ''), customer_name),
              customer_phone = COALESCE(NULLIF(${custPhone}, ''), customer_phone)
          WHERE id = ${orderId}
        `;
      }

      const maxBatchRows = await sql`
        SELECT COALESCE(MAX(batch_no), 0)::int AS max_b FROM order_items WHERE order_id = ${orderId}
      `;
      const nextBatchNo = (maxBatchRows[0]?.max_b || 0) + 1;

      for (const ln of normalizedLines) {
        await sql`
          INSERT INTO order_items (
            order_id, menu_item_id, item_name, food_type, variant, quantity,
            unit_price, gst_rate, line_total, notes, sent_to_kot, batch_source, review_state, batch_no
          ) VALUES (
            ${orderId}, ${ln.menu_item_id}, ${ln.item_name}, ${ln.food_type}, ${ln.variant},
            ${ln.quantity}, ${ln.unit_price}, ${ln.gst_rate}, ${ln.line_total}, ${ln.notes},
            false, 'qr', 'pending_review', ${nextBatchNo}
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
        message: `Order Batch #${nextBatchNo} sent to Cashier/Waiter for review & kitchen KOT!`,
        order: {
          id: orderId,
          order_number: orderNumber,
          tracking_token: trackingToken,
          batch_no: nextBatchNo,
          review_status: "pending_review",
          table_code: tbl.table_code,
          customer_name: custName,
          customer_phone: custPhone,
          ...totals
        },
        loyalty_card: guestCard ? {
          card_code: guestCard.card_code,
          card_token: guestCard.card_token,
          stamps_count: guestCard.stamps_count,
          rewards_available: guestCard.rewards_available,
          referral_code: guestCard.referral_code
        } : null
      });
    }

    if (action === "public-order-status") {
      const orderId = toSafeInt(req.query.order_id);
      const token = String(req.query.tracking_token || "").trim();
      const tableId = toSafeInt(req.query.t || req.query.table_id);
      const qrToken = String(req.query.code || req.query.qr_token || "").trim();
      const phone = String(req.query.phone || "").trim();
      const restId = toSafeInt(req.query.r || req.query.restaurant_id);

      let orderRow = null;
      let qrVerified = false;
      let resolvedRestId = restId || 1;
      let tableInfo = null;

      if (tableId && qrToken) {
        const tRows = await sql`
          SELECT dt.id, dt.restaurant_id, dt.table_code, dt.qr_token, dt.current_order_id, f.name AS floor_name
          FROM dining_tables dt
          LEFT JOIN floors f ON dt.floor_id = f.id
          WHERE dt.id = ${tableId} AND dt.is_active = true LIMIT 1
        `;
        if (tRows.length && tRows[0].qr_token === qrToken) {
          qrVerified = true;
          resolvedRestId = tRows[0].restaurant_id;
          tableInfo = { id: tRows[0].id, table_code: tRows[0].table_code, floor_name: tRows[0].floor_name };
        }
      }

      if (orderId && token) {
        const rows = await sql`
          SELECT o.id, o.restaurant_id, o.table_id, o.order_number, o.tracking_token, o.customer_name, o.customer_phone,
                 o.status, o.review_status, o.payment_status, o.subtotal, o.tax_amount, o.grand_total,
                 o.rejection_reason, o.created_at, o.completed_at, dt.table_code, f.name AS floor_name
          FROM orders o
          LEFT JOIN dining_tables dt ON o.table_id = dt.id
          LEFT JOIN floors f ON o.floor_id = f.id
          WHERE o.id = ${orderId} AND o.tracking_token = ${token}
          LIMIT 1
        `;
        if (rows.length) {
          orderRow = rows[0];
          resolvedRestId = orderRow.restaurant_id;
        }
      } else if (qrVerified && tableId) {
        const rows = await sql`
          SELECT o.id, o.restaurant_id, o.table_id, o.order_number, o.tracking_token, o.customer_name, o.customer_phone,
                 o.status, o.review_status, o.payment_status, o.subtotal, o.tax_amount, o.grand_total,
                 o.rejection_reason, o.created_at, o.completed_at, dt.table_code, f.name AS floor_name
          FROM orders o
          LEFT JOIN dining_tables dt ON o.table_id = dt.id
          LEFT JOIN floors f ON o.floor_id = f.id
          WHERE o.table_id = ${tableId} AND o.status = 'open'
          ORDER BY o.id DESC LIMIT 1
        `;
        if (rows.length) orderRow = rows[0];
      } else if (phone.length >= 7) {
        const rows = await sql`
          SELECT o.id, o.restaurant_id, o.table_id, o.order_number, o.tracking_token, o.customer_name, o.customer_phone,
                 o.status, o.review_status, o.payment_status, o.subtotal, o.tax_amount, o.grand_total,
                 o.rejection_reason, o.created_at, o.completed_at, dt.table_code, f.name AS floor_name
          FROM orders o
          LEFT JOIN dining_tables dt ON o.table_id = dt.id
          LEFT JOIN floors f ON o.floor_id = f.id
          WHERE o.customer_phone = ${phone} AND (${!restId} OR o.restaurant_id = ${restId || 0})
          ORDER BY o.id DESC LIMIT 1
        `;
        if (rows.length) {
          orderRow = rows[0];
          resolvedRestId = orderRow.restaurant_id;
        }
      } else {
        return res.status(400).json({ error: "Provide order_id + tracking_token, table QR credentials, or registered mobile number." });
      }

      if (!orderRow && !qrVerified && phone.length < 7) {
        return res.status(404).json({ error: "Order not found" });
      }

      const restRows = await sql`SELECT id, name, city, phone, slug FROM restaurants WHERE id = ${resolvedRestId} LIMIT 1`;
      const built = await buildOrderTrackingPayload(sql, {
        orderRow,
        tableId: orderRow?.table_id || tableId,
        qrVerified,
        customerPhone: phone || orderRow?.customer_phone,
        restaurantId: resolvedRestId
      });

      return res.status(200).json({
        success: true,
        restaurant: restRows[0] || null,
        table: tableInfo,
        order: orderRow,
        items: built.items,
        kots: built.kots,
        rounds: built.rounds,
        table_history: built.tableHistory
      });
    }

    // PUBLIC ZOMATO & SWIGGY WEBHOOK RECEIVER (PER RESTAURANT)
    if (action === "aggregator-webhook") {
      if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
      await ensureAggregatorSchema(sql);
      const b = req.body || {};
      const platform = String(req.query.platform || b.platform || "zomato").trim().toLowerCase();
      if (!["zomato", "swiggy"].includes(platform)) {
        return res.status(400).json({ error: "Invalid aggregator platform. Use zomato or swiggy." });
      }

      let targetRestId = toSafeInt(req.query.r || req.query.restaurant_id || b.restaurant_id);
      if (!targetRestId && (b.outlet_id || b.res_id || b.restaurant_external_id)) {
        const extOutId = String(b.outlet_id || b.res_id || b.restaurant_external_id).trim();
        const cfgMatch = platform === "swiggy"
          ? await sql`SELECT restaurant_id FROM restaurant_aggregator_configs WHERE swiggy_restaurant_id = ${extOutId} LIMIT 1`
          : await sql`SELECT restaurant_id FROM restaurant_aggregator_configs WHERE zomato_restaurant_id = ${extOutId} LIMIT 1`;
        if (cfgMatch.length) targetRestId = cfgMatch[0].restaurant_id;
      }
      if (!targetRestId) targetRestId = 1;

      const cfg = await getOrCreateAggregatorConfig(sql, targetRestId);
      const isEnabled = platform === "swiggy" ? Boolean(cfg.swiggy_enabled) : Boolean(cfg.zomato_enabled);
      if (!isEnabled) {
        await logWebhookEvent(sql, {
          restaurantId: targetRestId, platform, direction: "inbound",
          eventType: "rejected_disabled", externalOrderId: b.external_order_id || b.order_id,
          httpStatus: 403, payloadPreview: JSON.stringify(b),
          responseNote: `${platform.toUpperCase()} integration disabled for restaurant #${targetRestId}`
        });
        return res.status(403).json({ error: `${platform.toUpperCase()} integration is disabled for this restaurant.` });
      }

      const expectedSecret = platform === "swiggy" ? cfg.swiggy_webhook_secret : cfg.zomato_webhook_secret;
      const providedSecret = req.headers?.["x-webhook-secret"] || req.query?.secret || b.secret || "";
      const providedHmac = req.headers?.["x-zomato-signature"] || req.headers?.["x-swiggy-signature"] || req.headers?.["x-webhook-signature"] || "";
      if (!verifyAggregatorSignature({ providedSecret, providedHmac, expectedSecret, bodyObj: b })) {
        await logWebhookEvent(sql, {
          restaurantId: targetRestId, platform, direction: "inbound",
          eventType: "auth_failed", externalOrderId: b.external_order_id || b.order_id,
          httpStatus: 401, payloadPreview: JSON.stringify(b),
          responseNote: "Invalid webhook secret or HMAC signature"
        });
        return res.status(401).json({ error: "Invalid webhook signature or secret" });
      }

      const result = await upsertIncomingAggregatorOrder(sql, { restId: targetRestId, platform, payload: b });
      await logWebhookEvent(sql, {
        restaurantId: targetRestId, platform, direction: "inbound",
        eventType: result.created ? "order_created" : "order_updated",
        externalOrderId: result.aggregator_order?.external_order_id,
        httpStatus: 200, payloadPreview: JSON.stringify(b),
        responseNote: `${result.created ? "Created" : "Updated"} iPOS order (${mapPlatformStatusLabel(result.aggregator_order?.aggregator_status)})`
      });

      return res.status(200).json({
        success: true,
        created: result.created,
        order_id: result.order?.id || result.order_id,
        external_order_id: result.aggregator_order?.external_order_id,
        aggregator_status: result.aggregator_order?.aggregator_status,
        kot_number: result.kot?.kot_number || null
      });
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
          AND COALESCE(o.source, 'qr') NOT IN ('zomato', 'swiggy')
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

    // ═══════════════ ZOMATO & SWIGGY AGGREGATOR INTEGRATION ═══════════════
    if (action === "aggregator-config-get") {
      await ensureAggregatorSchema(sql);
      const targetRest = isSuper ? (toSafeInt(req.query.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRest))) return res.status(403).json({ error: "Access denied" });
      const [config, rRows] = await Promise.all([
        getOrCreateAggregatorConfig(sql, targetRest),
        sql`SELECT id, name, city FROM restaurants WHERE id = ${targetRest} LIMIT 1`
      ]);
      const proto = String(req.headers?.["x-forwarded-proto"] || "https");
      const host = String(req.headers?.host || "");
      const origin = host ? `${proto}://${host}` : "";
      return res.status(200).json({
        success: true,
        restaurant: rRows[0] || { id: targetRest, name: `Restaurant #${targetRest}` },
        config,
        webhook_urls: {
          zomato: `${origin}/api/orders?action=aggregator-webhook&platform=zomato&r=${targetRest}`,
          swiggy: `${origin}/api/orders?action=aggregator-webhook&platform=swiggy&r=${targetRest}`
        }
      });
    }

    if (action === "aggregator-config-save") {
      if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
      await ensureAggregatorSchema(sql);
      const b = req.body || {};
      const targetRest = isSuper ? (toSafeInt(b.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRest))) return res.status(403).json({ error: "Access denied" });
      const cur = await getOrCreateAggregatorConfig(sql, targetRest);

      const nextZSec = b.zomato_webhook_secret === "__REGEN__"
        ? generateRandomToken(12)
        : (b.zomato_webhook_secret && String(b.zomato_webhook_secret).trim()) || cur.zomato_webhook_secret;
      const nextSSec = b.swiggy_webhook_secret === "__REGEN__"
        ? generateRandomToken(12)
        : (b.swiggy_webhook_secret && String(b.swiggy_webhook_secret).trim()) || cur.swiggy_webhook_secret;

      const updated = await sql`
        UPDATE restaurant_aggregator_configs
        SET zomato_enabled = ${Boolean(b.zomato_enabled)},
            zomato_restaurant_id = ${b.zomato_restaurant_id ? String(b.zomato_restaurant_id).trim() : null},
            zomato_api_key = ${b.zomato_api_key ? String(b.zomato_api_key).trim() : null},
            zomato_callback_url = ${b.zomato_callback_url ? String(b.zomato_callback_url).trim() : null},
            zomato_webhook_secret = ${nextZSec},
            zomato_auto_accept = ${Boolean(b.zomato_auto_accept)},
            zomato_commission_pct = ${Math.max(0, Math.min(50, toSafeNum(b.zomato_commission_pct, 22)))},
            swiggy_enabled = ${Boolean(b.swiggy_enabled)},
            swiggy_restaurant_id = ${b.swiggy_restaurant_id ? String(b.swiggy_restaurant_id).trim() : null},
            swiggy_api_key = ${b.swiggy_api_key ? String(b.swiggy_api_key).trim() : null},
            swiggy_callback_url = ${b.swiggy_callback_url ? String(b.swiggy_callback_url).trim() : null},
            swiggy_webhook_secret = ${nextSSec},
            swiggy_auto_accept = ${Boolean(b.swiggy_auto_accept)},
            swiggy_commission_pct = ${Math.max(0, Math.min(50, toSafeNum(b.swiggy_commission_pct, 23)))},
            updated_by = ${user.id},
            updated_at = NOW()
        WHERE restaurant_id = ${targetRest}
        RETURNING *
      `;
      return res.status(200).json({
        success: true,
        config: updated[0],
        message: "Zomato & Swiggy integration settings saved!"
      });
    }

    if (action === "aggregator-orders-list") {
      await ensureAggregatorSchema(sql);
      const platform = String(req.query.platform || "all").toLowerCase();
      const status = String(req.query.status || "active").toLowerCase();
      const isAllPlat = !platform || platform === "all";
      const isActiveOnly = status === "active";
      const isAllStatus = status === "all";

      const rows = await sql`
        SELECT ao.*, o.order_number, o.customer_name, o.customer_phone, o.payment_status,
               o.subtotal, o.tax_amount, o.grand_total, o.notes, o.created_at AS order_created_at,
               r.name AS restaurant_name, r.kot_printer_width, r.prep_sla_minutes
        FROM aggregator_orders ao
        JOIN orders o ON ao.order_id = o.id
        LEFT JOIN restaurants r ON ao.restaurant_id = r.id
        WHERE (${!restId} OR ao.restaurant_id = ${restId})
          AND (${isAllPlat} OR ao.platform = ${platform})
          AND (${isAllStatus}
               OR (${isActiveOnly} AND ao.aggregator_status IN ('placed', 'accepted', 'preparing', 'ready_for_pickup', 'dispatched'))
               OR (${!isActiveOnly && !isAllStatus} AND ao.aggregator_status = ${status}))
        ORDER BY ao.id DESC
        LIMIT 100
      `;

      const orderIds = rows.map((r) => r.order_id).filter(Boolean);
      const [items, kots, logs] = await Promise.all([
        orderIds.length ? sql`SELECT * FROM order_items WHERE order_id = ANY(${orderIds}) ORDER BY id ASC` : Promise.resolve([]),
        orderIds.length ? sql`SELECT * FROM kot_tickets WHERE order_id = ANY(${orderIds}) ORDER BY id DESC` : Promise.resolve([]),
        sql`
          SELECT * FROM aggregator_webhook_logs
          WHERE (${!restId} OR restaurant_id = ${restId})
          ORDER BY id DESC LIMIT 25
        `.catch(() => [])
      ]);

      const itemsMap = new Map();
      for (const it of items) {
        if (!itemsMap.has(it.order_id)) itemsMap.set(it.order_id, []);
        itemsMap.get(it.order_id).push(it);
      }
      const kotMap = new Map();
      for (const k of kots) {
        if (!kotMap.has(k.order_id)) kotMap.set(k.order_id, k);
      }

      const orders = rows.map((r) => ({
        ...r,
        status_label: mapPlatformStatusLabel(r.aggregator_status),
        items: itemsMap.get(r.order_id) || [],
        kot: kotMap.get(r.order_id) || null
      }));

      const summary = {
        zomato_orders: rows.filter((r) => r.platform === "zomato").length,
        swiggy_orders: rows.filter((r) => r.platform === "swiggy").length,
        pending_accept: rows.filter((r) => r.aggregator_status === "placed").length,
        preparing_count: rows.filter((r) => ["accepted", "preparing"].includes(r.aggregator_status)).length,
        ready_count: rows.filter((r) => r.aggregator_status === "ready_for_pickup").length,
        dispatched_count: rows.filter((r) => r.aggregator_status === "dispatched").length,
        net_payout_total: Math.round(rows.filter((r) => !["rejected", "cancelled"].includes(r.aggregator_status)).reduce((s, r) => s + Number(r.net_payout || 0), 0) * 100) / 100
      };

      return res.status(200).json({ success: true, orders, summary, webhook_logs: logs });
    }

    if (action === "aggregator-order-status") {
      if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
      await ensureAggregatorSchema(sql);
      const b = req.body || {};
      const aggId = toSafeInt(b.id);
      const nextStatus = String(b.status || "").toLowerCase();
      const validStatuses = ["accepted", "preparing", "ready_for_pickup", "dispatched", "delivered", "rejected", "cancelled"];
      if (!aggId || !validStatuses.includes(nextStatus)) {
        return res.status(400).json({ error: "Valid aggregator order ID and status required" });
      }

      const aoRows = await sql`
        SELECT ao.*, o.order_number, o.customer_name, o.customer_phone, o.subtotal, o.tax_amount, o.discount_amount, o.service_charge, o.grand_total
        FROM aggregator_orders ao
        JOIN orders o ON ao.order_id = o.id
        WHERE ao.id = ${aggId}
        LIMIT 1
      `;
      if (!aoRows.length) return res.status(404).json({ error: "Aggregator order not found" });
      const ao = aoRows[0];
      if (!(await canAccessRestaurant(sql, user, ao.restaurant_id))) return res.status(403).json({ error: "Access denied" });

      const config = await getOrCreateAggregatorConfig(sql, ao.restaurant_id);
      let kotResult = null;

      if (nextStatus === "accepted") {
        await sql`UPDATE orders SET review_status = 'approved', reviewed_by = ${user.id}, reviewed_by_name = ${actorName}, reviewed_at = NOW() WHERE id = ${ao.order_id}`;
        const fired = await fireKotForPendingItems(sql, {
          restaurantId: ao.restaurant_id,
          orderId: ao.order_id,
          tableCode: `${ao.platform.toUpperCase()} #${ao.external_short_code || ""}`,
          floorName: "Online Delivery",
          orderType: "delivery",
          waiterName: actorName,
          notes: b.notes || null,
          userId: user.id
        });
        kotResult = fired;
      } else if (nextStatus === "preparing") {
        await sql`UPDATE kot_tickets SET status = 'preparing', started_at = COALESCE(started_at, NOW()) WHERE order_id = ${ao.order_id} AND status != 'cancelled'`;
        await sql`UPDATE kot_items SET status = 'preparing' WHERE kot_id IN (SELECT id FROM kot_tickets WHERE order_id = ${ao.order_id})`;
      } else if (nextStatus === "ready_for_pickup") {
        await sql`UPDATE kot_tickets SET status = 'ready', ready_at = COALESCE(ready_at, NOW()) WHERE order_id = ${ao.order_id} AND status != 'cancelled'`;
        await sql`UPDATE kot_items SET status = 'ready' WHERE kot_id IN (SELECT id FROM kot_tickets WHERE order_id = ${ao.order_id})`;
      } else if (nextStatus === "dispatched") {
        await sql`UPDATE kot_tickets SET status = 'served', served_at = COALESCE(served_at, NOW()) WHERE order_id = ${ao.order_id} AND status != 'cancelled'`;
        await sql`UPDATE kot_items SET status = 'served' WHERE kot_id IN (SELECT id FROM kot_tickets WHERE order_id = ${ao.order_id})`;
      } else if (nextStatus === "delivered") {
        await sql`UPDATE orders SET status = 'completed', payment_status = 'paid', review_status = 'approved', completed_at = NOW() WHERE id = ${ao.order_id}`;
        await sql`UPDATE kot_tickets SET status = 'served', served_at = COALESCE(served_at, NOW()) WHERE order_id = ${ao.order_id} AND status != 'cancelled'`;
        const existingBill = await sql`SELECT id FROM bills WHERE order_id = ${ao.order_id} AND status = 'paid' LIMIT 1`;
        if (!existingBill.length) {
          const billNumber = await nextSequence(sql, ao.restaurant_id, "bill", "INV-");
          const taxAmt = Number(ao.tax_amount || 0);
          const cgst = Math.round((taxAmt / 2) * 100) / 100;
          const sgst = Math.round((taxAmt - cgst) * 100) / 100;
          const billRows = await sql`
            INSERT INTO bills (
              restaurant_id, order_id, bill_number, table_code,
              customer_name, customer_phone, subtotal, discount_amount,
              taxable_amount, cgst_amount, sgst_amount, tax_amount,
              service_charge, grand_total, paid_amount, payment_mode,
              status, cashier_id, cashier_name
            ) VALUES (
              ${ao.restaurant_id}, ${ao.order_id}, ${billNumber}, ${`${ao.platform.toUpperCase()} #${ao.external_short_code || ""}`},
              ${ao.customer_name || `${ao.platform} Guest`}, ${ao.customer_phone || null},
              ${ao.subtotal || 0}, ${ao.discount_amount || 0},
              ${Math.max(0, Number(ao.subtotal || 0) - Number(ao.discount_amount || 0))},
              ${cgst}, ${sgst}, ${taxAmt}, ${ao.packaging_charge || 0},
              ${ao.grand_total || 0}, ${ao.grand_total || 0}, ${ao.platform},
              'paid', ${user.id}, ${actorName}
            )
            RETURNING id
          `.catch(() => []);
          if (billRows.length) {
            await sql`
              INSERT INTO bill_payments (restaurant_id, bill_id, payment_mode, amount, transaction_ref, received_by, received_by_name)
              VALUES (${ao.restaurant_id}, ${billRows[0].id}, ${ao.platform}, ${ao.grand_total || 0}, ${ao.external_order_id}, ${user.id}, ${actorName})
            `.catch(() => {});
          }
        }
      } else if (nextStatus === "rejected" || nextStatus === "cancelled") {
        await sql`UPDATE orders SET status = 'cancelled', rejection_reason = ${b.rejection_reason || `Order ${nextStatus}`} WHERE id = ${ao.order_id}`;
        await sql`UPDATE kot_tickets SET status = 'cancelled' WHERE order_id = ${ao.order_id}`;
      }

      const nextHist = appendHistoryEntry(ao.status_history_json, nextStatus, b.note || null, actorName);
      const updated = await sql`
        UPDATE aggregator_orders
        SET aggregator_status = ${nextStatus},
            rider_name = COALESCE(NULLIF(${b.rider_name ? String(b.rider_name).trim() : ""}, ''), rider_name),
            rider_phone = COALESCE(NULLIF(${b.rider_phone ? String(b.rider_phone).trim() : ""}, ''), rider_phone),
            rider_otp = COALESCE(NULLIF(${b.rider_otp ? String(b.rider_otp).trim() : ""}, ''), rider_otp),
            status_history_json = ${nextHist},
            synced_at = NOW(),
            updated_at = NOW()
        WHERE id = ${aggId}
        RETURNING *
      `;

      const pushRes = await pushRemoteAggregatorStatus(sql, {
        config,
        aggOrder: updated[0],
        nextStatus,
        rejectionReason: b.rejection_reason || ""
      });

      const restRows = await sql`SELECT * FROM restaurants WHERE id = ${ao.restaurant_id} LIMIT 1`;
      return res.status(200).json({
        success: true,
        aggregator_order: updated[0],
        kot: kotResult?.kot || null,
        kot_items: kotResult?.kotItems || [],
        restaurant: restRows[0] || {},
        remote_sync: pushRes,
        message: `${ao.platform.toUpperCase()} #${ao.external_short_code || ao.external_order_id}: ${mapPlatformStatusLabel(nextStatus)}`
      });
    }

    if (action === "aggregator-order-edit") {
      if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
      await ensureAggregatorSchema(sql);
      const b = req.body || {};
      const aggId = toSafeInt(b.id);
      if (!aggId) return res.status(400).json({ error: "Order ID required" });
      const rows = await sql`SELECT * FROM aggregator_orders WHERE id = ${aggId} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "Order not found" });
      const ao = rows[0];
      if (!(await canAccessRestaurant(sql, user, ao.restaurant_id))) return res.status(403).json({ error: "Access denied" });

      const updated = await sql`
        UPDATE aggregator_orders
        SET rider_name = ${b.rider_name ? String(b.rider_name).trim() : null},
            rider_phone = ${b.rider_phone ? String(b.rider_phone).trim() : null},
            rider_otp = ${b.rider_otp ? String(b.rider_otp).trim() : null},
            prep_time_mins = ${Math.max(5, Math.min(90, toSafeInt(b.prep_time_mins, ao.prep_time_mins || 20)))},
            delivery_address = ${b.delivery_address ? String(b.delivery_address).trim() : null},
            packaging_charge = ${Math.max(0, toSafeNum(b.packaging_charge, 0))},
            updated_at = NOW()
        WHERE id = ${aggId}
        RETURNING *
      `;
      if (b.notes !== undefined && ao.order_id) {
        await sql`UPDATE orders SET notes = ${b.notes || null} WHERE id = ${ao.order_id}`.catch(() => {});
      }
      return res.status(200).json({ success: true, aggregator_order: updated[0], message: "Delivery & rider details updated!" });
    }

    if (action === "aggregator-order-create-test") {
      if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
      await ensureAggregatorSchema(sql);
      const b = req.body || {};
      const targetRest = isSuper ? (toSafeInt(b.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRest))) return res.status(403).json({ error: "Access denied" });
      const platform = String(b.platform || "zomato").toLowerCase() === "swiggy" ? "swiggy" : "zomato";

      let itemsPayload = Array.isArray(b.items) ? b.items : [];
      if (!itemsPayload.length) {
        const sampleDishes = await sql`
          SELECT id, name, price FROM menu_items
          WHERE restaurant_id = ${targetRest} AND is_active = true AND is_available = true
          ORDER BY is_featured DESC, id ASC LIMIT 2
        `;
        itemsPayload = sampleDishes.length
          ? sampleDishes.map((d) => ({ menu_item_id: d.id, name: d.name, quantity: 1, unit_price: Number(d.price) }))
          : [{ name: "Chicken Dum Biryani", quantity: 1, unit_price: 320 }];
      }

      const simPayload = {
        ...b,
        external_order_id: b.external_order_id || `${platform === "swiggy" ? "SWG" : "ZOM"}-${Date.now().toString().slice(-6)}`,
        customer_name: b.customer_name || (platform === "swiggy" ? "Swiggy Guest" : "Zomato Guest"),
        customer_phone: b.customer_phone || "9876543210",
        delivery_address: b.delivery_address || "Near V.S.M College, Main Road, Ramachandrapuram",
        rider_name: b.rider_name || (platform === "swiggy" ? "Raju (Swiggy Valet)" : "Srinivas (Zomato Partner)"),
        rider_phone: b.rider_phone || "9123456789",
        rider_otp: b.rider_otp || String(Math.floor(1000 + Math.random() * 9000)),
        packaging_charge: b.packaging_charge ?? 25,
        items: itemsPayload
      };

      const resOrder = await upsertIncomingAggregatorOrder(sql, {
        restId: targetRest,
        platform,
        payload: simPayload,
        isSimulation: Boolean(b.is_simulation),
        actorId: user.id,
        actorName
      });

      await logWebhookEvent(sql, {
        restaurantId: targetRest,
        platform,
        direction: "inbound",
        eventType: b.is_simulation ? "simulated_order" : "manual_entry",
        externalOrderId: resOrder.aggregator_order?.external_order_id,
        httpStatus: 200,
        payloadPreview: JSON.stringify(simPayload),
        responseNote: `${b.is_simulation ? "Simulated" : "Manual"} ${platform.toUpperCase()} order logged by ${actorName}`
      });

      return res.status(200).json({
        success: true,
        ...resOrder,
        message: `${platform.toUpperCase()} order #${resOrder.aggregator_order?.external_short_code} received!`
      });
    }

    return res.status(400).json({ error: `Unknown orders action: ${action}` });
  } catch (err) {
    console.error("Orders API error:", err);
    if (err?.statusCode === 400) return res.status(400).json({ error: err.message });
    return res.status(500).json(safeErrorPayload("Orders operation failed", err));
  }
});
