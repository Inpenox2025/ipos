const { isSuperadminUser, toSafeInt, safeErrorPayload } = require("./sqlSafety");
const { getClientIp, getSecurityPolicy, ensureSecurityMonitorSchema } = require("./securityMonitor");
const { ensureAuditLogsSchema } = require("./auditTrail");

async function handleSecurityAdminAction(sql, req, res, action, user) {
  if (!isSuperadminUser(user)) {
    return res.status(403).json({ error: "Access restricted to Superadmin only." });
  }

  await ensureSecurityMonitorSchema(sql);

  try {
    if (action === "security-access-status") {
      return res.status(200).json({ success: true, authorized: true, ip: getClientIp(req) });
    }

    if (action === "security-logs-summary") {
      const [policy, statsRows] = await Promise.all([
        getSecurityPolicy(sql),
        sql`
          SELECT
            COUNT(*)::int AS total_events,
            COUNT(*) FILTER (WHERE event_type = 'login_success')::int AS success_count,
            COUNT(*) FILTER (WHERE event_type = 'login_failed')::int AS failed_count,
            COUNT(*) FILTER (WHERE event_type = 'login_blocked')::int AS blocked_count
          FROM login_audit_logs
          WHERE created_at > NOW() - INTERVAL '30 days'
        `
      ]);
      const blockedRows = await sql`SELECT COUNT(*)::int AS active_blocks FROM ip_login_blocks WHERE is_blocked = true`;
      return res.status(200).json({
        success: true,
        policy,
        stats: {
          ...(statsRows[0] || {}),
          active_blocks: blockedRows[0]?.active_blocks || 0
        }
      });
    }

    if (action === "security-logs-list") {
      const limit = Math.min(200, Math.max(10, parseInt(req.query.limit || 50, 10) || 50));
      const logs = await sql`SELECT * FROM login_audit_logs ORDER BY id DESC LIMIT ${limit}`;
      return res.status(200).json({ success: true, logs });
    }

    if (action === "security-blocked-list") {
      const blocks = await sql`SELECT * FROM ip_login_blocks ORDER BY is_blocked DESC, last_attempt_at DESC LIMIT 100`;
      return res.status(200).json({ success: true, blocks });
    }

    if (action === "security-policy-save") {
      const { login_protection_enabled, max_wrong_attempts, lockout_scope, auto_unlock_minutes } = req.body || {};
      await sql`
        UPDATE security_settings
        SET login_protection_enabled = ${login_protection_enabled !== false},
            max_wrong_attempts = ${Math.max(2, parseInt(max_wrong_attempts || 5, 10))},
            lockout_scope = ${lockout_scope === "ip_and_user" ? "ip_and_user" : "ip_only"},
            auto_unlock_minutes = ${Math.max(0, parseInt(auto_unlock_minutes || 0, 10))},
            updated_by = ${user.id},
            updated_at = NOW()
        WHERE id = 1
      `;
      return res.status(200).json({ success: true, message: "Security policy updated." });
    }

    if (action === "security-ip-unblock") {
      const id = toSafeInt(req.body?.id || req.query?.id);
      if (!id) return res.status(400).json({ error: "Block ID required" });
      await sql`
        UPDATE ip_login_blocks
        SET is_blocked = false, failed_attempts = 0, unblocked_at = NOW(), unblocked_by = ${user.id}
        WHERE id = ${id}
      `;
      return res.status(200).json({ success: true, message: "IP unblocked successfully." });
    }

    if (action === "security-server-summary") {
      const [summaryRows, endpointStats, recentReqs] = await Promise.all([
        sql`
          SELECT
            COUNT(*)::int AS total_requests,
            COALESCE(AVG(duration_ms), 0)::int AS avg_duration_ms,
            COALESCE(AVG(db_ms), 0)::int AS avg_db_ms,
            COALESCE(SUM(query_count), 0)::int AS total_queries,
            COUNT(*) FILTER (WHERE status_code >= 400)::int AS error_count
          FROM server_request_metrics
          WHERE created_at > NOW() - INTERVAL '24 hours'
        `,
        sql`
          SELECT endpoint, COALESCE(action, 'default') AS action, method,
                 COUNT(*)::int AS hits,
                 COALESCE(AVG(duration_ms), 0)::int AS avg_ms,
                 COUNT(*) FILTER (WHERE status_code >= 400)::int AS errors
          FROM server_request_metrics
          WHERE created_at > NOW() - INTERVAL '24 hours'
          GROUP BY endpoint, action, method
          ORDER BY hits DESC LIMIT 30
        `,
        sql`SELECT * FROM server_request_metrics ORDER BY id DESC LIMIT 50`
      ]);
      return res.status(200).json({
        success: true,
        summary: summaryRows[0] || {},
        endpoints: endpointStats,
        recent_requests: recentReqs
      });
    }

    if (action === "security-audit-logs") {
      await ensureAuditLogsSchema(sql);
      const limit = Math.min(200, Math.max(10, parseInt(req.query.limit || 50, 10) || 50));
      const logs = await sql`SELECT * FROM audit_logs ORDER BY id DESC LIMIT ${limit}`;
      return res.status(200).json({ success: true, logs });
    }

    return res.status(400).json({ error: "Unknown security admin action" });
  } catch (err) {
    return res.status(500).json(safeErrorPayload("Security admin error", err));
  }
}

module.exports = { handleSecurityAdminAction };
