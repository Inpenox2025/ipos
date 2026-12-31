const { getSQL } = require("../shared/db");
const { extractAuthToken, verifySessionToken, hashPassword, revokeUserSessions } = require("../shared/authSession");
const { toSafeInt, toSafeNum, toSafeDateStr, canAccessRestaurant, resolveTargetRestaurantId, isSuperadminUser, hasAnyRole, safeErrorPayload } = require("../shared/sqlSafety");
const { withRequestMonitor } = require("../shared/securityMonitor");
const { MODULE_AUDIT_TABLES, ensureAuditColumnsForTables, formatActorDisplayName } = require("../shared/auditTrail");
const {
  ensureCustomerAndLoyaltySchema,
  getOrCreateLoyaltyProgram,
  upsertCustomerProfile,
  getOrCreateLoyaltyCard,
  applyStampsToCard,
  redeemCardReward
} = require("../shared/loyaltyEngine");
const { parsePaginationParams, buildSafeIlikePattern } = require("../shared/pagination");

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

      let portalUsers = [];
      if (hasAnyRole(user, ["storeadmin"])) {
        portalUsers = restId
          ? await sql`
              SELECT u.id, u.staff_id, u.restaurant_id, u.username, u.full_name, u.role, u.email, u.phone, u.is_active, r.name AS restaurant_name
              FROM users u
              LEFT JOIN restaurants r ON u.restaurant_id = r.id
              WHERE u.restaurant_id = ${restId}
                AND (${isSuper} OR LOWER(COALESCE(u.role, '')) NOT IN ('superadmin', 'super_admin'))
              ORDER BY u.id ASC
            `
          : await sql`
              SELECT u.id, u.staff_id, u.restaurant_id, u.username, u.full_name, u.role, u.email, u.phone, u.is_active, r.name AS restaurant_name
              FROM users u
              LEFT JOIN restaurants r ON u.restaurant_id = r.id
              WHERE LOWER(COALESCE(u.role, '')) NOT IN ('superadmin', 'super_admin')
              ORDER BY u.restaurant_id ASC, u.id ASC
            `;
      }

      return res.status(200).json({ success: true, staff: rows, portal_users: portalUsers });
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
      if (!hasAnyRole(user, ["storeadmin"])) {
        return res.status(403).json({ error: "Store Admin or Superadmin access required" });
      }
      const b = req.body || {};
      const staffId = toSafeInt(b.staff_id);
      if (!staffId || !b.username || !b.password || String(b.password).length < 6) {
        return res.status(400).json({ error: "Staff ID, username, and password (min 6 chars) required" });
      }
      const stRows = await sql`SELECT * FROM staff WHERE id = ${staffId} LIMIT 1`;
      if (!stRows.length) return res.status(404).json({ error: "Staff member not found" });
      const st = stRows[0];
      if (!(await canAccessRestaurant(sql, user, st.restaurant_id))) return res.status(403).json({ error: "Access denied" });

      const role = String(b.role || st.role_title || "waiter").toLowerCase().trim();
      if ((role === "superadmin" || role === "super_admin") && !isSuper) {
        return res.status(403).json({ error: "Forbidden role" });
      }

      const existing = await sql`SELECT id, role FROM users WHERE staff_id = ${staffId} LIMIT 1`;
      if (existing.length) {
        if (isSuperadminUser(existing[0]) && !isSuper) {
          return res.status(403).json({ error: "Forbidden" });
        }
        await sql`
          UPDATE users
          SET username = ${String(b.username).trim()}, role = ${role},
              password_hash = ${hashPassword(b.password)}, is_active = true,
              modified_by = ${user.id}, modified_by_name = ${actorName}, modified_at = NOW()
          WHERE id = ${existing[0].id}
        `;
        await revokeUserSessions(sql, existing[0].id, { bumpVersion: true });
      } else {
        await sql`
          INSERT INTO users (restaurant_id, staff_id, username, full_name, password_hash, email, phone, role, is_active, modified_by, modified_by_name, modified_at)
          VALUES (${st.restaurant_id}, ${staffId}, ${String(b.username).trim()}, ${st.full_name}, ${hashPassword(b.password)}, ${st.email}, ${st.phone}, ${role}, true, ${user.id}, ${actorName}, NOW())
        `;
      }
      return res.status(200).json({ success: true, message: "Login credentials enabled for staff member" });
    }

    if (action === "staff-reset-password") {
      if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
      if (!hasAnyRole(user, ["storeadmin"])) {
        return res.status(403).json({ error: "Store Admin or Superadmin access required" });
      }
      const b = req.body || {};
      const staffId = toSafeInt(b.staff_id);
      const userId = toSafeInt(b.user_id);
      const newPw = b.new_password;
      if (!staffId && !userId) {
        return res.status(400).json({ error: "Staff ID or User ID required" });
      }
      if (!newPw || String(newPw).length < 6) {
        return res.status(400).json({ error: "New password must be at least 6 characters" });
      }

      const targetRows = userId
        ? await sql`
            SELECT u.id, u.staff_id, u.restaurant_id, u.username, u.full_name, u.role, u.is_active,
                   s.restaurant_id AS staff_restaurant_id
            FROM users u
            LEFT JOIN staff s ON u.staff_id = s.id
            WHERE u.id = ${userId}
            LIMIT 1
          `
        : await sql`
            SELECT u.id, u.staff_id, u.restaurant_id, u.username, u.full_name, u.role, u.is_active,
                   s.restaurant_id AS staff_restaurant_id
            FROM users u
            LEFT JOIN staff s ON u.staff_id = s.id
            WHERE u.staff_id = ${staffId}
            LIMIT 1
          `;

      if (!targetRows.length) {
        return res.status(404).json({ error: "Portal login account not found for this staff member. Enable portal login first." });
      }
      const targetUser = targetRows[0];
      if (staffId && userId && Number(targetUser.staff_id || 0) !== staffId) {
        return res.status(400).json({ error: "Staff and user account mismatch" });
      }
      if (isSuperadminUser(targetUser) && !isSuper) {
        return res.status(403).json({ error: "Only Superadmin can reset a Superadmin password" });
      }

      const targetRestId = toSafeInt(targetUser.restaurant_id ?? targetUser.staff_restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRestId))) {
        return res.status(403).json({ error: "Access denied for another restaurant's staff" });
      }

      await sql`
        UPDATE users
        SET password_hash = ${hashPassword(newPw)},
            modified_by = ${user.id},
            modified_by_name = ${actorName},
            modified_at = NOW()
        WHERE id = ${targetUser.id}
      `;
      await revokeUserSessions(sql, targetUser.id, { bumpVersion: true });
      return res.status(200).json({
        success: true,
        user_id: targetUser.id,
        username: targetUser.username,
        message: `Password reset for "${targetUser.username}" and active sessions revoked`
      });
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

    // 2. CUSTOMERS CRM & LOYALTY CARDS
    if (action === "customers-list") {
      await ensureCustomerAndLoyaltySchema(sql);
      const searchPat = buildSafeIlikePattern(req) || "";
      const noSearch = !searchPat;
      const filter = String(req.query.filter || "all").toLowerCase();
      const targetRestId = restId || 1;
      const program = await getOrCreateLoyaltyProgram(sql, targetRestId);
      const lapseDays = toSafeInt(program.lapse_reminder_days, 21);

      const rows = await sql`
        SELECT c.*,
               r.name AS restaurant_name,
               lc.id AS card_id,
               lc.card_code,
               lc.card_token,
               COALESCE(lc.stamps_count, 0) AS stamps_count,
               COALESCE(lc.lifetime_stamps, 0) AS lifetime_stamps,
               COALESCE(lc.rewards_available, 0) AS rewards_available,
               COALESCE(lc.rewards_redeemed, 0) AS rewards_redeemed,
               lc.referral_code AS card_referral_code,
               COALESCE(lc.review_submitted, false) AS review_submitted,
               lc.wallet_platform,
               lc.last_reminded_at,
               COALESCE(lc.reminder_count, 0) AS reminder_count,
               COALESCE(lp.stamps_required, 6) AS stamps_required,
               COALESCE(lp.reward_type, 'free_item') AS reward_type,
               COALESCE(lp.reward_item_name, 'Free Signature Biryani') AS reward_item_name,
               COALESCE(lp.reward_value, 0) AS reward_value,
               lp.reward_description,
               COALESCE(lp.lapse_reminder_days, ${lapseDays}) AS lapse_reminder_days,
               CASE
                 WHEN COALESCE(lc.last_visit_at, c.last_visit_at) IS NOT NULL
                 THEN GREATEST(0, EXTRACT(DAY FROM (NOW() - COALESCE(lc.last_visit_at, c.last_visit_at)))::int)
                 ELSE NULL
               END AS days_since_visit
        FROM customers c
        LEFT JOIN restaurants r ON c.restaurant_id = r.id
        LEFT JOIN loyalty_cards lc ON lc.customer_id = c.id AND lc.restaurant_id = c.restaurant_id
        LEFT JOIN loyalty_programs lp ON lp.restaurant_id = c.restaurant_id
        WHERE (${!restId} OR c.restaurant_id = ${restId || 0})
          AND (${noSearch} OR c.name ILIKE ${searchPat} OR c.phone ILIKE ${searchPat} OR c.email ILIKE ${searchPat} OR lc.card_code ILIKE ${searchPat})
        ORDER BY c.total_spent DESC NULLS LAST, c.id DESC
        LIMIT 250
      `;

      const enriched = rows.map((row) => ({
        ...row,
        needs_reminder: row.days_since_visit !== null && Number(row.days_since_visit) >= Number(row.lapse_reminder_days || 21)
      }));

      const filtered =
        filter === "overdue"
          ? enriched.filter((x) => x.needs_reminder)
          : filter === "rewards"
            ? enriched.filter((x) => Number(x.rewards_available || 0) > 0)
            : enriched;

      return res.status(200).json({
        success: true,
        program,
        customers: filtered,
        summary: {
          total_customers: enriched.length,
          active_cards: enriched.filter((x) => Boolean(x.card_code)).length,
          rewards_ready: enriched.reduce((s, x) => s + Number(x.rewards_available || 0), 0),
          overdue_regulars: enriched.filter((x) => x.needs_reminder).length
        }
      });
    }

    if (action === "customer-lookup") {
      await ensureCustomerAndLoyaltySchema(sql);
      const targetRest = isSuper ? (toSafeInt(req.query.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      const phone = String(req.query.phone || "").trim();
      if (phone.length < 4) return res.status(200).json({ success: true, customer: null });

      const rows = await sql`
        SELECT c.*, lc.id AS card_id, lc.card_code, lc.card_token,
               COALESCE(lc.stamps_count, 0) AS stamps_count,
               COALESCE(lc.rewards_available, 0) AS rewards_available,
               COALESCE(lc.lifetime_stamps, 0) AS lifetime_stamps,
               COALESCE(lp.stamps_required, 6) AS stamps_required,
               COALESCE(lp.reward_type, 'free_item') AS reward_type,
               COALESCE(lp.reward_item_name, 'Free Signature Biryani') AS reward_item_name,
               COALESCE(lp.reward_value, 0) AS reward_value,
               lp.reward_description
        FROM customers c
        LEFT JOIN loyalty_cards lc ON lc.customer_id = c.id AND lc.restaurant_id = c.restaurant_id
        LEFT JOIN loyalty_programs lp ON lp.restaurant_id = c.restaurant_id
        WHERE c.restaurant_id = ${targetRest} AND (c.phone = ${phone} OR c.phone LIKE ${`%${phone}`})
        ORDER BY c.id DESC
        LIMIT 1
      `;
      return res.status(200).json({ success: true, customer: rows[0] || null });
    }

    if (action === "customer-save") {
      await ensureCustomerAndLoyaltySchema(sql);
      const b = req.body || {};
      const targetRest = isSuper ? (toSafeInt(b.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRest))) return res.status(403).json({ error: "Access denied" });
      if (!b.name || !b.phone) return res.status(400).json({ error: "Name and phone required" });

      const saved = await upsertCustomerProfile(sql, targetRest, {
        id: toSafeInt(b.id),
        name: b.name,
        phone: b.phone,
        email: b.email || null,
        birthday: b.birthday || null,
        anniversary: b.anniversary || null,
        address: b.address || null,
        gstin: b.gstin || null,
        tags: b.tags || null,
        notes: b.notes || null,
        visitIncrement: 0,
        spentIncrement: 0
      });

      let card = null;
      if (b.issue_loyalty_card !== false) {
        const cardRes = await getOrCreateLoyaltyCard(sql, targetRest, saved.id);
        card = cardRes.card;
      }
      return res.status(200).json({
        success: true,
        customer: saved,
        card,
        message: b.id ? "Customer details updated & synced with loyalty card" : "Customer saved & loyalty card issued"
      });
    }

    if (action === "customer-history") {
      await ensureCustomerAndLoyaltySchema(sql);
      const cid = toSafeInt(req.query.id);
      if (!cid) return res.status(400).json({ error: "Customer ID required" });
      const custRows = await sql`SELECT * FROM customers WHERE id = ${cid} LIMIT 1`;
      if (!custRows.length) return res.status(404).json({ error: "Customer not found" });
      const c = custRows[0];
      if (!(await canAccessRestaurant(sql, user, c.restaurant_id))) return res.status(403).json({ error: "Access denied" });

      const [bills, cards, txs, program] = await Promise.all([
        sql`SELECT id, bill_number, bill_date, grand_total, payment_mode, table_code FROM bills WHERE restaurant_id = ${c.restaurant_id} AND customer_phone = ${c.phone} ORDER BY id DESC LIMIT 20`,
        sql`SELECT * FROM loyalty_cards WHERE customer_id = ${c.id} LIMIT 1`,
        sql`SELECT * FROM loyalty_transactions WHERE customer_id = ${c.id} ORDER BY id DESC LIMIT 25`,
        getOrCreateLoyaltyProgram(sql, c.restaurant_id)
      ]);
      return res.status(200).json({ success: true, customer: c, bills, card: cards[0] || null, transactions: txs, program });
    }

    if (action === "loyalty-config-get") {
      const targetRest = isSuper ? (toSafeInt(req.query.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      const [program, menuItems] = await Promise.all([
        getOrCreateLoyaltyProgram(sql, targetRest),
        sql`SELECT id, name, price, food_type FROM menu_items WHERE restaurant_id = ${targetRest} AND is_active = true ORDER BY name ASC LIMIT 300`.catch(() => [])
      ]);
      return res.status(200).json({ success: true, program, menu_items: menuItems });
    }

    if (action === "loyalty-config-save") {
      await ensureCustomerAndLoyaltySchema(sql);
      const b = req.body || {};
      const targetRest = isSuper ? (toSafeInt(b.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRest))) return res.status(403).json({ error: "Access denied" });
      await getOrCreateLoyaltyProgram(sql, targetRest);

      const allowedTypes = new Set(["free_item", "flat_discount", "percent_discount", "custom_gift"]);
      const rType = allowedTypes.has(String(b.reward_type || "")) ? String(b.reward_type) : "free_item";
      const rVal = Math.max(0, toSafeNum(b.reward_value, 0));
      const rMenuId = toSafeInt(b.reward_menu_item_id);
      const rDesc = b.reward_description ? String(b.reward_description).trim().slice(0, 300) : null;
      const revBonus = Math.max(0, Math.min(5, b.review_bonus_stamps !== undefined ? toSafeInt(b.review_bonus_stamps, 1) : 1));
      const refBonus = Math.max(0, Math.min(5, b.referral_bonus_stamps !== undefined ? toSafeInt(b.referral_bonus_stamps, 1) : 1));
      let rName = String(b.reward_item_name || "").trim();
      if (!rName) {
        if (rType === "flat_discount" && rVal > 0) rName = `₹${rVal} OFF Bill`;
        else if (rType === "percent_discount" && rVal > 0) rName = `${rVal}% OFF Total Bill`;
        else rName = "Free Signature Biryani";
      }

      const updated = await sql`
        UPDATE loyalty_programs
        SET program_name = ${String(b.program_name || "Royal Biryani Club").trim()},
            card_title = ${String(b.card_title || "Loyalty Card").trim()},
            stamps_required = ${Math.max(1, Math.min(20, toSafeInt(b.stamps_required, 6)))},
            reward_type = ${rType},
            reward_item_name = ${rName},
            reward_value = ${rVal},
            reward_menu_item_id = ${rMenuId},
            reward_description = ${rDesc},
            review_bonus_stamps = ${revBonus},
            referral_bonus_stamps = ${refBonus},
            min_bill_amount = ${Math.max(0, toSafeNum(b.min_bill_amount, 0))},
            visit_cadence_days = ${Math.max(1, toSafeInt(b.visit_cadence_days, 14))},
            lapse_reminder_days = ${Math.max(1, toSafeInt(b.lapse_reminder_days, 21))},
            google_review_url = ${b.google_review_url || null},
            latitude = ${toSafeNum(b.latitude, 16.8364)},
            longitude = ${toSafeNum(b.longitude, 82.0258)},
            radius_meters = ${Math.max(50, toSafeInt(b.radius_meters, 250))},
            card_theme_color = ${b.card_theme_color || "#991b1b"},
            card_accent_color = ${b.card_accent_color || "#f59e0b"},
            is_active = ${b.is_active !== false},
            updated_at = NOW()
        WHERE restaurant_id = ${targetRest}
        RETURNING *
      `;
      return res.status(200).json({ success: true, program: updated[0], message: "Loyalty program & reward rules saved!" });
    }

    if (action === "loyalty-stamp") {
      await ensureCustomerAndLoyaltySchema(sql);
      const b = req.body || {};
      const customerId = toSafeInt(b.customer_id);
      if (!customerId) return res.status(400).json({ error: "Customer ID required" });
      const custRows = await sql`SELECT * FROM customers WHERE id = ${customerId} LIMIT 1`;
      if (!custRows.length) return res.status(404).json({ error: "Customer not found" });
      const cust = custRows[0];
      if (!(await canAccessRestaurant(sql, user, cust.restaurant_id))) return res.status(403).json({ error: "Access denied" });

      const { card } = await getOrCreateLoyaltyCard(sql, cust.restaurant_id, cust.id);
      const resStamp = await applyStampsToCard(sql, {
        restaurantId: cust.restaurant_id,
        cardId: card.id,
        stampsDelta: Math.max(1, Math.min(10, toSafeInt(b.stamps, 1))),
        txType: "manual_stamp",
        notes: b.notes || "Manual stamp awarded at counter",
        actorId: user.id,
        actorName,
        touchVisit: true
      });
      return res.status(200).json({
        success: true,
        card: resStamp.card,
        message: resStamp.newlyEarnedRewards > 0
          ? `🎉 Stamp added! ${cust.name} unlocked ${resStamp.program.reward_item_name}!`
          : `Stamp added (${resStamp.card.stamps_count}/${resStamp.program.stamps_required})`
      });
    }

    if (action === "loyalty-redeem") {
      await ensureCustomerAndLoyaltySchema(sql);
      const b = req.body || {};
      const cardId = toSafeInt(b.card_id);
      const customerId = toSafeInt(b.customer_id);
      const targetRest = isSuper ? (toSafeInt(b.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      let cardRow = null;
      if (cardId) {
        const cr = await sql`SELECT * FROM loyalty_cards WHERE id = ${cardId} LIMIT 1`;
        cardRow = cr[0] || null;
      } else if (customerId) {
        const cr = await sql`SELECT * FROM loyalty_cards WHERE customer_id = ${customerId} AND restaurant_id = ${targetRest} LIMIT 1`;
        cardRow = cr[0] || null;
      }
      if (!cardRow) return res.status(404).json({ error: "Loyalty card not found" });
      if (!(await canAccessRestaurant(sql, user, cardRow.restaurant_id))) return res.status(403).json({ error: "Access denied" });

      const red = await redeemCardReward(sql, {
        restaurantId: cardRow.restaurant_id,
        cardId: cardRow.id,
        actorId: user.id,
        actorName,
        notes: b.notes || "Reward redeemed at counter"
      });
      return res.status(200).json({
        success: true,
        card: red.card,
        message: `🎁 Redeemed 1x ${red.program.reward_item_name}! Remaining rewards: ${red.card.rewards_available}`
      });
    }

    if (action === "loyalty-run-lapsed-reminders" || action === "loyalty-send-reminder") {
      await ensureCustomerAndLoyaltySchema(sql);
      const b = req.body || {};
      const targetRest = isSuper ? (toSafeInt(b.restaurant_id) || restId || 1) : toSafeInt(user.restaurant_id);
      if (!(await canAccessRestaurant(sql, user, targetRest))) return res.status(403).json({ error: "Access denied" });
      const program = await getOrCreateLoyaltyProgram(sql, targetRest);
      const lapseDays = toSafeInt(program.lapse_reminder_days, 21);
      const singleCardId = toSafeInt(b.card_id);

      const candidates = singleCardId
        ? await sql`
            SELECT lc.*, c.name AS customer_name
            FROM loyalty_cards lc
            JOIN customers c ON lc.customer_id = c.id
            WHERE lc.id = ${singleCardId} AND lc.restaurant_id = ${targetRest}
          `
        : await sql`
            SELECT lc.*, c.name AS customer_name
            FROM loyalty_cards lc
            JOIN customers c ON lc.customer_id = c.id
            WHERE lc.restaurant_id = ${targetRest}
              AND lc.last_visit_at IS NOT NULL
              AND EXTRACT(DAY FROM (NOW() - lc.last_visit_at)) >= ${lapseDays}
              AND (lc.last_reminded_at IS NULL OR lc.last_reminded_at < NOW() - INTERVAL '7 days')
          `;

      for (const c of candidates) {
        await sql`
          UPDATE loyalty_cards
          SET last_reminded_at = NOW(), reminder_count = COALESCE(reminder_count, 0) + 1
          WHERE id = ${c.id}
        `;
        await sql`
          INSERT INTO loyalty_transactions (
            restaurant_id, card_id, customer_id, tx_type, stamps_delta, rewards_delta, notes, created_by, created_by_name
          ) VALUES (
            ${targetRest}, ${c.id}, ${c.customer_id}, 'lapse_reminder_sent', 0, 0,
            ${`Automated ${lapseDays}-day visit reminder queued for Wallet card (${c.stamps_count}/${program.stamps_required} stamps)`},
            ${user.id}, ${actorName}
          )
        `;
      }

      return res.status(200).json({
        success: true,
        reminded_count: candidates.length,
        message: candidates.length > 0
          ? `Sent wallet pass come-back reminder to ${candidates.length} regular guest(s) overdue ${lapseDays}+ days (zero SMS/WhatsApp cost).`
          : `All regular guests visited within the last ${lapseDays} days — no reminders needed.`
      });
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
      const id = toSafeInt(b.id || req.query.id);
      if (id) {
        const cur = await sql`SELECT restaurant_id FROM expenses WHERE id = ${id} LIMIT 1`;
        if (!cur.length) return res.status(404).json({ error: "Expense not found" });
        if (!(await canAccessRestaurant(sql, user, cur[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });
        await sql`
          UPDATE expenses
          SET category = ${b.category || "Kitchen Supplies"},
              description = ${String(b.description).trim()},
              amount = ${toSafeNum(b.amount, 0)},
              payment_mode = ${b.payment_mode || "cash"},
              expense_date = ${toSafeDateStr(b.expense_date, new Date().toISOString().slice(0, 10))}
          WHERE id = ${id}
        `;
        return res.status(200).json({ success: true, message: "Expense updated" });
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
