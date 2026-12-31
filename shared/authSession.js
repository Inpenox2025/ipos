const crypto = require("node:crypto");
const { Buffer } = require("node:buffer");

const LEGACY_FALLBACK_JWT_SECRET = "ipos-restaurant-jwt-secret-key-2026";
const AUTH_COOKIE_NAME = "ipos_auth";
const SECURITY_COOKIE_NAME = "ipos_sec_token";

let runtimeJwtSecretCache = null;
let sessionSchemaEnsured = false;

function b64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input), "utf8");
  return buf.toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function b64UrlDecode(str) {
  let s = String(str || "").replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4 !== 0) s += "=";
  return Buffer.from(s, "base64");
}

function signJwtHS256(payload, secret, expiresInSeconds = 86400) {
  const nowSec = Math.floor(Date.now() / 1000);
  const fullPayload = {
    ...payload,
    iat: nowSec,
    exp: nowSec + Math.max(60, parseInt(expiresInSeconds, 10) || 86400)
  };
  const headerB64 = b64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadB64 = b64UrlEncode(JSON.stringify(fullPayload));
  const data = `${headerB64}.${payloadB64}`;
  const sig = crypto.createHmac("sha256", secret).update(data).digest();
  return `${data}.${b64UrlEncode(sig)}`;
}

function verifyJwtHS256(token, secret) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  try {
    const header = JSON.parse(b64UrlDecode(headerB64).toString("utf8"));
    if (!header || header.alg !== "HS256") return null;
    const expectedSig = crypto.createHmac("sha256", secret).update(`${headerB64}.${payloadB64}`).digest();
    const actualSig = b64UrlDecode(sigB64);
    if (expectedSig.length !== actualSig.length || !crypto.timingSafeEqual(expectedSig, actualSig)) {
      return null;
    }
    const payload = JSON.parse(b64UrlDecode(payloadB64).toString("utf8"));
    if (!payload || typeof payload !== "object") return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.exp && Number(payload.exp) < nowSec) return null;
    return payload;
  } catch (_) {
    return null;
  }
}

/**
 * Edge-fast PBKDF2 password hashing (<2ms in Cloudflare Workers & Node)
 * while seamlessly verifying legacy bcrypt ($2a$/$2b$) hashes via bcryptjs.
 */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.pbkdf2Sync(String(password), salt, 50000, 32, "sha256").toString("hex");
  return `pbkdf2$50000$${salt}$${derived}`;
}

