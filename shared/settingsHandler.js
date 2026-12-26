const { getSQL } = require("./db");
const { extractAuthToken, verifySessionToken, hashPassword, revokeUserSessions } = require("./authSession");
const { sendEmailUniversal } = require("../lib/email");
const { generateSecureOtp, safeErrorPayload } = require("./sqlSafety");

let otpTableEnsured = false;

async function ensureOtpTable(sql) {
  if (otpTableEnsured) return;
  try {
    await sql`
      CREATE TABLE IF NOT EXISTS user_password_otps (
        id SERIAL PRIMARY KEY,
        user_id INT NOT NULL,
        email VARCHAR(255) NOT NULL,
        otp_code VARCHAR(12) NOT NULL,
        expires_at TIMESTAMP NOT NULL,
        is_used BOOLEAN DEFAULT false,
        created_at TIMESTAMP DEFAULT NOW()
      )
    `;
    otpTableEnsured = true;
  } catch (_) {}
}

function maskEmail(email) {
  if (!email || !email.includes("@")) return "";
  const [name, dom] = email.split("@");
  if (name.length <= 2) return `${name[0] || "*"}***@${dom}`;
  return `${name.slice(0, 2)}***@${dom}`;
}

async function sendPasswordResetOtpMail(sql, targetEmail, otpCode, username) {
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:500px;margin:0 auto;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
      <div style="background:linear-gradient(135deg,#b91c1c,#f59e0b);color:#fff;padding:20px 24px;">
        <h2 style="margin:0;font-size:18px;">iPOS Password Reset OTP</h2>
      </div>
      <div style="padding:24px;color:#1e293b;">
        <p>Hello <strong>${username}</strong>,</p>
        <p>Your one-time verification code to reset your iPOS password is:</p>
        <div style="background:#fff7ed;border:2px dashed #ea580c;border-radius:10px;padding:16px;text-align:center;margin:18px 0;">
          <span style="font-size:32px;font-weight:800;letter-spacing:8px;color:#c2410c;font-family:monospace;">${otpCode}</span>
        </div>
        <p style="font-size:12px;color:#64748b;">Valid for 10 minutes. Never share this code with anyone.</p>
      </div>
    </div>
  `;
  return sendEmailUniversal({
    to: targetEmail,
    subject: `🔐 iPOS Password Reset OTP: ${otpCode}`,
    html,
    text: `Your iPOS password reset OTP is ${otpCode}. Valid for 10 minutes.`,
    fromName: "iPOS Security"
  });
}

async function handleSettings(req, res) {
  if (!extractAuthToken(req)) return res.status(401).json({ error: "Unauthorized" });
  const sql = getSQL();
  await ensureOtpTable(sql);
  const user = await verifySessionToken(req, sql);
  if (!user) return res.status(401).json({ error: "Unauthorized" });

  const action = String(req.query.action || req.body?.action || "get-profile").toLowerCase();

  try {
    if (action === "get-profile") {
      const rows = await sql`
        SELECT u.id, u.username, u.full_name, u.email, u.phone, u.role, u.restaurant_id, u.created_at,
               r.name AS restaurant_name
        FROM users u
        LEFT JOIN restaurants r ON u.restaurant_id = r.id
        WHERE u.id = ${user.id} LIMIT 1
      `;
      if (!rows.length) return res.status(404).json({ error: "User not found" });
      return res.status(200).json({ success: true, user: rows[0] });
    }

    if (action === "update-profile") {
      const { full_name, email, phone } = req.body || {};
      if (!full_name || !String(full_name).trim()) {
        return res.status(400).json({ error: "Full name is required" });
      }
      const rows = await sql`
        UPDATE users
        SET full_name = ${String(full_name).trim().slice(0, 140)},
            email = ${email ? String(email).trim().slice(0, 180) : null},
            phone = ${phone ? String(phone).trim().slice(0, 30) : null}
        WHERE id = ${user.id}
        RETURNING id, username, full_name, email, phone, role, restaurant_id
      `;
      return res.status(200).json({ success: true, message: "Profile updated", user: rows[0] });
    }

    if (action === "send-otp") {
      const rows = await sql`SELECT id, username, email FROM users WHERE id = ${user.id} LIMIT 1`;
      if (!rows.length || !rows[0].email) {
        return res.status(400).json({ error: "Please save an email address on your profile first." });
      }
      const otp = generateSecureOtp(6);
      await sql`
        INSERT INTO user_password_otps (user_id, email, otp_code, expires_at)
        VALUES (${user.id}, ${rows[0].email}, ${otp}, NOW() + INTERVAL '10 minutes')
      `;
      const mailRes = await sendPasswordResetOtpMail(sql, rows[0].email, otp, rows[0].username);
      if (!mailRes.success) {
        return res.status(500).json({ error: mailRes.error || "Failed to send OTP email" });
      }
      return res.status(200).json({
        success: true,
        message: `OTP sent to ${maskEmail(rows[0].email)}`
      });
    }

    if (action === "reset-password-otp") {
      const { otp_code, new_password } = req.body || {};
      if (!otp_code || !new_password || String(new_password).length < 6) {
        return res.status(400).json({ error: "Valid OTP and password (min 6 chars) required" });
      }
      const otps = await sql`
        SELECT * FROM user_password_otps
        WHERE user_id = ${user.id} AND otp_code = ${String(otp_code).trim()}
          AND is_used = false AND expires_at > NOW()
        ORDER BY id DESC LIMIT 1
      `;
      if (!otps.length) return res.status(400).json({ error: "Invalid or expired OTP" });
      await sql`UPDATE user_password_otps SET is_used = true WHERE id = ${otps[0].id}`;
      const newHash = hashPassword(new_password);
      await sql`UPDATE users SET password_hash = ${newHash} WHERE id = ${user.id}`;
      await revokeUserSessions(sql, user.id, { bumpVersion: true });
      return res.status(200).json({ success: true, message: "Password updated successfully!" });
    }

    return res.status(400).json({ error: "Unknown settings action" });
  } catch (err) {
    return res.status(500).json(safeErrorPayload("Settings error", err));
  }
}

module.exports = {
  ensureOtpTable,
  maskEmail,
  sendPasswordResetOtpMail,
  handleSettings
};
