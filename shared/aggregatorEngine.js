const crypto = require("node:crypto");
const { toSafeInt, toSafeNum, generateRandomToken } = require("./sqlSafety");

let aggSchemaEnsured = false;

async function ensureAggregatorSchema(sql) {
  if (!sql || aggSchemaEnsured) return;

  await sql`
    CREATE TABLE IF NOT EXISTS restaurant_aggregator_configs (
      id SERIAL PRIMARY KEY,
      restaurant_id INT UNIQUE REFERENCES restaurants(id) ON DELETE CASCADE,
      zomato_enabled BOOLEAN DEFAULT false,
      zomato_restaurant_id VARCHAR(120),
      zomato_api_key TEXT,
      zomato_callback_url TEXT,
      zomato_webhook_secret VARCHAR(120),
      zomato_auto_accept BOOLEAN DEFAULT false,
      zomato_commission_pct NUMERIC(5,2) DEFAULT 22.00,
      swiggy_enabled BOOLEAN DEFAULT false,
      swiggy_restaurant_id VARCHAR(120),
      swiggy_api_key TEXT,
      swiggy_callback_url TEXT,
      swiggy_webhook_secret VARCHAR(120),
      swiggy_auto_accept BOOLEAN DEFAULT false,
      swiggy_commission_pct NUMERIC(5,2) DEFAULT 23.00,
      menu_last_synced_at TIMESTAMP,
      updated_by INT,
      updated_at TIMESTAMP DEFAULT NOW(),
      created_at TIMESTAMP DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS aggregator_orders (
      id SERIAL PRIMARY KEY,
      restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
      order_id INT REFERENCES orders(id) ON DELETE CASCADE,
      platform VARCHAR(20) NOT NULL,
      external_order_id VARCHAR(120) NOT NULL,
      external_short_code VARCHAR(40),
      aggregator_status VARCHAR(40) DEFAULT 'placed',
      rider_name VARCHAR(120),
      rider_phone VARCHAR(30),
      rider_otp VARCHAR(20),
      prep_time_mins INT DEFAULT 20,
      delivery_address TEXT,
      packaging_charge NUMERIC(12,2) DEFAULT 0,
      aggregator_discount NUMERIC(12,2) DEFAULT 0,
      commission_amount NUMERIC(12,2) DEFAULT 0,
      net_payout NUMERIC(12,2) DEFAULT 0,
      raw_payload_json TEXT,
      status_history_json TEXT,
      synced_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE (restaurant_id, platform, external_order_id)
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS aggregator_webhook_logs (
      id SERIAL PRIMARY KEY,
      restaurant_id INT REFERENCES restaurants(id) ON DELETE CASCADE,
      platform VARCHAR(20) NOT NULL,
      direction VARCHAR(20) DEFAULT 'inbound',
      event_type VARCHAR(60),
      external_order_id VARCHAR(120),
      http_status INT DEFAULT 200,
      payload_preview TEXT,
      response_note TEXT,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `;

  await sql`CREATE INDEX IF NOT EXISTS idx_agg_orders_rest_stat ON aggregator_orders(restaurant_id, platform, aggregator_status)`.catch(() => {});
  await sql`CREATE INDEX IF NOT EXISTS idx_agg_logs_rest ON aggregator_webhook_logs(restaurant_id, id DESC)`.catch(() => {});

  aggSchemaEnsured = true;
}

async function getOrCreateAggregatorConfig(sql, restaurantId) {
  await ensureAggregatorSchema(sql);
  const restId = toSafeInt(restaurantId, 1);
  const rows = await sql`
    SELECT * FROM restaurant_aggregator_configs WHERE restaurant_id = ${restId} LIMIT 1
  `;
  if (rows.length) return rows[0];

  const zSec = generateRandomToken(12);
  const sSec = generateRandomToken(12);
  const inserted = await sql`
    INSERT INTO restaurant_aggregator_configs (
      restaurant_id, zomato_webhook_secret, swiggy_webhook_secret
    ) VALUES (
      ${restId}, ${zSec}, ${sSec}
    )
    ON CONFLICT (restaurant_id) DO UPDATE SET updated_at = NOW()
    RETURNING *
  `;
  return inserted[0];
}

function timingSafeMatch(a, b) {
  const s1 = Buffer.from(String(a || ""), "utf8");
  const s2 = Buffer.from(String(b || ""), "utf8");
  if (!s1.length || s1.length !== s2.length) return false;
  return crypto.timingSafeEqual(s1, s2);
}

function verifyAggregatorSignature({ providedSecret, providedHmac, expectedSecret, bodyObj }) {
  const cleanExp = String(expectedSecret || "").trim();
  if (!cleanExp) return false;

  if (providedSecret && timingSafeMatch(String(providedSecret).trim(), cleanExp)) {
    return true;
  }

  if (providedHmac) {
    const cleanSig = String(providedHmac).trim().replace(/^sha256=/i, "");
    const payloadStr = typeof bodyObj === "string" ? bodyObj : JSON.stringify(bodyObj || {});
    const computed = crypto.createHmac("sha256", cleanExp).update(payloadStr).digest("hex");
    if (timingSafeMatch(cleanSig.toLowerCase(), computed.toLowerCase())) {
      return true;
    }
  }
  return false;
}

