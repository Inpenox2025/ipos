const crypto = require("node:crypto");
const { getSQL } = require("../shared/db");
const { extractAuthToken, verifySessionToken } = require("../shared/authSession");
const { parsePaginationParams, buildPaginationMeta, buildSafeIlikePattern } = require("../shared/pagination");
const { toSafeInt, toSafeNum, canAccessRestaurant, resolveTargetRestaurantId, isSuperadminUser, safeErrorPayload } = require("../shared/sqlSafety");
const { withRequestMonitor } = require("../shared/securityMonitor");
const { MODULE_AUDIT_TABLES, ensureAuditColumnsForTables, formatActorDisplayName } = require("../shared/auditTrail");
const {
  ensureCustomerAndLoyaltySchema,
  getOrCreateLoyaltyProgram,
  upsertCustomerProfile,
  getOrCreateLoyaltyCard,
  applyStampsToCard,
  processLoyaltyOnBillSettlement
} = require("../shared/loyaltyEngine");

function buildGoogleWalletSaveUrl(program, card, restaurant, custName, origin) {
  const issuerId = String(process.env.GOOGLE_WALLET_ISSUER_ID || "").trim();
  const saRaw = String(process.env.GOOGLE_WALLET_SERVICE_ACCOUNT_JSON || "").trim();
  if (!issuerId || !saRaw) return null;
  try {
    const sa = JSON.parse(saRaw);
    if (!sa.client_email || !sa.private_key) return null;
    const classId = `${issuerId}.ipos_rest_${restaurant.id}`;
    const objectId = `${issuerId}.card_${card.card_code.replace(/[^A-Za-z0-9_]/g, "_")}`;
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
    const claims = {
      iss: sa.client_email,
      aud: "google",
      typ: "savetowallet",
      iat: Math.floor(Date.now() / 1000),
      origins: origin ? [origin] : [],
      payload: {
        loyaltyClasses: [{
          id: classId,
          issuerName: restaurant.name || "Sree Akshaya Inn",
          programName: program.program_name || "Royal Biryani Club",
          reviewStatus: "UNDER_REVIEW",
          hexBackgroundColor: program.card_theme_color || "#991b1b"
        }],
        loyaltyObjects: [{
          id: objectId,
          classId,
          state: "ACTIVE",
          accountId: card.card_code,
          accountName: custName || "VIP Guest",
          barcode: { type: "QR_CODE", value: `${origin || ""}/card.html?c=${encodeURIComponent(card.card_code)}&t=${encodeURIComponent(card.card_token)}` },
          loyaltyPoints: {
            label: `Stamps (${program.stamps_required || 6} = ${program.reward_item_name || "Free Biryani"})`,
            balance: { int: Number(card.stamps_count || 0) }
          }
        }]
      }
    };
    const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(`${header}.${body}`);
    const sig = signer.sign(sa.private_key, "base64url");
    return `https://pay.google.com/gp/v/save/${header}.${body}.${sig}`;
  } catch (_) {
    return null;
  }
}

function buildSamsungWalletSaveUrl(program, card, restaurant, custName, origin) {
  const cardId = String(process.env.SAMSUNG_WALLET_CARD_ID || "").trim();
  const partnerId = String(process.env.SAMSUNG_WALLET_PARTNER_ID || "").trim();
  const privKeyRaw = String(process.env.SAMSUNG_WALLET_PRIVATE_KEY_PEM || "").trim().replace(/\\n/g, "\n");
  if (!cardId || !partnerId || !privKeyRaw) return null;
  try {
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", ver: 3 })).toString("base64url");
    const required = Number(program.stamps_required || 6);
    const stamps = Number(card.stamps_count || 0);
    const nowMs = Date.now();
    const passUrl = `${origin || ""}/card.html?c=${encodeURIComponent(card.card_code)}&t=${encodeURIComponent(card.card_token)}`;
    const claims = {
      iss: partnerId,
      iat: Math.floor(nowMs / 1000),
      jti: `${partnerId}-${card.card_code}-${nowMs}`,
      data: {
        card: {
          type: "LOYALTY",
          subType: "MEMBERSHIP",
          data: [{
            refId: card.card_code,
            createdAt: nowMs,
            updatedAt: nowMs,
            language: "en",
            attributes: {
              title: program.program_name || "Royal Biryani Club",
              subtitle: restaurant.name || "Sree Akshaya Inn",
              memberName: custName || "VIP Guest",
              membershipNumber: card.card_code,
              points: `${stamps}/${required} Stamps`,
              reward: program.reward_item_name || "Free Signature Biryani",
              referralUrl: `${origin || ""}/card.html?ref=${encodeURIComponent(card.referral_code || "")}`,
              reviewUrl: program.google_review_url || "",
              bgColor: program.card_theme_color || "#991b1b"
            },
            barcode: {
              type: "QR_CODE",
              value: passUrl
            }
          }]
        }
      }
    };
    const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(`${header}.${body}`);
    const sig = signer.sign(privKeyRaw, "base64url");
    return `https://a.swallet.link/atw/v1/${encodeURIComponent(cardId)}#cdata=${header}.${body}.${sig}`;
  } catch (_) {
    return null;
  }
}