async function verifyPassword(password, storedHash) {
  if (!password || !storedHash) return false;
  const s = String(storedHash);
  if (s.startsWith("pbkdf2$")) {
    const parts = s.split("$");
    if (parts.length !== 4) return false;
    const iters = parseInt(parts[1], 10) || 50000;
    const salt = parts[2];
    const expectedHex = parts[3];
    const derived = crypto.pbkdf2Sync(String(password), salt, iters, 32, "sha256").toString("hex");
    const a = Buffer.from(derived, "hex");
    const b = Buffer.from(expectedHex, "hex");
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  if (s.startsWith("$2a$") || s.startsWith("$2b$") || s.startsWith("$2y$")) {
    const bcrypt = require("bcryptjs");
    return bcrypt.compare(String(password), s);
  }
  return false;
}

function hasLiveDbEnv() {
  return Boolean(
    process.env.DATABASE_URL ||
    process.env.NEON_DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_URL_NON_POOLING
  );
}

function isProductionRuntime() {
  return Boolean(
    process.env.VERCEL === "1" ||
    process.env.VERCEL_ENV === "production" ||
    process.env.CF_PAGES === "1" ||
    process.env.NODE_ENV === "production"
  );
}

function isMockOrTestSqlEnv() {
  if (process.env.ENFORCE_SESSION_REVOCATION === "1") return false;
  if (!hasLiveDbEnv()) return true;
  const dbUrl = String(
    process.env.DATABASE_URL || process.env.NEON_DATABASE_URL || process.env.POSTGRES_URL || ""
  );
  if (/ep-test|ep-fake|mock/i.test(dbUrl)) return true;
  return false;
}

function shouldEnforceDbSessionCheck(sql) {
  if (!sql) return false;
  if (process.env.ENFORCE_SESSION_REVOCATION === "1") return true;
  if (hasLiveDbEnv() && !isMockOrTestSqlEnv()) return true;
  return false;
}

function getCachedJwtSecret() {
  const envSecret = String(process.env.JWT_SECRET || "").trim();
  if (envSecret && envSecret !== LEGACY_FALLBACK_JWT_SECRET && envSecret.length >= 16) {
    return envSecret;
  }
  if (runtimeJwtSecretCache) return runtimeJwtSecretCache;
  if (envSecret) return envSecret;
  return LEGACY_FALLBACK_JWT_SECRET;
}

async function resolveSigningSecret(sql) {
  const envSecret = String(process.env.JWT_SECRET || "").trim();
  if (envSecret && envSecret !== LEGACY_FALLBACK_JWT_SECRET && envSecret.length >= 16) {
    runtimeJwtSecretCache = envSecret;
    return envSecret;
  }
  if (runtimeJwtSecretCache) return runtimeJwtSecretCache;

  if (sql && hasLiveDbEnv() && !isMockOrTestSqlEnv()) {
    try {
      const existingRows = await sql`
        SELECT secret_value FROM security_runtime_secrets
        WHERE secret_key = 'jwt_signing_secret' LIMIT 1
      `.catch(async () => {
        await sql`
          CREATE TABLE IF NOT EXISTS security_runtime_secrets (
            secret_key VARCHAR(64) PRIMARY KEY,
            secret_value TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT NOW()
          )
        `;
        return [];
      });
      if (existingRows && existingRows[0] && existingRows[0].secret_value) {
        runtimeJwtSecretCache = String(existingRows[0].secret_value);
        return runtimeJwtSecretCache;
      }
      const generated = crypto.randomBytes(64).toString("hex");
      await sql`
        INSERT INTO security_runtime_secrets (secret_key, secret_value)
        VALUES ('jwt_signing_secret', ${generated})
        ON CONFLICT (secret_key) DO NOTHING
      `;
      const rows = await sql`
        SELECT secret_value FROM security_runtime_secrets
        WHERE secret_key = 'jwt_signing_secret' LIMIT 1
      `;
      if (rows && rows[0] && rows[0].secret_value) {
        runtimeJwtSecretCache = String(rows[0].secret_value);
        return runtimeJwtSecretCache;
      }
    } catch (err) {
      console.error("[authSession] Failed to resolve DB runtime secret:", err.message);
    }
  }

  return envSecret || LEGACY_FALLBACK_JWT_SECRET;
}

async function ensureSessionSchema(sql) {
  if (!sql || sessionSchemaEnsured || isMockOrTestSqlEnv()) return;
  try {
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version INT DEFAULT 1`;
    await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_logout_at TIMESTAMP`;
    await sql`
      CREATE TABLE IF NOT EXISTS revoked_tokens (
        jti VARCHAR(96) PRIMARY KEY,
        user_id INT,
        expires_at TIMESTAMP,
        revoked_at TIMESTAMP DEFAULT NOW()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_revoked_tokens_exp ON revoked_tokens(expires_at)`;
    sessionSchemaEnsured = true;
  } catch (_) {}
}

function parseCookies(req) {
  const out = {};
  const raw = req?.headers?.cookie || req?.headers?.Cookie || "";
  if (!raw || typeof raw !== "string") return out;
  const parts = raw.split(";");
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx <= 0) continue;
    const k = part.slice(0, eqIdx).trim();
    const v = part.slice(eqIdx + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch (_) {
      out[k] = v;
    }
  }
  return out;
}

function isPlaceholderToken(tok) {
  if (!tok || typeof tok !== "string") return true;
  const clean = tok.trim();
  return !clean || clean === "null" || clean === "undefined" || clean === "__httponly__" || clean === "__cookie__";
}

function extractAuthToken(req) {
  if (!req) return null;
  const authHeader = req.headers?.authorization || req.headers?.Authorization;
  if (authHeader && typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    const hdrTok = authHeader.slice(7).trim();
    if (!isPlaceholderToken(hdrTok)) return hdrTok;
  }
  const cookies = parseCookies(req);
  if (cookies[AUTH_COOKIE_NAME] && !isPlaceholderToken(cookies[AUTH_COOKIE_NAME])) {
    return cookies[AUTH_COOKIE_NAME];
  }
  return null;
}

