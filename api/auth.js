const { getSQL } = require("../shared/db");
const {
  ensureSessionSchema,
  extractAuthToken,
  issueSessionToken,
  verifySessionToken,
  verifyPassword,
  hashPassword,
  revokeUserSessions,
  setHttpOnlyAuthCookie,
  clearHttpOnlyAuthCookie,
  clearHttpOnlySecurityCookie
} = require("../shared/authSession");
const { handleSettings, ensureOtpTable, maskEmail, sendPasswordResetOtpMail } = require("../shared/settingsHandler");
const { ensureMenuCatalogSynced } = require("../shared/menuCatalog");
const { generateSecureOtp, isSuperadminUser, safeErrorPayload } = require("../shared/sqlSafety");
const { handleNotifications } = require("../shared/notificationCenter");
const {
  getClientIp,
  SECURITY_ONLY_MENU_KEYS,
  checkLoginBlocked,
  logLoginAudit,
  recordLoginFailure,
  recordLoginSuccess,
  withRequestMonitor
} = require("../shared/securityMonitor");

async function loadEffectiveMenusForUser(sql, user) {
  await ensureMenuCatalogSynced(sql);
  const roleLower = String(user.role || "").toLowerCase().trim();

  if (roleLower === "superadmin") {
    return sql`
      SELECT m.menu_key, m.menu_label, m.icon, m.sort_order,
             mc.category_key, mc.category_label, mc.icon AS category_icon, mc.sort_order AS cat_sort
      FROM menus m
      JOIN menu_categories mc ON m.category_id = mc.id
      WHERE m.is_active = true
      ORDER BY mc.sort_order ASC, m.sort_order ASC, m.id ASC
    `;
  }

  let customKeys = null;
  if (user.custom_menus_json && String(user.custom_menus_json).trim() !== "") {
    try {
      const parsed = JSON.parse(user.custom_menus_json);
      if (Array.isArray(parsed)) {
        customKeys = parsed.filter((k) => !SECURITY_ONLY_MENU_KEYS.includes(k));
      }
    } catch (_) {}
  }

  if (Array.isArray(customKeys)) {
    if (customKeys.length === 0) return [];
    return sql`
      SELECT m.menu_key, m.menu_label, m.icon, m.sort_order,
             mc.category_key, mc.category_label, mc.icon AS category_icon, mc.sort_order AS cat_sort
      FROM menus m
      JOIN menu_categories mc ON m.category_id = mc.id
      WHERE m.is_active = true AND m.menu_key = ANY(${customKeys})
      ORDER BY mc.sort_order ASC, m.sort_order ASC, m.id ASC
    `;
  }

  const restId = user.restaurant_id ? parseInt(user.restaurant_id, 10) : null;
  if (restId) {
    const mapped = await sql`
      SELECT m.menu_key, COALESCE(rmm.menu_label, m.menu_label) AS menu_label,
             COALESCE(rmm.menu_icon, m.icon) AS icon, m.sort_order,
             mc.category_key, mc.category_label, mc.icon AS category_icon, mc.sort_order AS cat_sort
      FROM role_menu_mappings rmm
      JOIN menus m ON rmm.menu_key = m.menu_key
      JOIN menu_categories mc ON m.category_id = mc.id
      WHERE rmm.restaurant_id = ${restId}
        AND LOWER(rmm.role_name) = ${roleLower}
        AND m.is_active = true
        AND m.menu_key != ALL(${SECURITY_ONLY_MENU_KEYS})
      ORDER BY mc.sort_order ASC, m.sort_order ASC, m.id ASC
    `;
    if (mapped.length > 0) return mapped;
  }

  // Fallback baseline (My Profile & Notifications) if role hasn't been mapped yet
  return sql`
    SELECT m.menu_key, m.menu_label, m.icon, m.sort_order,
           mc.category_key, mc.category_label, mc.icon AS category_icon, mc.sort_order AS cat_sort
    FROM menus m
    JOIN menu_categories mc ON m.category_id = mc.id
    WHERE m.is_active = true AND m.menu_key IN ('gen_settings', 'gen_security', 'gen_notifications')
    ORDER BY mc.sort_order ASC, m.sort_order ASC
  `;
}

