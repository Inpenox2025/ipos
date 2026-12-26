const { getSQL } = require("../shared/db");
const { extractAuthToken, verifySessionToken } = require("../shared/authSession");
const { toSafeInt, toSafeDateStr, canAccessRestaurant, resolveTargetRestaurantId, isSuperadminUser, safeErrorPayload } = require("../shared/sqlSafety");
const { withRequestMonitor } = require("../shared/securityMonitor");

module.exports = withRequestMonitor("reports", async function handler(req, res) {
  if (req.method === "OPTIONS") return res.status(200).end();
  if (!extractAuthToken(req)) return res.status(401).json({ error: "Unauthorized. Please login." });
  const sql = getSQL();
  const user = await verifySessionToken(req, sql);
  if (!user) return res.status(401).json({ error: "Unauthorized. Please login." });

  const action = String(req.query.action || "store-dashboard").toLowerCase();
  const isSuper = isSuperadminUser(user);
  const restId = resolveTargetRestaurantId(req, user, isSuper ? null : toSafeInt(user.restaurant_id));

  if (!isSuper && restId && !(await canAccessRestaurant(sql, user, restId))) {
    return res.status(403).json({ error: "Access denied" });
  }

  const startDate = toSafeDateStr(req.query.start_date, new Date(new Date().setDate(1)).toISOString().slice(0, 10));
  const endDate = toSafeDateStr(req.query.end_date, "2099-12-31");

  try {
    if (action === "store-dashboard") {
      const [
        kpiBills,
        todayBills,
        kpiOrders,
        kpiTables,
        kpiExpenses,
        topDishes,
        categoryMix,
        paymentMix,
        trendSeries,
        hourlyTrend
      ] = await Promise.all([
        sql`
          SELECT COALESCE(SUM(grand_total), 0)::numeric(14,2) AS revenue,
                 COALESCE(SUM(tax_amount), 0)::numeric(14,2) AS total_tax,
                 COALESCE(SUM(discount_amount), 0)::numeric(14,2) AS total_discount,
                 COUNT(*)::int AS bills_count
          FROM bills
          WHERE status = 'paid' AND bill_date BETWEEN ${startDate} AND ${endDate}
            AND (${!restId} OR restaurant_id = ${restId})
        `,
        sql`
          SELECT COALESCE(SUM(grand_total), 0)::numeric(14,2) AS today_revenue,
                 COUNT(*)::int AS today_bills
          FROM bills
          WHERE status = 'paid' AND bill_date = CURRENT_DATE
            AND (${!restId} OR restaurant_id = ${restId})
        `,
        sql`
          SELECT COUNT(*)::int AS total_orders,
                 COUNT(*) FILTER (WHERE source = 'qr')::int AS qr_orders,
                 COUNT(*) FILTER (WHERE review_status = 'pending_review' AND status = 'open')::int AS pending_qr_reviews,
                 COUNT(*) FILTER (WHERE status = 'open')::int AS open_orders
          FROM orders
          WHERE created_at::date BETWEEN ${startDate} AND ${endDate}
            AND (${!restId} OR restaurant_id = ${restId})
        `,
        sql`
          SELECT COUNT(*)::int AS total_tables,
                 COUNT(*) FILTER (WHERE status = 'occupied')::int AS occupied_tables,
                 COUNT(*) FILTER (WHERE status = 'reserved')::int AS reserved_tables
          FROM dining_tables
          WHERE is_active = true AND (${!restId} OR restaurant_id = ${restId})
        `,
        sql`
          SELECT COALESCE(SUM(amount), 0)::numeric(14,2) AS total_expenses
          FROM expenses
          WHERE expense_date BETWEEN ${startDate} AND ${endDate}
            AND (${!restId} OR restaurant_id = ${restId})
        `,
        sql`
          SELECT oi.item_name, oi.food_type, SUM(oi.quantity)::int AS qty_sold,
                 COALESCE(SUM(oi.line_total), 0)::numeric(14,2) AS revenue
          FROM order_items oi
          JOIN orders o ON oi.order_id = o.id
          WHERE o.status != 'cancelled' AND oi.review_state != 'rejected'
            AND o.created_at::date BETWEEN ${startDate} AND ${endDate}
            AND (${!restId} OR o.restaurant_id = ${restId})
          GROUP BY oi.item_name, oi.food_type
          ORDER BY qty_sold DESC, revenue DESC
          LIMIT 10
        `,
        sql`
          SELECT COALESCE(dc.name, 'Other') AS category_name,
                 SUM(oi.quantity)::int AS qty_sold,
                 COALESCE(SUM(oi.line_total), 0)::numeric(14,2) AS revenue
          FROM order_items oi
          JOIN orders o ON oi.order_id = o.id
          LEFT JOIN menu_items mi ON oi.menu_item_id = mi.id
          LEFT JOIN dish_categories dc ON mi.category_id = dc.id
          WHERE o.status != 'cancelled' AND oi.review_state != 'rejected'
            AND o.created_at::date BETWEEN ${startDate} AND ${endDate}
            AND (${!restId} OR o.restaurant_id = ${restId})
          GROUP BY COALESCE(dc.name, 'Other')
          ORDER BY revenue DESC
        `,
        sql`
          SELECT LOWER(COALESCE(bp.payment_mode, 'cash')) AS mode,
                 COALESCE(SUM(bp.amount), 0)::numeric(14,2) AS total
          FROM bill_payments bp
          JOIN bills b ON bp.bill_id = b.id
          WHERE b.status = 'paid' AND b.bill_date BETWEEN ${startDate} AND ${endDate}
            AND (${!restId} OR b.restaurant_id = ${restId})
          GROUP BY 1
        `,
        sql`
          SELECT TO_CHAR(bill_date::date, 'YYYY-MM-DD') AS bucket,
                 COALESCE(SUM(grand_total), 0)::numeric(14,2) AS inflow,
                 COUNT(*)::int AS bills_count
          FROM bills
          WHERE status = 'paid' AND bill_date BETWEEN ${startDate} AND ${endDate}
            AND (${!restId} OR restaurant_id = ${restId})
          GROUP BY 1
          ORDER BY 1 ASC
          LIMIT 45
        `,
        sql`
          SELECT EXTRACT(HOUR FROM created_at)::int AS hour_of_day,
                 COUNT(*)::int AS orders_count,
                 COALESCE(SUM(grand_total), 0)::numeric(14,2) AS revenue
          FROM bills
          WHERE status = 'paid' AND bill_date BETWEEN ${startDate} AND ${endDate}
            AND (${!restId} OR restaurant_id = ${restId})
          GROUP BY 1
          ORDER BY 1 ASC
        `
      ]);

      const rev = Number(kpiBills[0]?.revenue || 0);
      const cnt = Number(kpiBills[0]?.bills_count || 0);
      const exp = Number(kpiExpenses[0]?.total_expenses || 0);
      const totalTbl = Number(kpiTables[0]?.total_tables || 0);
      const occTbl = Number(kpiTables[0]?.occupied_tables || 0);

      return res.status(200).json({
        success: true,
        stats: {
          revenue: rev,
          today_revenue: Number(todayBills[0]?.today_revenue || 0),
          today_bills: todayBills[0]?.today_bills || 0,
          bills_count: cnt,
          avg_ticket: cnt > 0 ? Math.round((rev / cnt) * 100) / 100 : 0,
          total_tax: Number(kpiBills[0]?.total_tax || 0),
          total_discount: Number(kpiBills[0]?.total_discount || 0),
          total_expenses: exp,
          net_profit: Math.round((rev - exp) * 100) / 100,
          total_orders: kpiOrders[0]?.total_orders || 0,
          qr_orders: kpiOrders[0]?.qr_orders || 0,
          pending_qr_reviews: kpiOrders[0]?.pending_qr_reviews || 0,
          open_orders: kpiOrders[0]?.open_orders || 0,
          total_tables: totalTbl,
          occupied_tables: occTbl,
          reserved_tables: kpiTables[0]?.reserved_tables || 0,
          occupancy_pct: totalTbl > 0 ? Math.round((occTbl / totalTbl) * 100) : 0
        },
        top_dishes: topDishes,
        category_mix: categoryMix,
        payment_mix: paymentMix,
        trend_series: trendSeries,
        hourly_trend: hourlyTrend
      });
    }

    if (action === "sales-report") {
      const bills = await sql`
        SELECT b.*, r.name AS restaurant_name
        FROM bills b
        LEFT JOIN restaurants r ON b.restaurant_id = r.id
        WHERE b.bill_date BETWEEN ${startDate} AND ${endDate}
          AND (${!restId} OR b.restaurant_id = ${restId})
        ORDER BY b.id DESC
        LIMIT 500
      `;
      return res.status(200).json({ success: true, bills });
    }

    if (action === "item-analytics") {
      const items = await sql`
        SELECT oi.item_name, oi.food_type, COALESCE(dc.name, 'Uncategorized') AS category_name,
               SUM(oi.quantity)::int AS qty_sold,
               COALESCE(SUM(oi.line_total), 0)::numeric(14,2) AS gross_sales
        FROM order_items oi
        JOIN orders o ON oi.order_id = o.id
        LEFT JOIN menu_items mi ON oi.menu_item_id = mi.id
        LEFT JOIN dish_categories dc ON mi.category_id = dc.id
        WHERE o.status != 'cancelled' AND oi.review_state != 'rejected'
          AND o.created_at::date BETWEEN ${startDate} AND ${endDate}
          AND (${!restId} OR o.restaurant_id = ${restId})
        GROUP BY oi.item_name, oi.food_type, COALESCE(dc.name, 'Uncategorized')
        ORDER BY qty_sold DESC
        LIMIT 200
      `;
      return res.status(200).json({ success: true, items });
    }

    if (action === "gst-report") {
      const rows = await sql`
        SELECT bill_number, bill_date, customer_name, customer_gstin,
               subtotal, discount_amount, taxable_amount, cgst_amount, sgst_amount,
               tax_amount, service_charge, grand_total, payment_mode, status
        FROM bills
        WHERE bill_date BETWEEN ${startDate} AND ${endDate}
          AND (${!restId} OR restaurant_id = ${restId})
          AND status = 'paid'
        ORDER BY id DESC
        LIMIT 500
      `;
      return res.status(200).json({ success: true, rows });
    }

    return res.status(400).json({ error: `Unknown reports action: ${action}` });
  } catch (err) {
    console.error("Reports API error:", err);
    return res.status(500).json(safeErrorPayload("Reports query failed", err));
  }
});