function extractSecurityOtpToken(req) {
  if (!req) return null;
  const hdr = req.headers?.["x-security-token"] || req.headers?.["X-Security-Token"];
  if (hdr && typeof hdr === "string" && !isPlaceholderToken(hdr)) {
    return hdr.trim();
  }
  const cookies = parseCookies(req);
  if (cookies[SECURITY_COOKIE_NAME] && !isPlaceholderToken(cookies[SECURITY_COOKIE_NAME])) {
    return cookies[SECURITY_COOKIE_NAME];
  }
  if (req.body?.security_token && typeof req.body.security_token === "string" && !isPlaceholderToken(req.body.security_token)) {
    return req.body.security_token.trim();
  }
  return null;
}

function buildDeviceContextHash(req) {
  const ua = String(req?.headers?.["user-agent"] || "").trim();
  if (!ua) return "";
  let family = "Other";
  if (/Edg\//i.test(ua)) family = "Edge";
  else if (/OPR\//i.test(ua) || /Opera/i.test(ua)) family = "Opera";
  else if (/Firefox\//i.test(ua)) family = "Firefox";
  else if (/Chrome\//i.test(ua) || /Electron\//i.test(ua)) family = "Chromium";
  else if (/Safari\//i.test(ua)) family = "Safari";
  else if (/curl|wget|python|node|postman|powershell/i.test(ua)) family = "CLI";

  let os = "OtherOS";
  if (/Windows/i.test(ua)) os = "Windows";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/iPhone|iPad|iPod/i.test(ua)) os = "iOS";
  else if (/Mac OS X/i.test(ua)) os = "macOS";
  else if (/Linux/i.test(ua)) os = "Linux";

  return crypto.createHash("sha256").update(`${family}|${os}|ipos_ctx_v1`).digest("hex").slice(0, 16);
}

async function issueSessionToken(sql, user, req) {
  const secret = await resolveSigningSecret(sql);
  const jti = crypto.randomBytes(16).toString("hex");
  const sv = Number(user.session_version || 1) || 1;
  const ctx = buildDeviceContextHash(req);
  const restId = user.restaurant_id ?? user.company_id ?? null;
  const payload = {
    id: user.id,
    username: user.username,
    full_name: user.full_name || user.username,
    role: user.role,
    restaurant_id: restId,
    company_id: restId,
    staff_id: user.staff_id ?? null,
    jti,
    sv,
    ...(ctx ? { ctx } : {})
  };
  const token = signJwtHS256(payload, secret, 86400);
  return { token, jti, sv, ctx };
}

function appendSetCookieHeader(res, cookieStr) {
  if (!res || typeof res.setHeader !== "function") return;
  try {
    const prev = typeof res.getHeader === "function" ? res.getHeader("Set-Cookie") : null;
    if (!prev) {
      res.setHeader("Set-Cookie", [cookieStr]);
    } else if (Array.isArray(prev)) {
      res.setHeader("Set-Cookie", [...prev, cookieStr]);
    } else {
      res.setHeader("Set-Cookie", [String(prev), cookieStr]);
    }
  } catch (_) {}
}

function isHttpsRequest(req) {
  const proto = String(req?.headers?.["x-forwarded-proto"] || "").toLowerCase();
  const host = String(req?.headers?.host || "").toLowerCase();
  const fullUrl = String(req?.fullUrl || "").toLowerCase();
  const cfVisitor = String(req?.headers?.["cf-visitor"] || "").toLowerCase();
  if (proto === "https" || fullUrl.startsWith("https://") || cfVisitor.includes('"https"')) return true;
  if (
    (process.env.VERCEL || process.env.CF_PAGES) &&
    !host.startsWith("localhost") &&
    !host.startsWith("127.0.0.1")
  ) {
    return true;
  }
  return false;
}

function buildCookieString(name, value, { maxAge = 86400, path = "/", sameSite = "Strict", secure = false } = {}) {
  const parts = [
    `${name}=${encodeURIComponent(String(value || ""))}`,
    `Path=${path}`,
    "HttpOnly",
    `SameSite=${sameSite}`,
    `Max-Age=${maxAge}`
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function setHttpOnlyAuthCookie(res, req, token, maxAge = 86400) {
  appendSetCookieHeader(
    res,
    buildCookieString(AUTH_COOKIE_NAME, token, {
      maxAge,
      path: "/",
      sameSite: "Strict",
      secure: isHttpsRequest(req)
    })
  );
}

function clearHttpOnlyAuthCookie(res, req) {
  appendSetCookieHeader(
    res,
    buildCookieString(AUTH_COOKIE_NAME, "", {
      maxAge: 0,
      path: "/",
      sameSite: "Strict",
      secure: isHttpsRequest(req)
    })
  );
}

function setHttpOnlySecurityCookie(res, req, token, maxAge = 1800) {
  appendSetCookieHeader(
    res,
    buildCookieString(SECURITY_COOKIE_NAME, token, {
      maxAge,
      path: "/api/super",
      sameSite: "Strict",
      secure: isHttpsRequest(req)
    })
  );
}

function clearHttpOnlySecurityCookie(res, req) {
  appendSetCookieHeader(
    res,
    buildCookieString(SECURITY_COOKIE_NAME, "", {
      maxAge: 0,
      path: "/api/super",
      sameSite: "Strict",
      secure: isHttpsRequest(req)
    })
  );
}

async function verifySessionToken(req, sql) {
  const token = extractAuthToken(req);
  if (!token) return null;

  let decoded = null;
  try {
    let secret = await resolveSigningSecret(sql);
    decoded = verifyJwtHS256(token, secret);
    if (!decoded && sql && hasLiveDbEnv() && !isMockOrTestSqlEnv()) {
      const envSecret = String(process.env.JWT_SECRET || "").trim();
      if (!envSecret || envSecret === LEGACY_FALLBACK_JWT_SECRET || envSecret.length < 16) {
        runtimeJwtSecretCache = null;
        secret = await resolveSigningSecret(sql);
        decoded = verifyJwtHS256(token, secret);
      }
    }
  } catch (_) {
    return null;
  }
  if (!decoded || !decoded.id) return null;

  if (sql && shouldEnforceDbSessionCheck(sql)) {
    const querySessionRow = async () => {
      const jtiParam = decoded.jti ? String(decoded.jti) : "";
      return sql`
        SELECT u.id, u.is_active, COALESCE(u.session_version, 1) AS session_version, u.last_logout_at,
               (rt.jti IS NOT NULL) AS is_revoked
        FROM users u
        LEFT JOIN revoked_tokens rt ON rt.jti = ${jtiParam} AND ${Boolean(jtiParam)}
        WHERE u.id = ${parseInt(decoded.id, 10)}
        LIMIT 1
      `;
    };
    try {
      let rows;
      try {
        rows = await querySessionRow();
        sessionSchemaEnsured = true;
      } catch (qErr) {
        await ensureSessionSchema(sql);
        rows = await querySessionRow();
      }
      if (rows && rows.length > 0) {
        const u = rows[0];
        if (u.is_active === false || u.is_revoked === true) return null;
        if (decoded.sv && Number(u.session_version || 1) !== Number(decoded.sv)) return null;
        if (u.last_logout_at && decoded.iat) {
          const logoutMs = new Date(u.last_logout_at).getTime();
          const iatMs = Number(decoded.iat) * 1000;
          if (!isNaN(logoutMs) && iatMs < logoutMs - 2000) return null;
        }
      } else {
        return null;
      }
    } catch (_) {
      return null;
    }
  }

  return decoded;
}

async function revokeUserSessions(sql, userId, { jti = null, bumpVersion = false, markLogout = false } = {}) {
  if (!sql || !userId) return;
  try {
    await ensureSessionSchema(sql);
    const uid = parseInt(userId, 10);
    if (jti) {
      await sql`
        INSERT INTO revoked_tokens (jti, user_id, expires_at, revoked_at)
        VALUES (${String(jti)}, ${uid}, NOW() + INTERVAL '25 hours', NOW())
        ON CONFLICT (jti) DO NOTHING
      `;
      if (Math.random() < 0.05) {
        await sql`DELETE FROM revoked_tokens WHERE expires_at < NOW()`.catch(() => {});
      }
    }
    if (bumpVersion && markLogout) {
      await sql`UPDATE users SET session_version = COALESCE(session_version, 1) + 1, last_logout_at = NOW() WHERE id = ${uid}`;
    } else if (bumpVersion) {
      await sql`UPDATE users SET session_version = COALESCE(session_version, 1) + 1 WHERE id = ${uid}`;
    } else if (markLogout) {
      await sql`UPDATE users SET last_logout_at = NOW() WHERE id = ${uid}`;
    }
  } catch (_) {}
}

function isTrustedOrigin(origin, req = null) {
  if (!origin || typeof origin !== "string") return false;
  const clean = origin.trim().replace(/\/$/, "").toLowerCase();
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(clean)) return true;

  // Allow same-host origin automatically (works for custom domains, *.pages.dev, *.workers.dev, *.vercel.app)
  let reqHost = String(req?.headers?.["x-forwarded-host"] || req?.headers?.host || "").toLowerCase();
  if (!reqHost && req?.fullUrl) {
    try { reqHost = new URL(req.fullUrl).host.toLowerCase(); } catch (_) {}
  }
  if (reqHost) {
    try {
      const originHost = new URL(clean).host.toLowerCase();
      if (originHost === reqHost) return true;
    } catch (_) {}
  }

  // Allow configured ALLOWED_ORIGINS env list
  const extra = String(process.env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((x) => x.trim().replace(/\/$/, "").toLowerCase())
    .filter(Boolean);
  if (extra.includes(clean)) return true;

  // Allow standard deployment preview/prod domains on Cloudflare & Vercel
  if (/^https:\/\/[a-z0-9-]+\.(pages\.dev|workers\.dev|vercel\.app)$/.test(clean)) return true;

  return false;
}

function applyStrictCorsAndCsrf(req, res) {
  const origin = req?.headers?.origin || req?.headers?.Origin || "";
  if (origin) {
    if (isTrustedOrigin(origin, req)) {
      if (typeof res?.setHeader === "function") {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Credentials", "true");
        res.setHeader("Vary", "Origin");
      }
    } else {
      const method = String(req?.method || "GET").toUpperCase();
      const hasCookieAuth = Boolean(parseCookies(req)[AUTH_COOKIE_NAME] || parseCookies(req)[SECURITY_COOKIE_NAME]);
      if (hasCookieAuth || ["POST", "PUT", "DELETE", "PATCH"].includes(method)) {
        return { ok: false, status: 403, error: "Untrusted cross-origin request blocked." };
      }
    }
  }

  const method = String(req?.method || "GET").toUpperCase();
  if (!origin && ["POST", "PUT", "DELETE", "PATCH"].includes(method)) {
    const hasCookieAuth = Boolean(parseCookies(req)[AUTH_COOKIE_NAME] || parseCookies(req)[SECURITY_COOKIE_NAME]);
    const hasBearer = Boolean(req?.headers?.authorization || req?.headers?.Authorization);
    const ref = req?.headers?.referer || req?.headers?.Referer || "";
    if (hasCookieAuth && !hasBearer && ref) {
      try {
        const refOrigin = new URL(ref).origin;
        if (!isTrustedOrigin(refOrigin, req)) {
          return { ok: false, status: 403, error: "Cross-site request blocked (CSRF referer mismatch)." };
        }
      } catch (_) {}
    }
  }

  return { ok: true };
}

module.exports = {
  AUTH_COOKIE_NAME,
  SECURITY_COOKIE_NAME,
  signJwtHS256,
  verifyJwtHS256,
  hashPassword,
  verifyPassword,
  hasLiveDbEnv,
  isProductionRuntime,
  getCachedJwtSecret,
  resolveSigningSecret,
  ensureSessionSchema,
  parseCookies,
  extractAuthToken,
  extractSecurityOtpToken,
  buildDeviceContextHash,
  issueSessionToken,
  verifySessionToken,
  revokeUserSessions,
  setHttpOnlyAuthCookie,
  clearHttpOnlyAuthCookie,
  setHttpOnlySecurityCookie,
  clearHttpOnlySecurityCookie,
  isTrustedOrigin,
  applyStrictCorsAndCsrf
};