function mapPlatformStatusLabel(status) {
  const map = {
    placed: "🔔 New Order (Awaiting Accept)",
    accepted: "✅ Accepted by Kitchen",
    preparing: "🔥 Preparing Food",
    ready_for_pickup: "📦 Food Ready for Pickup",
    dispatched: "🛵 Picked Up / On the Way",
    delivered: "✔️ Delivered & Settled",
    rejected: "❌ Rejected by Store",
    cancelled: "🚫 Cancelled on App"
  };
  return map[String(status || "").toLowerCase()] || String(status || "Updated");
}

function appendHistoryEntry(existingJson, status, note, actor) {
  let arr = [];
  try {
    const parsed = JSON.parse(existingJson || "[]");
    if (Array.isArray(parsed)) arr = parsed;
  } catch {}
  arr.push({
    status,
    note: note || mapPlatformStatusLabel(status),
    actor: actor || "system",
    at: new Date().toISOString()
  });
  return JSON.stringify(arr.slice(-30));
}

async function logWebhookEvent(sql, {
  restaurantId,
  platform,
  direction = "inbound",
  eventType = "order_event",
  externalOrderId = null,
  httpStatus = 200,
  payloadPreview = "",
  responseNote = ""
}) {
  await sql`
    INSERT INTO aggregator_webhook_logs (
      restaurant_id, platform, direction, event_type, external_order_id, http_status, payload_preview, response_note
    ) VALUES (
      ${toSafeInt(restaurantId, 1)},
      ${String(platform || "zomato").toLowerCase()},
      ${direction},
      ${String(eventType || "order_event").slice(0, 60)},
      ${externalOrderId ? String(externalOrderId).slice(0, 120) : null},
      ${toSafeInt(httpStatus, 200)},
      ${String(payloadPreview || "").slice(0, 1200)},
      ${String(responseNote || "").slice(0, 400)}
    )
  `.catch(() => {});
}

async function pushRemoteAggregatorStatus(sql, { config, aggOrder, nextStatus, rejectionReason = "" }) {
  const platform = String(aggOrder.platform || "zomato").toLowerCase();
  const callbackUrl = platform === "swiggy" ? config?.swiggy_callback_url : config?.zomato_callback_url;
  const apiKey = platform === "swiggy" ? config?.swiggy_api_key : config?.zomato_api_key;
  const outletId = platform === "swiggy" ? config?.swiggy_restaurant_id : config?.zomato_restaurant_id;

  if (!callbackUrl || !String(callbackUrl).startsWith("http")) {
    await logWebhookEvent(sql, {
      restaurantId: aggOrder.restaurant_id,
      platform,
      direction: "outbound",
      eventType: `status_${nextStatus}`,
      externalOrderId: aggOrder.external_order_id,
      httpStatus: 200,
      payloadPreview: JSON.stringify({ status: nextStatus, outlet_id: outletId || null }),
      responseNote: "Updated in iPOS locally (configure Partner Callback URL to push remote updates)"
    });
    return { pushed: false, note: "Local POS updated (no Partner Callback URL set)" };
  }

  const outBody = {
    platform,
    restaurant_id: outletId || aggOrder.restaurant_id,
    external_order_id: aggOrder.external_order_id,
    status: nextStatus,
    prep_time_mins: aggOrder.prep_time_mins || 20,
    rejection_reason: rejectionReason || null,
    updated_at: new Date().toISOString()
  };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const headers = { "Content-Type": "application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const secret = platform === "swiggy" ? config?.swiggy_webhook_secret : config?.zomato_webhook_secret;
    if (secret) {
      headers["X-Webhook-Signature"] = crypto.createHmac("sha256", secret).update(JSON.stringify(outBody)).digest("hex");
    }
    const resp = await fetch(callbackUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(outBody),
      signal: controller.signal
    });
    clearTimeout(timer);

    await logWebhookEvent(sql, {
      restaurantId: aggOrder.restaurant_id,
      platform,
      direction: "outbound",
      eventType: `status_${nextStatus}`,
      externalOrderId: aggOrder.external_order_id,
      httpStatus: resp.status,
      payloadPreview: JSON.stringify(outBody),
      responseNote: resp.ok ? `Synced to ${platform.toUpperCase()} Partner Callback` : `Callback HTTP ${resp.status}`
    });
    return { pushed: resp.ok, httpStatus: resp.status };
  } catch (err) {
    await logWebhookEvent(sql, {
      restaurantId: aggOrder.restaurant_id,
      platform,
      direction: "outbound",
      eventType: `status_${nextStatus}`,
      externalOrderId: aggOrder.external_order_id,
      httpStatus: 502,
      payloadPreview: JSON.stringify(outBody),
      responseNote: `Callback error: ${err?.message || "timeout"}`
    });
    return { pushed: false, error: err?.message || "Network timeout" };
  }
}

module.exports = {
  ensureAggregatorSchema,
  getOrCreateAggregatorConfig,
  verifyAggregatorSignature,
  mapPlatformStatusLabel,
  appendHistoryEntry,
  logWebhookEvent,
  pushRemoteAggregatorStatus
};
