const express = require("express");
const fs = require("fs");
const path = require("path");

function loadEnv() {
  const envPath = path.join(__dirname, ".env.local");
  const fallbackPath = path.join(__dirname, ".env");
  let envFile = null;
  if (fs.existsSync(envPath)) envFile = envPath;
  else if (fs.existsSync(fallbackPath)) envFile = fallbackPath;

  if (envFile) {
    console.log(`[INFO] Loading env from ${path.basename(envFile)}`);
    const lines = fs.readFileSync(envFile, "utf8").split(/\r?\n/);
    for (const line of lines) {
      if (line.trim().startsWith("#") || !line.trim()) continue;
      const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?$/);
      if (match) {
        let value = (match[2] || "").trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          value = value.substring(1, value.length - 1);
        }
        process.env[match[1]] = value;
      }
    }
  } else {
    console.log("[INFO] No .env.local or .env found. Using process environment variables.");
  }
}
loadEnv();

const app = express();
app.use(express.json({ limit: "15mb" }));

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.path.startsWith("/api") || req.path.startsWith("/admin") || req.path.startsWith("/shared")) {
    res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex");
  }
  next();
});

const DEV_BUILD_ID = process.env.APP_BUILD_ID || `dev-${Date.now()}`;
process.env.APP_BUILD_ID = DEV_BUILD_ID;

const { applyStrictCorsAndCsrf } = require("./shared/authSession");
app.use((req, res, next) => {
  const cors = applyStrictCorsAndCsrf(req, res);
  if (!cors.ok) {
    return res.status(cors.status || 403).json({ error: cors.error });
  }
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type,Authorization,X-Security-Token,X-Erp-Session-Mode");
  res.setHeader("Access-Control-Expose-Headers", "X-App-Build-Id, X-App-Build-Seq");
  if (req.method === "OPTIONS") return res.status(200).end();
  next();
});

function runHandler(handlerPath) {
  return async (req, res) => {
    try {
      if (req.params && req.params.id) {
        req.query = req.query || {};
        req.query.id = req.params.id;
      }
      const handler = require(handlerPath);
      await handler(req, res);
    } catch (err) {
      console.error(`[ERROR] ${handlerPath}:`, err);
      const { safeErrorPayload } = require("./shared/sqlSafety");
      if (!res.headersSent) {
        res.status(500).json(safeErrorPayload("Server handler failed", err));
      }
    }
  };
}

// 9 Serverless API Route Mappings (Vercel <=12 cap + Cloudflare Pages parity)
app.all("/api/setup", runHandler("./api/setup"));

app.all("/api/auth/login", (req, _res, next) => { req.query.action = "login"; next(); }, runHandler("./api/auth"));
app.all("/api/auth/logout", (req, _res, next) => { req.query.action = "logout"; next(); }, runHandler("./api/auth"));
app.all("/api/auth/heartbeat", (req, _res, next) => { req.query.action = "heartbeat"; next(); }, runHandler("./api/auth"));
app.all("/api/auth/me", (req, _res, next) => { req.query.action = "me"; next(); }, runHandler("./api/auth"));
app.all("/api/auth/change-password", (req, _res, next) => { req.query.action = "change-password"; next(); }, runHandler("./api/auth"));
app.all("/api/auth", runHandler("./api/auth"));
app.all("/api/settings", runHandler("./api/auth"));
app.all("/api/notifications", runHandler("./api/auth"));

app.all("/api/super", runHandler("./api/super"));
app.all("/api/inventory", runHandler("./api/inventory"));
app.all("/api/tables", runHandler("./api/tables"));
app.all("/api/orders", runHandler("./api/orders"));
app.all("/api/pos", runHandler("./api/pos"));
app.all("/api/reports", runHandler("./api/reports"));
app.all("/api/employees/:id", runHandler("./api/employees"));
app.all("/api/employees", runHandler("./api/employees"));

app.get("/version.json", (_req, res) => {
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  res.sendFile(path.join(__dirname, "version.json"));
});

app.get("/admin/pos.webmanifest", (_req, res) => {
  res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(path.join(__dirname, "admin", "pos.webmanifest"));
});

// Block direct static download of private backend/config files
app.use((req, res, next) => {
  const p = String(req.path || "").toLowerCase();
  if (
    p.startsWith("/shared/") ||
    p.startsWith("/lib/") ||
    p.startsWith("/functions/") ||
    p.startsWith("/scripts/") ||
    p.startsWith("/tests/") ||
    p.startsWith("/node_modules/") ||
    p.startsWith("/public/") ||
    p.startsWith("/.") ||
    p === "/package.json" ||
    p === "/package-lock.json" ||
    p === "/vercel.json" ||
    p === "/wrangler.toml" ||
    p === "/dev-server.js" ||
    p.endsWith(".md") ||
    /^\/api\/[^/]+\.js$/i.test(p)
  ) {
    return res.status(404).json({ error: "Not found" });
  }
  next();
});

app.use(express.static(__dirname));

app.get("/menu", (_req, res) => {
  res.sendFile(path.join(__dirname, "menu.html"));
});
app.get("/admin", (_req, res) => {
  res.sendFile(path.join(__dirname, "admin", "index.html"));
});
app.get("/admin/dashboard", (_req, res) => {
  res.sendFile(path.join(__dirname, "admin", "dashboard.html"));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`[READY] iPOS Restaurant Platform running at http://localhost:${PORT}`);
  console.log(`[INFO] Showcase & Booking: http://localhost:${PORT}/`);
  console.log(`[INFO] QR Menu Portal:     http://localhost:${PORT}/menu.html`);
  console.log(`[INFO] Admin & POS Login:  http://localhost:${PORT}/admin`);
  console.log(`[INFO] Initialize DB once: http://localhost:${PORT}/api/setup`);
});