module.exports = withRequestMonitor("auth", async function handler(req, res) {
  if (req.method === "OPTIONS") return res.status(200).end();

  const rawAction = req.query.action || req.body?.action;
  if (rawAction === "not-found" || rawAction === "forbidden") {
    return res.status(404).json({ error: "Not found" });
  }

  const action =
    rawAction ||
    (req.url && req.url.includes("/login")
      ? "login"
      : req.url && req.url.includes("/logout")
        ? "logout"
        : req.url && req.url.includes("/me")
          ? "me"
          : req.url && req.url.includes("/heartbeat")
            ? "heartbeat"
            : req.url && req.url.includes("/change-password")
              ? "change-password"
              : null);

  const settingsActions = ["get-profile", "update-profile", "send-otp", "reset-password-otp"];
  if (settingsActions.includes(action) || (req.url && req.url.includes("/settings"))) {
    return handleSettings(req, res);
  }
  if ((req.url && req.url.includes("/notifications")) || (action && String(action).startsWith("notifications-"))) {
    return handleNotifications(req, res);
  }

  if (["me", "heartbeat", "change-password"].includes(action) && !extractAuthToken(req)) {
    return res.status(401).json({ error: "Unauthorized. Please login." });
  }
  if (action === "logout" && !extractAuthToken(req)) {
    clearHttpOnlyAuthCookie(res, req);
    clearHttpOnlySecurityCookie(res, req);
    return res.status(200).json({ success: true });
  }

  const sql = getSQL();

  // 1. LOGIN
  if (action === "login") {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    try {
      const { username, password } = req.body || {};
      if (!username || !password) {
        return res.status(400).json({ error: "Username and password are required" });
      }
      const identifier = String(username).trim();
      const clientIp = getClientIp(req);
      const userAgent = req.headers?.["user-agent"] || "";

      const blockStatus = await checkLoginBlocked(sql, clientIp, identifier);
      if (blockStatus.blocked) {
        await logLoginAudit(sql, {
          usernameAttempted: identifier,
          eventType: "login_blocked",
          ip: clientIp,
          ua: userAgent,
          reason: blockStatus.blockRecord?.block_reason || "IP blocked"
        });
        return res.status(429).json({
          error: `Login temporarily blocked for IP ${clientIp} due to too many failed attempts.`,
          blocked: true
        });
      }

      const rows = await sql`
        SELECT u.*, r.name AS restaurant_name, r.slug AS restaurant_slug,
               r.city AS restaurant_city, r.state AS restaurant_state,
               r.gstin AS restaurant_gstin, r.upi_id AS restaurant_upi,
               r.kot_printer_width, r.prep_sla_minutes, r.gst_rate_default
        FROM users u
        LEFT JOIN restaurants r ON u.restaurant_id = r.id
        WHERE (u.username = ${identifier} OR u.email = ${identifier} OR u.phone = ${identifier})
          AND u.is_active = true
        LIMIT 1
      `;

      if (!rows.length) {
        const failRes = await recordLoginFailure(sql, {
          ip: clientIp,
          identifier,
          reason: "Unknown username or inactive account",
          ua: userAgent
        });
        if (failRes.blockedNow) {
          return res.status(429).json({ error: `IP ${clientIp} blocked after repeated failed attempts.`, blocked: true });
        }
        return res.status(401).json({ error: "Invalid credentials" });
      }

      const user = rows[0];
      const valid = await verifyPassword(password, user.password_hash);
      if (!valid) {
        const failRes = await recordLoginFailure(sql, {
          ip: clientIp,
          identifier,
          userId: user.id,
          restaurantId: user.restaurant_id,
          role: user.role,
          reason: "Wrong password",
          ua: userAgent
        });
        if (failRes.blockedNow) {
          return res.status(429).json({ error: `IP ${clientIp} blocked after repeated failed attempts.`, blocked: true });
        }
        return res.status(401).json({ error: "Invalid credentials" });
      }

      await recordLoginSuccess(sql, { ip: clientIp, identifier, user, ua: userAgent });
      await ensureSessionSchema(sql);
      await sql`UPDATE users SET last_login_at = NOW(), last_logout_at = NULL WHERE id = ${user.id}`;

      const { token } = await issueSessionToken(sql, user, req);
      setHttpOnlyAuthCookie(res, req, token, 86400);
      const wantsCookieOnly = String(req.headers?.["x-erp-session-mode"] || "").toLowerCase() === "httponly";

      const [menus, restaurants] = await Promise.all([
        loadEffectiveMenusForUser(sql, user),
        isSuperadminUser(user)
          ? sql`SELECT id, parent_restaurant_id, name, slug, city, state, phone, gstin, upi_id, kot_printer_width, prep_sla_minutes, gst_rate_default, service_charge_pct, is_active FROM restaurants ORDER BY id ASC`
          : user.restaurant_id
            ? sql`SELECT id, parent_restaurant_id, name, slug, city, state, phone, gstin, upi_id, kot_printer_width, prep_sla_minutes, gst_rate_default, service_charge_pct, is_active FROM restaurants WHERE id = ${user.restaurant_id} OR parent_restaurant_id = ${user.restaurant_id} ORDER BY id ASC`
            : Promise.resolve([])
      ]);

      return res.status(200).json({
        success: true,
        cookie_auth: true,
        ...(wantsCookieOnly ? {} : { token }),
        session_timeout_seconds: isSuperadminUser(user) ? null : 600,
        user: {
          id: user.id,
          username: user.username,
          full_name: user.full_name || user.username,
          email: user.email,
          phone: user.phone,
          role: user.role,
          restaurant_id: user.restaurant_id,
          company_id: user.restaurant_id,
          restaurant_name: user.restaurant_name,
          restaurant_slug: user.restaurant_slug,
          kot_printer_width: user.kot_printer_width || "80mm",
          prep_sla_minutes: user.prep_sla_minutes || 15
        },
        menus,
        restaurants
      });
    } catch (err) {
      return res.status(500).json(safeErrorPayload("Login error", err));
    }
  }

  // 2. LOGOUT
  if (action === "logout") {
    const decoded = await verifySessionToken(req, sql).catch(() => null);
    if (decoded) {
      await revokeUserSessions(sql, decoded.id, { jti: decoded.jti || null, markLogout: true });
    }
    clearHttpOnlyAuthCookie(res, req);
    clearHttpOnlySecurityCookie(res, req);
    return res.status(200).json({ success: true });
  }

  // 3. FORGOT PASSWORD (PUBLIC OTP FLOW)
  if (action === "forgot-password-init") {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    try {
      await ensureOtpTable(sql);
      const { identifier, email } = req.body || {};
      if (!identifier) return res.status(400).json({ error: "Username, email, or phone is required" });
      const cleanId = String(identifier).trim();
      const rows = await sql`
        SELECT id, username, email FROM users
        WHERE (username = ${cleanId} OR email = ${cleanId} OR phone = ${cleanId}) AND is_active = true
        LIMIT 1
      `;
      if (!rows.length) return res.status(404).json({ error: "No active account matched this identifier" });
      const targetUser = rows[0];
      const targetEmail = (targetUser.email || email || "").trim();
      if (!targetEmail) {
        return res.status(200).json({ success: true, needs_email: true });
      }
      if (!targetUser.email && email) {
        await sql`UPDATE users SET email = ${targetEmail} WHERE id = ${targetUser.id}`;
      }
      const otp = generateSecureOtp(6);
      await sql`
        INSERT INTO user_password_otps (user_id, email, otp_code, expires_at)
        VALUES (${targetUser.id}, ${targetEmail}, ${otp}, NOW() + INTERVAL '10 minutes')
      `;
      const sent = await sendPasswordResetOtpMail(sql, targetEmail, otp, targetUser.username);
      if (!sent.success) {
        return res.status(500).json({ error: sent.error || "Unable to send OTP email" });
      }
      return res.status(200).json({
        success: true,
        needs_email: false,
        masked_email: maskEmail(targetEmail),
        message: `6-digit OTP sent to ${maskEmail(targetEmail)}`
      });
    } catch (err) {
      return res.status(500).json(safeErrorPayload("Password reset init failed", err));
    }
  }

  if (action === "forgot-password-reset") {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    try {
      await ensureOtpTable(sql);
      const { identifier, otp_code, new_password } = req.body || {};
      if (!identifier || !otp_code || !new_password || String(new_password).length < 6) {
        return res.status(400).json({ error: "Identifier, OTP, and password (min 6 chars) required" });
      }
      const cleanId = String(identifier).trim();
      const rows = await sql`
        SELECT id FROM users
        WHERE (username = ${cleanId} OR email = ${cleanId} OR phone = ${cleanId}) AND is_active = true
        LIMIT 1
      `;
      if (!rows.length) return res.status(404).json({ error: "Account not found" });
      const uid = rows[0].id;
      const otps = await sql`
        SELECT id FROM user_password_otps
        WHERE user_id = ${uid} AND otp_code = ${String(otp_code).trim()}
          AND is_used = false AND expires_at > NOW()
        ORDER BY id DESC LIMIT 1
      `;
      if (!otps.length) return res.status(400).json({ error: "Invalid or expired OTP code" });
      await sql`UPDATE user_password_otps SET is_used = true WHERE id = ${otps[0].id}`;
      await sql`UPDATE users SET password_hash = ${hashPassword(new_password)} WHERE id = ${uid}`;
      await revokeUserSessions(sql, uid, { bumpVersion: true });
      return res.status(200).json({ success: true, message: "Password reset successful. Please sign in." });
    } catch (err) {
      return res.status(500).json(safeErrorPayload("Password reset failed", err));
    }
  }

  // 4. AUTHENTICATED ME / HEARTBEAT / CHANGE-PASSWORD
  const caller = await verifySessionToken(req, sql);
  if (!caller) return res.status(401).json({ error: "Unauthorized. Please login." });

  if (action === "heartbeat") {
    return res.status(200).json({ success: true, server_time: new Date().toISOString() });
  }

  if (action === "me") {
    try {
      const menusOnly = String(req.query.menus_only || "") === "1";
      const rows = await sql`
        SELECT u.*, r.name AS restaurant_name, r.slug AS restaurant_slug,
               r.city AS restaurant_city, r.state AS restaurant_state,
               r.gstin AS restaurant_gstin, r.upi_id AS restaurant_upi,
               r.kot_printer_width, r.prep_sla_minutes, r.gst_rate_default, r.service_charge_pct
        FROM users u
        LEFT JOIN restaurants r ON u.restaurant_id = r.id
        WHERE u.id = ${caller.id} AND u.is_active = true
        LIMIT 1
      `;
      if (!rows.length) return res.status(401).json({ error: "User inactive or deleted" });
      const u = rows[0];
      const menus = await loadEffectiveMenusForUser(sql, u);

      let restaurants = [];
      if (!menusOnly) {
        restaurants = isSuperadminUser(u)
          ? await sql`SELECT id, parent_restaurant_id, name, slug, city, state, phone, gstin, upi_id, kot_printer_width, prep_sla_minutes, gst_rate_default, service_charge_pct, is_active FROM restaurants ORDER BY id ASC`
          : u.restaurant_id
            ? await sql`SELECT id, parent_restaurant_id, name, slug, city, state, phone, gstin, upi_id, kot_printer_width, prep_sla_minutes, gst_rate_default, service_charge_pct, is_active FROM restaurants WHERE id = ${u.restaurant_id} OR parent_restaurant_id = ${u.restaurant_id} ORDER BY id ASC`
            : [];
      }

      return res.status(200).json({
        success: true,
        session_timeout_seconds: isSuperadminUser(u) ? null : 600,
        user: {
          id: u.id,
          username: u.username,
          full_name: u.full_name || u.username,
          email: u.email,
          phone: u.phone,
          role: u.role,
          restaurant_id: u.restaurant_id,
          company_id: u.restaurant_id,
          restaurant_name: u.restaurant_name,
          restaurant_slug: u.restaurant_slug,
          kot_printer_width: u.kot_printer_width || "80mm",
          prep_sla_minutes: u.prep_sla_minutes || 15
        },
        menus,
        ...(menusOnly ? {} : { restaurants })
      });
    } catch (err) {
      return res.status(500).json(safeErrorPayload("Session lookup failed", err));
    }
  }

  if (action === "change-password") {
    if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
    try {
      const { current_password, new_password } = req.body || {};
      if (!current_password || !new_password || String(new_password).length < 6) {
        return res.status(400).json({ error: "Current password and new password (min 6 chars) required" });
      }
      const rows = await sql`SELECT id, password_hash FROM users WHERE id = ${caller.id} LIMIT 1`;
      if (!rows.length) return res.status(404).json({ error: "User not found" });
      const ok = await verifyPassword(current_password, rows[0].password_hash);
      if (!ok) return res.status(400).json({ error: "Current password is incorrect" });
      await sql`UPDATE users SET password_hash = ${hashPassword(new_password)} WHERE id = ${caller.id}`;
      await revokeUserSessions(sql, caller.id, { bumpVersion: true });
      return res.status(200).json({ success: true, message: "Password changed successfully" });
    } catch (err) {
      return res.status(500).json(safeErrorPayload("Change password failed", err));
    }
  }

  return res.status(400).json({ error: "Invalid auth action" });
});
