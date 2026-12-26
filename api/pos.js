const { getSQL } = require("../shared/db");
const { extractAuthToken, verifySessionToken } = require("../shared/authSession");
const { parsePaginationParams, buildPaginationMeta, buildSafeIlikePattern } = require("../shared/pagination");
const { toSafeInt, toSafeNum, canAccessRestaurant, resolveTargetRestaurantId, isSuperadminUser, safeErrorPayload } = require("../shared/sqlSafety");
const { withRequestMonitor } = require("../shared/securityMonitor");
const { MODULE_AUDIT_TABLES, ensureAuditColumnsForTables, formatActorDisplayName } = require("../shared/auditTrail");

async function nextBillNumber(sql, restaurantId) {
  const rows = await sql`
    INSERT INTO document_sequences (restaurant_id, document_type, prefix, current_number)
    VALUES (${restaurantId}, 'bill', 'INV-', 1)
    ON CONFLICT (restaurant_id, document_type) DO UPDATE
      SET current_number = document_sequences.current_number + 1
    RETURNING current_number
  `;
  const seq = rows[0]?.current_number || 1;
  const now = new Date();
  const ym = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}`;
  return `INV-${ym}-${String(seq).padStart(4, "0")}`;
}

module.exports = withRequestMonitor("pos", async function handler(req, res) {
  if (req.method === "OPTIONS") return res.status(200).end();
  if (!extractAuthToken(req)) return res.status(401).json({ error: "Unauthorized. Please login." });
  const sql = getSQL();
  const user = await verifySessionToken(req, sql);
  if (!user) return res.status(401).json({ error: "Unauthorized. Please login." });

  await ensureAuditColumnsForTables(sql, "pos", MODULE_AUDIT_TABLES.pos);
  const action = String(req.query.action || req.body?.action || "pending-bills").toLowerCase();
  const isSuper = isSuperadminUser(user);
  const restId = resolveTargetRestaurantId(req, user, isSuper ? null : toSafeInt(user.restaurant_id));
  const actorName = formatActorDisplayName(user);

  try {
    if (action === "pending-bills") {
      const orders = await sql`
        SELECT o.*, dt.table_code, f.name AS floor_name, r.name AS restaurant_name,
               r.gst_rate_default, r.service_charge_pct, r.upi_id
        FROM orders o
        LEFT JOIN dining_tables dt ON o.table_id = dt.id
        LEFT JOIN floors f ON o.floor_id = f.id
        LEFT JOIN restaurants r ON o.restaurant_id = r.id
        WHERE (${!restId} OR o.restaurant_id = ${restId})
          AND o.status = 'open' AND o.payment_status != 'paid'
        ORDER BY o.id DESC
      `;
      return res.status(200).json({ success: true, orders });
    }

    // SETTLE BILL & AUTOMATICALLY FREE THE TABLE
    if (action === "settle-bill") {
      if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
      const b = req.body || {};
      const orderId = toSafeInt(b.order_id);
      if (!orderId) return res.status(400).json({ error: "Order ID required for billing" });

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
      if (ord.payment_status === "paid" || ord.status === "completed") {
        return res.status(400).json({ error: "This order is already settled and paid." });
      }

      const restRows = await sql`SELECT * FROM restaurants WHERE id = ${ord.restaurant_id} LIMIT 1`;
      const rest = restRows[0] || {};
      const items = await sql`
        SELECT * FROM order_items WHERE order_id = ${orderId} AND review_state != 'rejected' ORDER BY id ASC
      `;
      if (!items.length) return res.status(400).json({ error: "Cannot settle an empty order." });

      let subtotal = 0;
      let rawTax = 0;
      for (const it of items) {
        const line = Number(it.line_total || 0);
        const gst = Number(it.gst_rate ?? rest.gst_rate_default ?? 5);
        subtotal += line;
        rawTax += (line * gst) / 100;
      }
      subtotal = Math.round(subtotal * 100) / 100;

      const discType = b.discount_type === "percent" ? "percent" : "flat";
      const discVal = Math.max(0, toSafeNum(b.discount_value, 0));
      let discountAmt = discType === "percent" ? (subtotal * Math.min(100, discVal)) / 100 : Math.min(subtotal, discVal);
      discountAmt = Math.round(discountAmt * 100) / 100;

      const taxableAmt = Math.max(0, Math.round((subtotal - discountAmt) * 100) / 100);
      const scale = subtotal > 0 ? taxableAmt / subtotal : 0;
      const taxAmt = Math.round(rawTax * scale * 100) / 100;
      const cgstAmt = Math.round((taxAmt / 2) * 100) / 100;
      const sgstAmt = Math.round((taxAmt - cgstAmt) * 100) / 100;

      const svcPct = b.include_service_charge === false ? 0 : Number(rest.service_charge_pct || 0);
      const serviceCharge = Math.round(((taxableAmt * svcPct) / 100) * 100) / 100;
      const preRound = taxableAmt + taxAmt + serviceCharge;
      const grandTotal = Math.round(preRound);
      const roundOff = Math.round((grandTotal - preRound) * 100) / 100;

      // Parse split or single payment
      let paymentsInput = Array.isArray(b.payments) ? b.payments : [];
      if (!paymentsInput.length) {
        paymentsInput = [
          {
            payment_mode: b.payment_mode || "cash",
            amount: b.paid_amount !== undefined ? toSafeNum(b.paid_amount, grandTotal) : grandTotal,
            transaction_ref: b.transaction_ref || null
          }
        ];
      }
      const totalPaid = Math.round(paymentsInput.reduce((s, p) => s + Math.max(0, toSafeNum(p.amount, 0)), 0) * 100) / 100;
      if (totalPaid + 0.5 < grandTotal) {
        return res.status(400).json({
          error: `Paid amount (₹${totalPaid.toFixed(2)}) is less than bill total (₹${grandTotal.toFixed(2)}).`
        });
      }

      const primaryMode = paymentsInput.length > 1 ? "split" : String(paymentsInput[0]?.payment_mode || "cash").toLowerCase();
      const billNumber = await nextBillNumber(sql, ord.restaurant_id);
      const custName = b.customer_name ? String(b.customer_name).trim() : ord.customer_name || "Guest";
      const custPhone = b.customer_phone ? String(b.customer_phone).trim() : ord.customer_phone || null;

      const billRows = await sql`
        INSERT INTO bills (
          restaurant_id, order_id, bill_number, table_id, table_code,
          customer_name, customer_phone, customer_gstin,
          subtotal, discount_type, discount_value, discount_amount,
          taxable_amount, cgst_amount, sgst_amount, tax_amount,
          service_charge, round_off, grand_total, paid_amount,
          payment_mode, denominations_json, status, cashier_id, cashier_name
        ) VALUES (
          ${ord.restaurant_id}, ${orderId}, ${billNumber}, ${ord.table_id}, ${ord.table_code || "TAKEAWAY"},
          ${custName}, ${custPhone}, ${b.customer_gstin || null},
          ${subtotal}, ${discType}, ${discVal}, ${discountAmt},
          ${taxableAmt}, ${cgstAmt}, ${sgstAmt}, ${taxAmt},
          ${serviceCharge}, ${roundOff}, ${grandTotal}, ${totalPaid},
          ${primaryMode}, ${b.denominations_json ? JSON.stringify(b.denominations_json) : null},
          'paid', ${user.id}, ${actorName}
        )
        RETURNING *
      `;
      const bill = billRows[0];

      const recordedPayments = [];
      for (const p of paymentsInput) {
        const amt = Math.max(0, toSafeNum(p.amount, 0));
        if (amt <= 0) continue;
        const pr = await sql`
          INSERT INTO bill_payments (restaurant_id, bill_id, payment_mode, amount, transaction_ref, received_by, received_by_name)
          VALUES (${ord.restaurant_id}, ${bill.id}, ${String(p.payment_mode || "cash").toLowerCase()}, ${amt}, ${p.transaction_ref || null}, ${user.id}, ${actorName})
          RETURNING *
        `;
        recordedPayments.push(pr[0]);
      }

      // Mark Order Completed & Paid, mark remaining open KOTs served
      await sql`
        UPDATE orders
        SET status = 'completed', payment_status = 'paid', review_status = 'approved',
            discount_amount = ${discountAmt}, tax_amount = ${taxAmt}, service_charge = ${serviceCharge},
            grand_total = ${grandTotal}, customer_name = ${custName}, customer_phone = ${custPhone},
            completed_at = NOW()
        WHERE id = ${orderId}
      `;
      await sql`UPDATE kot_tickets SET status = 'served', served_at = COALESCE(served_at, NOW()) WHERE order_id = ${orderId} AND status != 'cancelled'`;

      // FREE UP TABLE FOR NEXT CUSTOMERS!
      let tableFreed = false;
      if (ord.table_id) {
        const freed = await sql`
          UPDATE dining_tables
          SET status = 'available', current_order_id = NULL, assigned_waiter_id = NULL, occupied_since = NULL
          WHERE id = ${ord.table_id} AND (current_order_id = ${orderId} OR status = 'occupied')
          RETURNING table_code
        `;
        tableFreed = freed.length > 0;
        await sql`
          UPDATE table_bookings SET status = 'completed'
          WHERE table_id = ${ord.table_id} AND booking_date = CURRENT_DATE AND status = 'seated'
        `.catch(() => {});
      }

      // Upsert Customer CRM profile if phone given
      if (custPhone && custPhone.length >= 7) {
        const existingCust = await sql`
          SELECT id FROM customers WHERE restaurant_id = ${ord.restaurant_id} AND phone = ${custPhone} LIMIT 1
        `;
        if (existingCust.length) {
          await sql`
            UPDATE customers
            SET name = ${custName}, visits_count = COALESCE(visits_count, 0) + 1,
                total_spent = COALESCE(total_spent, 0) + ${grandTotal}, last_visit_at = NOW()
            WHERE id = ${existingCust[0].id}
          `;
        } else {
          await sql`
            INSERT INTO customers (restaurant_id, name, phone, visits_count, total_spent, last_visit_at)
            VALUES (${ord.restaurant_id}, ${custName}, ${custPhone}, 1, ${grandTotal}, NOW())
          `;
        }
      }

      return res.status(200).json({
        success: true,
        message: tableFreed
          ? `Bill ${billNumber} settled! Table ${ord.table_code} is now freed for next customers.`
          : `Bill ${billNumber} settled successfully!`,
        bill,
        items,
        payments: recordedPayments,
        restaurant: rest,
        table_freed: tableFreed
      });
    }

    if (action === "bills-list") {
      const pg = parsePaginationParams(req, 10, 200);
      const searchPattern = buildSafeIlikePattern(req);
      const noRest = !restId;
      const noSearch = !searchPattern;
      const searchPat = searchPattern || "";
      const [cntRows, bills] = await Promise.all([
        sql`
          SELECT COUNT(*)::int AS cnt
          FROM bills b
          WHERE (${noRest} OR b.restaurant_id = ${restId})
            AND (${noSearch} OR b.bill_number ILIKE ${searchPat} OR b.customer_name ILIKE ${searchPat} OR b.customer_phone ILIKE ${searchPat} OR b.table_code ILIKE ${searchPat})
        `,
        pg.isPaged
          ? sql`
              SELECT b.*, r.name AS restaurant_name
              FROM bills b
              LEFT JOIN restaurants r ON b.restaurant_id = r.id
              WHERE (${noRest} OR b.restaurant_id = ${restId})
                AND (${noSearch} OR b.bill_number ILIKE ${searchPat} OR b.customer_name ILIKE ${searchPat} OR b.customer_phone ILIKE ${searchPat} OR b.table_code ILIKE ${searchPat})
              ORDER BY b.id DESC
              LIMIT ${pg.limit} OFFSET ${pg.offset}
            `
          : sql`
              SELECT b.*, r.name AS restaurant_name
              FROM bills b
              LEFT JOIN restaurants r ON b.restaurant_id = r.id
              WHERE (${noRest} OR b.restaurant_id = ${restId})
                AND (${noSearch} OR b.bill_number ILIKE ${searchPat} OR b.customer_name ILIKE ${searchPat} OR b.customer_phone ILIKE ${searchPat} OR b.table_code ILIKE ${searchPat})
              ORDER BY b.id DESC
              LIMIT 100
            `
      ]);
      return res.status(200).json({
        success: true,
        bills,
        ...(pg.isPaged ? { pagination: buildPaginationMeta(cntRows[0]?.cnt || 0, pg.page, pg.limit) } : {})
      });
    }

    if (action === "get-bill-receipt") {
      const billId = toSafeInt(req.query.id);
      if (!billId) return res.status(400).json({ error: "Bill ID required" });
      const bRows = await sql`SELECT * FROM bills WHERE id = ${billId} LIMIT 1`;
      if (!bRows.length) return res.status(404).json({ error: "Bill not found" });
      const bill = bRows[0];
      if (!(await canAccessRestaurant(sql, user, bill.restaurant_id))) return res.status(403).json({ error: "Access denied" });

      const [restRows, items, payments] = await Promise.all([
        sql`SELECT * FROM restaurants WHERE id = ${bill.restaurant_id} LIMIT 1`,
        bill.order_id
          ? sql`SELECT * FROM order_items WHERE order_id = ${bill.order_id} AND review_state != 'rejected' ORDER BY id ASC`
          : Promise.resolve([]),
        sql`SELECT * FROM bill_payments WHERE bill_id = ${bill.id} ORDER BY id ASC`
      ]);
      return res.status(200).json({
        success: true,
        bill,
        items,
        payments,
        restaurant: restRows[0] || {}
      });
    }

    if (action === "void-bill") {
      if (!isSuper && String(user.role).toLowerCase() !== "storeadmin") {
        return res.status(403).json({ error: "Only Superadmin or Store Admin can void a paid bill." });
      }
      const billId = toSafeInt(req.body?.id);
      if (!billId) return res.status(400).json({ error: "Bill ID required" });
      const bRows = await sql`SELECT * FROM bills WHERE id = ${billId} LIMIT 1`;
      if (!bRows.length) return res.status(404).json({ error: "Bill not found" });
      if (!(await canAccessRestaurant(sql, user, bRows[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });
      await sql`UPDATE bills SET status = 'void', void_reason = ${req.body?.reason || "Voided by admin"} WHERE id = ${billId}`;
      return res.status(200).json({ success: true, message: "Bill voided" });
    }

    return res.status(400).json({ error: `Unknown pos action: ${action}` });
  } catch (err) {
    console.error("POS API error:", err);
    return res.status(500).json(safeErrorPayload("POS operation failed", err));
  }
});