function buildApplePassDescriptor(program, card, restaurant, custName, origin) {
  const required = Number(program.stamps_required || 6);
  const stamps = Number(card.stamps_count || 0);
  const rewardsReady = Number(card.rewards_available || 0);
  const restName = restaurant.name || "Sree Akshaya Inn";
  const passUrl = `${origin || ""}/card.html?c=${encodeURIComponent(card.card_code)}&t=${encodeURIComponent(card.card_token)}`;
  const refUrl = `${origin || ""}/card.html?ref=${encodeURIComponent(card.referral_code || "")}`;
  const pass = {
    formatVersion: 1,
    passTypeIdentifier: String(process.env.APPLE_PASS_TYPE_ID || "pass.com.ipos.loyalty"),
    teamIdentifier: String(process.env.APPLE_PASS_TEAM_ID || "IPOS000000"),
    serialNumber: card.card_code,
    organizationName: restName,
    description: program.card_title || program.program_name || "Royal Biryani Club",
    backgroundColor: program.card_theme_color || "#991b1b",
    foregroundColor: "#ffffff",
    labelColor: program.card_accent_color || "#f59e0b",
    barcode: {
      format: "PKBarcodeFormatQR",
      message: passUrl,
      messageEncoding: "iso-8859-1"
    },
    barcodes: [{
      format: "PKBarcodeFormatQR",
      message: passUrl,
      messageEncoding: "iso-8859-1"
    }],
    storeCard: {
      headerFields: [{ key: "stamps", label: "STAMPS", value: `${stamps} / ${required}` }],
      primaryFields: [{ key: "reward", label: "CLUB REWARD", value: program.reward_item_name || "Free Signature Biryani" }],
      secondaryFields: [
        { key: "member", label: "MEMBER", value: custName || "VIP Guest" },
        { key: "code", label: "CARD NO", value: card.card_code }
      ],
      auxiliaryFields: [
        { key: "ready", label: "FREE REWARDS", value: `${rewardsReady} ready` }
      ],
      backFields: [
        { key: "how", label: "HOW IT WORKS", value: `Collect ${required} stamps (${program.visit_cadence_days || 14}-day reminder cadence) to unlock ${program.reward_item_name || "Free Signature Biryani"}.` },
        { key: "review", label: "GOOGLE REVIEW BONUS (+1 STAMP)", value: program.google_review_url || passUrl },
        { key: "invite", label: "INVITE FRIENDS (BOTH GET +1 STAMP)", value: refUrl }
      ]
    }
  };
  if (program.latitude != null && program.longitude != null) {
    pass.locations = [{
      latitude: Number(program.latitude),
      longitude: Number(program.longitude),
      relevantText: `You're near ${restName}! Open your Loyalty Pass (${stamps}/${required} stamps) toward ${program.reward_item_name || "Free Biryani"}.`
    }];
  }
  return pass;
}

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
  const action = String(req.query.action || req.body?.action || "pending-bills").toLowerCase();

  try {
    // ═══════════════ PUBLIC LOYALTY WALLET CARD ROUTES ═══════════════
    if (action === "public-loyalty-card") {
      const sql = getSQL();
      await ensureCustomerAndLoyaltySchema(sql);
      const cardCode = String(req.query.c || req.query.card_code || "").trim();
      const cardToken = String(req.query.t || req.query.token || "").trim();
      const refCode = String(req.query.ref || "").trim();
      const restParam = toSafeInt(req.query.r || req.query.restaurant_id);

      // Invite / referral preview when ?ref= is opened by a friend
      if (refCode && !cardCode) {
        const refRows = await sql`
          SELECT lc.referral_code, lc.restaurant_id, c.name AS referrer_name,
                 r.name AS restaurant_name, r.city, r.address, r.phone, r.slug
          FROM loyalty_cards lc
          JOIN customers c ON lc.customer_id = c.id
          JOIN restaurants r ON lc.restaurant_id = r.id
          WHERE UPPER(lc.referral_code) = UPPER(${refCode})
          LIMIT 1
        `;
        if (!refRows.length) return res.status(404).json({ error: "Referral link not found or expired." });
        const rr = refRows[0];
        const prog = await getOrCreateLoyaltyProgram(sql, rr.restaurant_id);
        return res.status(200).json({
          success: true,
          mode: "referral_invite",
          restaurant: { id: rr.restaurant_id, name: rr.restaurant_name, city: rr.city, address: rr.address, phone: rr.phone, slug: rr.slug },
          program: prog,
          referral: {
            referral_code: rr.referral_code,
            invited_by: String(rr.referrer_name || "A friend").split(" ")[0]
          }
        });
      }

      if (!cardCode) {
        const restRows = restParam
          ? await sql`SELECT id, name, city, address, phone, slug FROM restaurants WHERE id = ${restParam} AND is_active = true LIMIT 1`
          : await sql`SELECT id, name, city, address, phone, slug FROM restaurants WHERE is_active = true ORDER BY id ASC LIMIT 1`;
        if (!restRows.length) return res.status(404).json({ error: "Restaurant not found" });
        const prog = await getOrCreateLoyaltyProgram(sql, restRows[0].id);
        return res.status(200).json({
          success: true,
          mode: "join",
          restaurant: restRows[0],
          program: prog
        });
      }

      const cardRows = await sql`
        SELECT lc.*, c.name AS customer_name, c.phone AS customer_phone,
               r.name AS restaurant_name, r.city, r.address, r.phone AS restaurant_phone, r.slug
        FROM loyalty_cards lc
        JOIN customers c ON lc.customer_id = c.id
        JOIN restaurants r ON lc.restaurant_id = r.id
        WHERE UPPER(lc.card_code) = UPPER(${cardCode})
        LIMIT 1
      `;
      if (!cardRows.length || !cardToken || cardRows[0].card_token !== cardToken) {
        return res.status(403).json({ error: "Valid loyalty card link is required. Scan the QR code on your bill receipt." });
      }
      const c = cardRows[0];
      const prog = await getOrCreateLoyaltyProgram(sql, c.restaurant_id);
      const txs = await sql`
        SELECT tx_type, stamps_delta, rewards_delta, notes, created_at
        FROM loyalty_transactions
        WHERE card_id = ${c.id}
        ORDER BY id DESC
        LIMIT 12
      `;

      const lastVisitMs = c.last_visit_at ? new Date(c.last_visit_at).getTime() : Date.now();
      const daysSinceVisit = Math.max(0, Math.floor((Date.now() - lastVisitMs) / 86400000));
      const lapseDays = toSafeInt(prog.lapse_reminder_days, 21);
      const isOverdue = daysSinceVisit >= lapseDays;

      const googleReady = Boolean(process.env.GOOGLE_WALLET_ISSUER_ID && process.env.GOOGLE_WALLET_SERVICE_ACCOUNT_JSON);
      const samsungReady = Boolean(process.env.SAMSUNG_WALLET_CARD_ID && process.env.SAMSUNG_WALLET_PARTNER_ID && process.env.SAMSUNG_WALLET_PRIVATE_KEY_PEM);
      const appleReady = Boolean(process.env.APPLE_PASS_TYPE_ID && process.env.APPLE_PASS_TEAM_ID && process.env.APPLE_PASS_CERT_PEM);
      const proto = String(req.headers?.["x-forwarded-proto"] || "https");
      const host = String(req.headers?.host || "");
      const origin = host ? `${proto}://${host}` : "";
      const restInfo = { id: c.restaurant_id, name: c.restaurant_name };
      const googleSaveUrl = googleReady ? buildGoogleWalletSaveUrl(prog, c, restInfo, c.customer_name, origin) : null;
      const samsungSaveUrl = samsungReady ? buildSamsungWalletSaveUrl(prog, c, restInfo, c.customer_name, origin) : null;
      const applePassSpecUrl = `/api/pos?action=public-loyalty-apple-pass&c=${encodeURIComponent(c.card_code)}&t=${encodeURIComponent(c.card_token)}`;

      return res.status(200).json({
        success: true,
        mode: "card",
        restaurant: { id: c.restaurant_id, name: c.restaurant_name, city: c.city, address: c.address, phone: c.restaurant_phone, slug: c.slug },
        program: prog,
        card: {
          id: c.id,
          card_code: c.card_code,
          card_token: c.card_token,
          customer_name: c.customer_name,
          stamps_count: Number(c.stamps_count || 0),
          lifetime_stamps: Number(c.lifetime_stamps || 0),
          rewards_available: Number(c.rewards_available || 0),
          rewards_redeemed: Number(c.rewards_redeemed || 0),
          referral_code: c.referral_code,
          review_submitted: Boolean(c.review_submitted),
          last_visit_at: c.last_visit_at,
          last_reminded_at: c.last_reminded_at,
          days_since_visit: daysSinceVisit,
          is_overdue: isOverdue,
          overdue_message: isOverdue
            ? `We miss you! You haven't visited in ${daysSinceVisit} days — drop by soon for Stamp #${Number(c.stamps_count || 0) + 1} toward your ${prog.reward_item_name}!`
            : null,
          push_enabled: Boolean(c.push_subscription_json)
        },
        transactions: txs,
        wallet_capabilities: {
          google_wallet_ready: Boolean(googleSaveUrl),
          google_wallet_save_url: googleSaveUrl,
          samsung_wallet_ready: Boolean(samsungSaveUrl),
          samsung_wallet_save_url: samsungSaveUrl,
          apple_pkpass_ready: appleReady,
          apple_pass_spec_url: applePassSpecUrl
        }
      });
    }

    if (action === "public-loyalty-apple-pass") {
      if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
      const sql = getSQL();
      await ensureCustomerAndLoyaltySchema(sql);
      const cardCode = String(req.query?.c || "").trim();
      const cardToken = String(req.query?.t || "").trim();
      const rows = await sql`
        SELECT lc.*, c.name AS customer_name, r.name AS restaurant_name
        FROM loyalty_cards lc
        JOIN customers c ON lc.customer_id = c.id
        JOIN restaurants r ON lc.restaurant_id = r.id
        WHERE UPPER(lc.card_code) = UPPER(${cardCode})
        LIMIT 1
      `;
      if (!rows.length || !cardToken || rows[0].card_token !== cardToken) {
        return res.status(403).json({ error: "Valid loyalty card token is required" });
      }
      const c = rows[0];
      const prog = await getOrCreateLoyaltyProgram(sql, c.restaurant_id);
      const proto = String(req.headers?.["x-forwarded-proto"] || "https");
      const host = String(req.headers?.host || "");
      const origin = host ? `${proto}://${host}` : "";
      const passJson = buildApplePassDescriptor(prog, c, { id: c.restaurant_id, name: c.restaurant_name }, c.customer_name, origin);
      const appleSigned = Boolean(process.env.APPLE_PASS_TYPE_ID && process.env.APPLE_PASS_TEAM_ID && process.env.APPLE_PASS_CERT_PEM);
      if (String(req.query?.download || "") === "1" && typeof res.setHeader === "function") {
        const safeName = String(c.card_code || "loyalty").replace(/[^A-Za-z0-9_-]/g, "_");
        res.setHeader("Content-Disposition", `attachment; filename="loyalty-${safeName}.pass.json"`);
      }
      return res.status(200).json({
        success: true,
        signed_pkpass_ready: appleSigned,
        signing_note: appleSigned
          ? "Apple Wallet PassType certificate is active."
          : "Unsigned pass.json descriptor ready; configure APPLE_PASS_TYPE_ID, APPLE_PASS_TEAM_ID, and APPLE_PASS_CERT_PEM for native .pkpass signing, or use Add to Home Screen for instant pass & alerts.",
        pass_json: passJson
      });
    }

    if (action === "public-loyalty-join") {
      if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
      const sql = getSQL();
      await ensureCustomerAndLoyaltySchema(sql);
      const b = req.body || {};
      const restId = toSafeInt(b.restaurant_id, 1);
      const name = String(b.name || "").trim();
      const phone = String(b.phone || "").trim();
      const email = b.email ? String(b.email).trim() : null;
      const refCode = b.referral_code ? String(b.referral_code).trim() : null;
      if (!name || phone.length < 7) {
        return res.status(400).json({ error: "Please enter your name and valid mobile number." });
      }

      const cust = await upsertCustomerProfile(sql, restId, { name, phone, email, visitIncrement: 0, spentIncrement: 0 });
      const { card, created } = await getOrCreateLoyaltyCard(sql, restId, cust.id);
      let finalCard = card;
      let referralApplied = false;

      if (refCode && created) {
        const refRows = await sql`
          SELECT * FROM loyalty_cards
          WHERE UPPER(referral_code) = UPPER(${refCode}) AND restaurant_id = ${restId} AND customer_id != ${cust.id}
          LIMIT 1
        `;
        if (refRows.length && !finalCard.referred_by_card_id) {
          const prog = await getOrCreateLoyaltyProgram(sql, restId);
          const refBonus = prog.referral_bonus_stamps !== undefined && prog.referral_bonus_stamps !== null
            ? Math.max(0, toSafeInt(prog.referral_bonus_stamps, 1))
            : 1;
          const referrer = refRows[0];
          await sql`UPDATE loyalty_cards SET referred_by_card_id = ${referrer.id} WHERE id = ${finalCard.id}`;
          if (refBonus > 0) {
            await applyStampsToCard(sql, {
              restaurantId: restId,
              cardId: referrer.id,
              stampsDelta: refBonus,
              txType: "referral_bonus",
              notes: `Friend ${name} joined via your invite — +${refBonus} Free Stamp(s)!`
            });
            const friendStamp = await applyStampsToCard(sql, {
              restaurantId: restId,
              cardId: finalCard.id,
              stampsDelta: refBonus,
              txType: "friend_welcome_bonus",
              notes: `Welcome bonus via friend referral (${referrer.referral_code}) — +${refBonus} Free Stamp(s)!`
            });
            finalCard = friendStamp.card;
            referralApplied = true;
          }
        }
      }

      return res.status(200).json({
        success: true,
        card_code: finalCard.card_code,
        card_token: finalCard.card_token,
        referral_applied: referralApplied,
        message: referralApplied
          ? "Loyalty card created & BOTH you and your friend earned +1 Free Stamp!"
          : created
            ? "Your Royal Loyalty Card is ready! Add it to your phone or wallet."
            : "Found your existing loyalty card!"
      });
    }

    if (action === "public-loyalty-claim-review") {
      if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
      const sql = getSQL();
      await ensureCustomerAndLoyaltySchema(sql);
      const b = req.body || {};
      const cardCode = String(b.card_code || "").trim();
      const cardToken = String(b.card_token || "").trim();
      const rows = await sql`
        SELECT * FROM loyalty_cards WHERE UPPER(card_code) = UPPER(${cardCode}) LIMIT 1
      `;
      if (!rows.length || !cardToken || rows[0].card_token !== cardToken) {
        return res.status(403).json({ error: "Invalid card credentials" });
      }
      const c = rows[0];
      if (c.review_submitted) {
        return res.status(400).json({ error: "Google Review bonus stamp has already been claimed on this card." });
      }
      const prog = await getOrCreateLoyaltyProgram(sql, c.restaurant_id);
      const revBonus = prog.review_bonus_stamps !== undefined && prog.review_bonus_stamps !== null
        ? Math.max(0, toSafeInt(prog.review_bonus_stamps, 1))
        : 1;
      await sql`
        UPDATE loyalty_cards SET review_submitted = true, review_rewarded_at = NOW() WHERE id = ${c.id}
      `;
      const resStamp = revBonus > 0
        ? await applyStampsToCard(sql, {
            restaurantId: c.restaurant_id,
            cardId: c.id,
            stampsDelta: revBonus,
            txType: "google_review_bonus",
            notes: `Google Review shared — +${revBonus} Free Stamp(s)!`
          })
        : { card: c };
      return res.status(200).json({
        success: true,
        stamps_count: resStamp.card.stamps_count,
        rewards_available: resStamp.card.rewards_available,
        message: `Thank you for reviewing us on Google! +${revBonus} Free Stamp(s) added to your card.`
      });
    }

    if (action === "public-loyalty-save-push") {
      if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
      const sql = getSQL();
      await ensureCustomerAndLoyaltySchema(sql);
      const b = req.body || {};
      const cardCode = String(b.card_code || "").trim();
      const cardToken = String(b.card_token || "").trim();
      const rows = await sql`
        SELECT id, card_token FROM loyalty_cards WHERE UPPER(card_code) = UPPER(${cardCode}) LIMIT 1
      `;
      if (!rows.length || !cardToken || rows[0].card_token !== cardToken) {
        return res.status(403).json({ error: "Invalid card credentials" });
      }
      const platform = b.wallet_platform ? String(b.wallet_platform).slice(0, 28) : "pwa";
      const subJson = b.subscription ? JSON.stringify(b.subscription).slice(0, 3500) : "enabled";
      await sql`
        UPDATE loyalty_cards
        SET wallet_platform = ${platform},
            push_subscription_json = ${subJson}
        WHERE id = ${rows[0].id}
      `;
      return res.status(200).json({ success: true, message: "Wallet lock-screen reminders enabled!" });
    }

    // ═══════════════ AUTHENTICATED CASHIER / POS ROUTES ═══════════════
    if (!extractAuthToken(req)) return res.status(401).json({ error: "Unauthorized. Please login." });
    const sql = getSQL();
    const user = await verifySessionToken(req, sql);
    if (!user) return res.status(401).json({ error: "Unauthorized. Please login." });

    await ensureAuditColumnsForTables(sql, "pos", MODULE_AUDIT_TABLES.pos);
    const isSuper = isSuperadminUser(user);
    const restId = resolveTargetRestaurantId(req, user, isSuper ? null : toSafeInt(user.restaurant_id));
    const actorName = formatActorDisplayName(user);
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

      // Upsert full Customer CRM profile & update Loyalty Card Stamps / Free Biryani Rewards
      let loyaltySummary = null;
      if (custPhone && custPhone.length >= 7) {
        const cust = await upsertCustomerProfile(sql, ord.restaurant_id, {
          name: custName,
          phone: custPhone,
          email: b.customer_email || null,
          gstin: b.customer_gstin || null,
          address: b.customer_address || null,
          notes: b.customer_notes || null,
          visitIncrement: 1,
          spentIncrement: grandTotal
        });
        await sql`UPDATE orders SET customer_id = ${cust.id} WHERE id = ${orderId}`.catch(() => {});
        loyaltySummary = await processLoyaltyOnBillSettlement(sql, {
          restaurantId: ord.restaurant_id,
          customerId: cust.id,
          orderId,
          billId: bill.id,
          billNumber,
          grandTotal,
          redeemReward: Boolean(b.redeem_loyalty_reward),
          actorId: user.id,
          actorName
        });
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
        table_freed: tableFreed,
        loyalty: loyaltySummary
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

    if (action === "bill-update") {
      const b = req.body || {};
      const billId = toSafeInt(b.id);
      if (!billId) return res.status(400).json({ error: "Bill ID required" });
      const bRows = await sql`SELECT * FROM bills WHERE id = ${billId} LIMIT 1`;
      if (!bRows.length) return res.status(404).json({ error: "Bill not found" });
      if (!(await canAccessRestaurant(sql, user, bRows[0].restaurant_id))) return res.status(403).json({ error: "Access denied" });
      const allowedModes = ["cash", "upi", "card", "split"];
      const mode = allowedModes.includes(String(b.payment_mode || "").toLowerCase()) ? String(b.payment_mode).toLowerCase() : bRows[0].payment_mode;
      const updated = await sql`
        UPDATE bills
        SET customer_name = ${b.customer_name ? String(b.customer_name).trim() : bRows[0].customer_name},
            customer_phone = ${b.customer_phone !== undefined ? (b.customer_phone ? String(b.customer_phone).trim() : null) : bRows[0].customer_phone},
            customer_gstin = ${b.customer_gstin !== undefined ? (b.customer_gstin ? String(b.customer_gstin).trim() : null) : bRows[0].customer_gstin},
            table_code = ${b.table_code ? String(b.table_code).trim() : bRows[0].table_code},
            payment_mode = ${mode}
        WHERE id = ${billId}
        RETURNING *
      `;
      return res.status(200).json({ success: true, bill: updated[0], message: "Bill details updated" });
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
