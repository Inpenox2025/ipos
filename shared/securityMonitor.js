const { getSQL, getBaseSQL, requestMetricsStorage } = require("./db");
const { validateAndSanitizeRequest } = require("./sqlSafety");
const {
  formatActorDisplayName,
  isMutatingAuditRequest,
  buildSanitizedRequestSummary,
  flushRequestAuditLog
} = require("./auditTrail");
const { safeEmitNotification } = require("./notificationCenter");
const {
  getCachedJwtSecret,
  verifyJwtHS256,
  signJwtHS256,
  extractAuthToken,
  extractSecurityOtpToken,
  buildDeviceContextHash,
  applyStrictCorsAndCsrf
} = require("./authSession");

const SECURITY_ONLY_MENU_KEYS = ["sa_login_logs", "sa_server_monitor", "sa_audit_logs"];
let securitySchemaEnsured = false;

function hasLiveDbEnv() {
  return Boolean(
    process.env.DATABASE_URL ||
    process.env.NEON_DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_URL_NON_POOLING
  );
}

function getClientIp(req) {
  if (!req) return "unknown";
  const headers = req.headers || {};
  const candidates = [
    headers["cf-connecting-ip"],
    headers["x-vercel-forwarded-for"],
    headers["x-real-ip"],
    headers["x-forwarded-for"]
  ];
  let rawIp = "";
  for (const c of candidates) {
    if (c && typeof c === "string" && c.trim() !== "") {
      rawIp = c.split(",")[0].trim();
      break;
    }
  }
  if (!rawIp) rawIp = req.ip || req.socket?.remoteAddress || req.connection?.remoteAddress || "";
  rawIp = String(rawIp || "").trim();
  if (rawIp.startsWith("::ffff:")) rawIp = rawIp.slice(7);
  if (rawIp === "::1") rawIp = "127.0.0.1";
  return rawIp ? rawIp.slice(0, 75) : "unknown";
}

function parseUserAgentSummary(uaRaw) {
  const ua = String(uaRaw || "");
  if (!ua) return "Unknown Device";
  let browser = "Browser";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/Chrome\//i.test(ua)) browser = "Chrome";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Safari\//i.test(ua)) browser = "Safari";
  else if (/curl|node|postman/i.test(ua)) browser = "API Client";

  let os = "Unknown OS";
  if (/Windows/i.test(ua)) os = "Windows";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/iPhone|iPad/i.test(ua)) os = "iOS";
  else if (/Mac OS X/i.test(ua)) os = "macOS";
  else if (/Linux/i.test(ua)) os = "Linux";
  return `${browser} / ${os}`.slice(0, 110);
}

function isAuthorizedSecuritySuperadmin(dbUser) {
  if (!dbUser) return false;
  return String(dbUser.role || "").trim().toLowerCase() === "superadmin" && dbUser.is_active !== false;
}

function signSecurityPageToken(user, email, req = null) {
  const ctx = req ? buildDeviceContextHash(req) : "";
  return signJwtHS256(
    {
      purpose: "superadmin_security_pages",
      user_id: user.id,
      username: user.username,
      email,
      ...(ctx ? { ctx } : {})
    },
    getCachedJwtSecret(),
    1800
  );
}

function verifySecurityPageToken(req, expectedUserId) {
  const token = extractSecurityOtpToken(req);
  if (!token) return null;
  const decoded = verifyJwtHS256(token.trim(), getCachedJwtSecret());
  if (!decoded || decoded.purpose !== "superadmin_security_pages") return null;
  if (expectedUserId && Number(decoded.user_id) !== Number(expectedUserId)) return null;
  if (decoded.ctx && req?.headers?.["user-agent"]) {
    const reqCtx = buildDeviceContextHash(req);
    if (reqCtx && reqCtx !== decoded.ctx) return null;
  }
  return decoded;
}

