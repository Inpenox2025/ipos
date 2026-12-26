function getCredentials(env = {}) {
  const user =
    env.GMAIL_USER ||
    env.INSPENOX_GMAIL_USER ||
    (typeof process !== "undefined" && process.env && (process.env.GMAIL_USER || process.env.INSPENOX_GMAIL_USER)) ||
    "";
  const pass =
    env.GMAIL_APP_PASSWORD ||
    env.INSPENOX_GMAIL_APP_PASSWORD ||
    env.GMAIL_APP_CODE ||
    (typeof process !== "undefined" &&
      process.env &&
      (process.env.GMAIL_APP_PASSWORD || process.env.INSPENOX_GMAIL_APP_PASSWORD || process.env.GMAIL_APP_CODE)) ||
    "";

  return {
    user: String(user || "").trim(),
    pass: String(pass || "").replace(/\s+/g, "").trim()
  };
}

/**
 * Dual-runtime transactional mailer:
 * - Cloudflare Workers / Pages: uses worker-mailer over cloudflare:sockets
 * - Vercel / Node.js: uses nodemailer (supports custom company SMTP or Gmail credentials)
 */
async function sendEmailUniversal({ to, subject, html, text, smtpConfig = null, fromName = "iPOS Restaurant", env = {} }) {
  if (!to || !String(to).includes("@")) {
    return { success: false, error: "Invalid recipient email" };
  }

  const creds = getCredentials(env);
  const host = smtpConfig?.smtp_host || "smtp.gmail.com";
  const port = parseInt(smtpConfig?.smtp_port || 465, 10);
  const secure = smtpConfig ? (String(smtpConfig.smtp_secure || "").toLowerCase() === "ssl" || port === 465) : true;
  const user = smtpConfig?.smtp_user || smtpConfig?.from_email || creds.user;
  const pass = smtpConfig?.smtp_password || creds.pass;
  const fromEmail = smtpConfig?.from_email || user;

  if (!user || !pass) {
    return { success: false, error: "SMTP / Email credentials are not configured in environment or settings." };
  }

  // Strategy 1: Cloudflare WorkerMailer (cloudflare:sockets) when running on Cloudflare runtime
  const isCloudflareRuntime =
    typeof globalThis.WebSocketPair !== "undefined" ||
    (typeof navigator !== "undefined" && /Cloudflare-Workers/i.test(navigator.userAgent || ""));

  if (isCloudflareRuntime) {
    try {
      const wm = require("worker-mailer");
      if (wm && wm.WorkerMailer) {
        await wm.WorkerMailer.send(
          {
            host,
            port,
            secure,
            credentials: { username: user, password: pass },
            authType: ["login", "plain"]
          },
          {
            from: { name: fromName, email: fromEmail },
            to,
            subject,
            html,
            text: text || subject
          }
        );
        return { success: true, engine: "worker-mailer", from_email: fromEmail };
      }
    } catch (wmErr) {
      console.warn("[email] WorkerMailer fallback:", wmErr.message);
    }
  }

  // Strategy 2: Node.js nodemailer
  try {
    const nodemailer = require("nodemailer");
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass },
      tls: { rejectUnauthorized: process.env.SMTP_ALLOW_INSECURE_TLS !== "1" },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000
    });
    const info = await transporter.sendMail({
      from: `"${String(fromName).replace(/["\r\n]+/g, "")}" <${fromEmail}>`,
      to,
      subject,
      html,
      text: text || subject
    });
    return { success: true, messageId: info.messageId, engine: "nodemailer", from_email: fromEmail };
  } catch (nmErr) {
    return { success: false, error: nmErr.message };
  }
}

module.exports = {
  getCredentials,
  sendEmailUniversal
};