async function ensureSecurityMonitorSchema(sql) {
  if (securitySchemaEnsured || !sql) return;
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS security_settings (
        id INT PRIMARY KEY DEFAULT 1,
        login_protection_enabled BOOLEAN DEFAULT true,
        max_wrong_attempts INT DEFAULT 5,
        lockout_scope VARCHAR(30) DEFAULT 'ip_only',
        auto_unlock_minutes INT DEFAULT 15,
        updated_by INT,
        updated_at TIMESTAMP DEFAULT NOW()
      )
    `;
    await sql`
      INSERT INTO security_settings (id, login_protection_enabled, max_wrong_attempts, lockout_scope, auto_unlock_minutes)
      VALUES (1, true, 5, 'ip_only', 15)
      ON CONFLICT (id) DO NOTHING
    `;
    await sql`
      CREATE TABLE IF NOT EXISTS login_audit_logs (
        id SERIAL PRIMARY KEY,
        user_id INT,
        username_attempted VARCHAR(255) NOT NULL,
        restaurant_id INT,
        role VARCHAR(50),
        event_type VARCHAR(40) NOT NULL,
        ip_address VARCHAR(80),
        user_agent VARCHAR(350),
        device_summary VARCHAR(120),
        failure_reason VARCHAR(255),
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;
    await sql`
      CREATE TABLE IF NOT EXISTS ip_login_blocks (
        id SERIAL PRIMARY KEY,
        block_key VARCHAR(320) UNIQUE NOT NULL,
        ip_address VARCHAR(80) NOT NULL,
        username_key VARCHAR(255) DEFAULT '__any__',
        failed_attempts INT DEFAULT 0,
        is_blocked BOOLEAN DEFAULT false,
        block_reason VARCHAR(255),
        last_username VARCHAR(255),
        blocked_at TIMESTAMP,
        blocked_until TIMESTAMP,
        unblocked_at TIMESTAMP,
        unblocked_by INT,
        last_attempt_at TIMESTAMP DEFAULT NOW(),
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;
    await sql`
      CREATE TABLE IF NOT EXISTS server_request_metrics (
        id SERIAL PRIMARY KEY,
        endpoint VARCHAR(80) NOT NULL,
        action VARCHAR(80),
        method VARCHAR(12) NOT NULL,
        status_code INT NOT NULL,
        duration_ms INT DEFAULT 0,
        db_ms INT DEFAULT 0,
        query_count INT DEFAULT 0,
        response_bytes INT DEFAULT 0,
        ip_address VARCHAR(80),
        user_id INT,
        username VARCHAR(120),
        user_role VARCHAR(40),
        error_message VARCHAR(255),
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;
    const indexes = [
      "CREATE INDEX IF NOT EXISTS idx_login_audit_created ON login_audit_logs(created_at DESC)",
      "CREATE INDEX IF NOT EXISTS idx_ip_blocks_active ON ip_login_blocks(is_blocked, ip_address)",
      "CREATE INDEX IF NOT EXISTS idx_srv_metrics_created ON server_request_metrics(created_at DESC)"
    ];
    await Promise.all(indexes.map((idx) => Promise.resolve().then(() => sql.unsafe(idx)).catch(() => {})));
    securitySchemaEnsured = true;
  } catch (err) {
    console.warn("ensureSecurityMonitorSchema warning:", err.message);
  }
}

async function getSecurityPolicy(sql) {
  const mapRow = (row) => ({
    login_protection_enabled: row.login_protection_enabled !== false,
    max_wrong_attempts: Math.max(2, parseInt(row.max_wrong_attempts, 10) || 5),
    lockout_scope: row.lockout_scope === "ip_and_user" ? "ip_and_user" : "ip_only",
    auto_unlock_minutes: Math.max(0, parseInt(row.auto_unlock_minutes, 10) || 0)
  });
  try {
    const rows = await sql`SELECT * FROM security_settings WHERE id = 1 LIMIT 1`;
    if (rows.length > 0) return mapRow(rows[0]);
    await ensureSecurityMonitorSchema(sql);
    const retryRows = await sql`SELECT * FROM security_settings WHERE id = 1 LIMIT 1`;
    if (retryRows.length > 0) return mapRow(retryRows[0]);
  } catch (err) {
    try {
      await ensureSecurityMonitorSchema(sql);
      const retryRows = await sql`SELECT * FROM security_settings WHERE id = 1 LIMIT 1`;
      if (retryRows.length > 0) return mapRow(retryRows[0]);
    } catch (_) {}
  }
  return { login_protection_enabled: true, max_wrong_attempts: 5, lockout_scope: "ip_only", auto_unlock_minutes: 15 };
}

function makeBlockKey(ip, identifier, scope) {
  const cleanIp = String(ip || "unknown").trim();
  if (scope === "ip_and_user" && identifier) {
    return `${cleanIp}::${String(identifier).trim().toLowerCase()}`.slice(0, 310);
  }
  return `${cleanIp}::__any__`.slice(0, 310);
}

async function checkLoginBlocked(sql, ip, identifier) {
  const policy = await getSecurityPolicy(sql);
  if (!policy.login_protection_enabled) return { blocked: false, policy };
  try {
    const keys = [makeBlockKey(ip, "", "ip_only")];
    if (policy.lockout_scope === "ip_and_user") keys.push(makeBlockKey(ip, identifier, "ip_and_user"));
    const activeBlocks = await sql`
      SELECT * FROM ip_login_blocks WHERE block_key = ANY(${keys}) AND is_blocked = true ORDER BY id ASC
    `;
    for (const blk of activeBlocks) {
      if (blk.blocked_until && new Date(blk.blocked_until) <= new Date()) {
        await sql`UPDATE ip_login_blocks SET is_blocked = false, failed_attempts = 0, unblocked_at = NOW() WHERE id = ${blk.id}`;
      } else {
        return { blocked: true, policy, blockRecord: blk };
      }
    }
  } catch (_) {}
  return { blocked: false, policy };
}

async function logLoginAudit(sql, entry) {
  const writeAudit = () => sql`
    INSERT INTO login_audit_logs (
      user_id, username_attempted, restaurant_id, role, event_type,
      ip_address, user_agent, device_summary, failure_reason
    ) VALUES (
      ${entry.userId || null},
      ${String(entry.usernameAttempted || "unknown").slice(0, 250)},
      ${entry.restaurantId || null},
      ${entry.role ? String(entry.role).slice(0, 50) : null},
      ${String(entry.eventType || "info").slice(0, 40)},
      ${String(entry.ip || "unknown").slice(0, 75)},
      ${entry.ua ? String(entry.ua).slice(0, 340) : null},
      ${parseUserAgentSummary(entry.ua)},
      ${entry.reason ? String(entry.reason).slice(0, 250) : null}
    )
  `;
  try {
    await writeAudit();
  } catch (_) {
    try {
      await ensureSecurityMonitorSchema(sql);
      await writeAudit();
    } catch (_) {}
  }
}

async function recordLoginFailure(sql, { ip, identifier, userId = null, restaurantId = null, role = null, reason = "Invalid credentials", ua = "" }) {
  const policy = await getSecurityPolicy(sql);
  await logLoginAudit(sql, { userId, usernameAttempted: identifier, restaurantId, role, eventType: "login_failed", ip, ua, reason });
  if (!policy.login_protection_enabled) return { blockedNow: false, attempts: 0, remaining: null, policy };

  const scope = policy.lockout_scope;
  const blockKey = makeBlockKey(ip, identifier, scope);
  const usernameKey = scope === "ip_and_user" && identifier ? String(identifier).trim().toLowerCase() : "__any__";

  try {
    const existing = await sql`SELECT * FROM ip_login_blocks WHERE block_key = ${blockKey} LIMIT 1`;
    const prevAttempts = existing[0] ? parseInt(existing[0].failed_attempts, 10) || 0 : 0;
    const nextAttempts = prevAttempts + 1;
    const shouldBlock = nextAttempts >= policy.max_wrong_attempts;
    const blockedUntil = shouldBlock && policy.auto_unlock_minutes > 0
      ? new Date(Date.now() + policy.auto_unlock_minutes * 60 * 1000).toISOString()
      : null;
    const blockReason = shouldBlock ? `Blocked after ${nextAttempts} failed login attempts` : reason;

    await sql`
      INSERT INTO ip_login_blocks (
        block_key, ip_address, username_key, failed_attempts, is_blocked,
        block_reason, last_username, blocked_at, blocked_until, last_attempt_at
      ) VALUES (
        ${blockKey}, ${ip}, ${usernameKey}, ${nextAttempts}, ${shouldBlock},
        ${blockReason}, ${String(identifier || "").slice(0, 250)},
        ${shouldBlock ? new Date().toISOString() : null}, ${blockedUntil}, NOW()
      )
      ON CONFLICT (block_key) DO UPDATE SET
        failed_attempts = ${nextAttempts},
        is_blocked = ${shouldBlock},
        block_reason = ${blockReason},
        last_username = ${String(identifier || "").slice(0, 250)},
        blocked_at = CASE WHEN ${shouldBlock} THEN NOW() ELSE ip_login_blocks.blocked_at END,
        blocked_until = ${blockedUntil},
        last_attempt_at = NOW()
    `;

    if (shouldBlock) {
      await safeEmitNotification(sql, {
        restaurantId: restaurantId || null,
        priority: "critical",
        module: "security",
        category: "ip_blocked",
        icon: "🚨",
        title: `IP Blocked After Failed Logins: ${ip}`,
        message: `Account "${identifier}" triggered lockout after ${nextAttempts} failed attempts.`,
        targetRoute: "sa_login_logs",
        dedupKey: `ip_blk_${ip}_${Math.floor(Date.now() / (15 * 60 * 1000))}`
      });
    }

    return {
      blockedNow: shouldBlock,
      attempts: nextAttempts,
      remaining: Math.max(0, policy.max_wrong_attempts - nextAttempts),
      policy
    };
  } catch (_) {
    return { blockedNow: false, attempts: 0, remaining: null, policy };
  }
}

async function recordLoginSuccess(sql, { ip, identifier, user, ua = "" }) {
  await logLoginAudit(sql, {
    userId: user?.id || null,
    usernameAttempted: user?.username || identifier,
    restaurantId: user?.restaurant_id || null,
    role: user?.role || null,
    eventType: "login_success",
    ip,
    ua
  });
  try {
    const keys = [makeBlockKey(ip, "", "ip_only"), makeBlockKey(ip, identifier, "ip_and_user")];
    await sql`UPDATE ip_login_blocks SET failed_attempts = 0, last_attempt_at = NOW() WHERE block_key = ANY(${keys}) AND is_blocked = false`;
  } catch (_) {}
}

function parseBearerPayload(req) {
  try {
    const token = extractAuthToken(req);
    if (!token) return null;
    return verifyJwtHS256(token, getCachedJwtSecret());
  } catch (_) {
    return null;
  }
}

function getEndpointPath(req, serviceName) {
  const raw = String(req?.url || "");
  if (raw) {
    const clean = raw.split("?")[0];
    if (clean) return clean.slice(0, 75);
  }
  return `/api/${serviceName}`.slice(0, 75);
}

function measurePayloadBytes(payload) {
  if (payload === undefined || payload === null) return 0;
  try {
    if (Buffer.isBuffer(payload)) return payload.length;
    if (typeof payload === "string") return Buffer.byteLength(payload, "utf8");
    return Buffer.byteLength(JSON.stringify(payload), "utf8");
  } catch (_) {
    return 0;
  }
}

const APP_BUILD_SEQ = "1";
const APP_BUILD_ID = "20261226_v1";

function withRequestMonitor(serviceName, handler) {
  return function monitoredHandler(req, res) {
    if (res && typeof res.setHeader === "function") {
      try {
        res.setHeader("X-App-Build-Id", APP_BUILD_ID);
        res.setHeader("X-App-Build-Seq", APP_BUILD_SEQ);
      } catch (_) {}
    }

    const startMs = Date.now();
    const actionInit = String(req?.query?.action || req?.body?.action || "").trim().slice(0, 75);
    const initUser = parseBearerPayload(req);
    const shouldAudit = hasLiveDbEnv() && isMutatingAuditRequest(req, serviceName, actionInit);

    const store = {
      queryCount: 0,
      dbMs: 0,
      audit: shouldAudit
        ? {
            shouldAudit: true,
            actorId: initUser?.id ? parseInt(initUser.id, 10) || null : null,
            actorUsername: initUser?.username ? String(initUser.username).slice(0, 110) : null,
            actorName: initUser ? formatActorDisplayName(initUser) : "system",
            restaurantId: parseInt(req?.body?.restaurant_id || req?.query?.restaurant_id || initUser?.restaurant_id || 0, 10) || null,
            action: actionInit,
            method: String(req?.method || "POST").toUpperCase().slice(0, 12),
            endpoint: getEndpointPath(req, serviceName),
            module: serviceName,
            ip: getClientIp(req),
            payloadSummary: buildSanitizedRequestSummary(req),
            mutations: []
          }
        : null
    };

    const runWithStore = (fn) => requestMetricsStorage.run(store, fn);

    return runWithStore(async () => {
      let trackedStatus = res && typeof res.statusCode === "number" ? res.statusCode : 200;
      let flushed = false;

      const recordMetric = (bytes, errorMsg) => {
        if (flushed) return;
        flushed = true;
        try {
          if (!req || req.method === "OPTIONS" || !hasLiveDbEnv()) return;
          const scheduleBg = (p) => {
            const safeP = Promise.resolve(p).catch(() => {});
            if (typeof req.waitUntil === "function") req.waitUntil(safeP);
          };

          const baseSql = getBaseSQL();
          if (store.audit && store.audit.shouldAudit && store.audit.mutations.length > 0 && trackedStatus < 400) {
            scheduleBg(flushRequestAuditLog(baseSql, store));
          }
          if (process.env.DISABLE_REQUEST_METRICS === "1") return;
          const actionVal = String(req.query?.action || req.body?.action || "").trim().slice(0, 75);
          if (["heartbeat", "dish-image", "public-order-status"].includes(actionVal)) return;

          const durationMs = Math.max(0, Date.now() - startMs);
          const dbMs = Math.max(0, store.dbMs || 0);
          const queryCount = store.queryCount || 0;
          const ip = getClientIp(req);
          const user = initUser || parseBearerPayload(req);
          const endpoint = getEndpointPath(req, serviceName);
          const method = String(req.method || "GET").slice(0, 12);

          const sql = getSQL();
          const insertMetric = () => sql`
            INSERT INTO server_request_metrics (
              endpoint, action, method, status_code, duration_ms, db_ms,
              query_count, response_bytes, ip_address, user_id, username, user_role, error_message
            ) VALUES (
              ${endpoint}, ${actionVal || null}, ${method}, ${trackedStatus}, ${durationMs}, ${dbMs},
              ${queryCount}, ${bytes}, ${ip}, ${user?.id || null},
              ${user?.username ? String(user.username).slice(0, 110) : null},
              ${user?.role ? String(user.role).slice(0, 35) : null},
              ${errorMsg ? String(errorMsg).slice(0, 240) : null}
            )
          `;
          scheduleBg(
            insertMetric().catch(async (err) => {
              const code = String(err?.code || "");
              const msg = String(err?.message || "");
              if (!securitySchemaEnsured && (code === "42P01" || /does not exist/i.test(msg))) {
                await ensureSecurityMonitorSchema(sql);
                return insertMetric().catch(() => {});
              }
            })
          );
        } catch (_) {}
      };

      if (res && typeof res === "object") {
        if (typeof res.status === "function") {
          const origStatus = res.status.bind(res);
          res.status = function (code) {
            trackedStatus = Number(code) || 200;
            return origStatus(code);
          };
        }
        if (typeof res.json === "function") {
          const origJson = res.json.bind(res);
          res.json = function (body) {
            const bytes = measurePayloadBytes(body);
            const errMsg = trackedStatus >= 400 && body && typeof body === "object" ? body.error || body.message || "" : "";
            recordMetric(bytes, errMsg);
            return origJson(body);
          };
        }
        if (typeof res.send === "function") {
          const origSend = res.send.bind(res);
          res.send = function (body) {
            recordMetric(measurePayloadBytes(body), "");
            return origSend(body);
          };
        }
      }

      const corsCheck = applyStrictCorsAndCsrf(req, res);
      if (!corsCheck.ok) {
        return res.status(corsCheck.status || 403).json({ error: corsCheck.error || "Cross-origin request blocked." });
      }
      if (req && req.method !== "OPTIONS") {
        const safeCheck = validateAndSanitizeRequest(req);
        if (!safeCheck.ok) {
          return res.status(400).json({ error: safeCheck.error, sql_injection_blocked: true });
        }
      }
      return await handler(req, res);
    });
  };
}

module.exports = {
  SECURITY_ONLY_MENU_KEYS,
  getClientIp,
  parseUserAgentSummary,
  isAuthorizedSecuritySuperadmin,
  signSecurityPageToken,
  verifySecurityPageToken,
  ensureSecurityMonitorSchema,
  getSecurityPolicy,
  checkLoginBlocked,
  logLoginAudit,
  recordLoginFailure,
  recordLoginSuccess,
  withRequestMonitor
};
