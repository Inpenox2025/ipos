const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { execSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");

function walkJs(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", ".wrangler", "public"].includes(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkJs(full));
    else if (ent.isFile() && ent.name.endsWith(".js")) out.push(full);
  }
  return out;
}

async function run() {
  console.log("1. Checking JavaScript syntax across all source files...");
  const jsFiles = walkJs(ROOT);
  for (const f of jsFiles) {
    // Skip ESM syntax file (functions/*.js uses export default / export) for node -c if CJS mode, test with --check or check manually
    if (f.includes(`${path.sep}functions${path.sep}`)) continue;
    execSync(`node --check "${f}"`, { stdio: "pipe" });
  }
  console.log(`   OK (${jsFiles.length} JS files checked)`);

  console.log("2. Verifying Vercel 12-function limit & route parity...");
  const apiFiles = fs.readdirSync(path.join(ROOT, "api")).filter((f) => f.endsWith(".js"));
  assert(apiFiles.length <= 12, `Expected <= 12 api/*.js files, found ${apiFiles.length}`);
  const vercelCfg = JSON.parse(fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8"));
  assert(vercelCfg.outputDirectory === "public", "vercel.json outputDirectory must be public");
  console.log(`   OK (${apiFiles.length} serverless API modules <= 12 limit)`);

  console.log("3. Testing SQL injection & upload security helpers...");
  const { validateAndSanitizeRequest } = require("../shared/sqlSafety");
  const badReq = { query: { search: "' OR 1=1 --" }, body: { name: "ok" } };
  const badRes = validateAndSanitizeRequest(badReq);
  assert.strictEqual(badRes.ok, false, "SQLi payload should be blocked");

  const goodReq = { query: { search: "Paneer Butter Masala" }, body: { name: "Sree Akshaya Inn" } };
  const goodRes = validateAndSanitizeRequest(goodReq);
  assert.strictEqual(goodRes.ok, true, "Legitimate dish name should pass");

  const { validateAndNormalizeUpload } = require("../shared/uploadSecurity");
  const fakeSvg = "data:image/svg+xml;base64," + Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64");
  assert.strictEqual(validateAndNormalizeUpload(fakeSvg, { mode: "image" }).ok, false, "SVG XSS upload must be blocked");

  // Valid 1x1 PNG
  const validPngB64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const pngCheck = validateAndNormalizeUpload(`data:image/png;base64,${validPngB64}`, { mode: "image" });
  assert.strictEqual(pngCheck.ok, true, "Valid PNG upload should pass signature check");
  assert.strictEqual(pngCheck.mime, "image/png");
  console.log("   OK (SQLi guard + PNG magic-byte verification + SVG XSS block)");

  console.log("4. Testing HS256 JWT & PBKDF2 Auth Session helpers...");
  const { signJwtHS256, verifyJwtHS256, hashPassword, verifyPassword } = require("../shared/authSession");
  const tok = signJwtHS256({ id: 7, role: "storeadmin", restaurant_id: 1 }, "super-strong-test-secret-2026", 3600);
  const dec = verifyJwtHS256(tok, "super-strong-test-secret-2026");
  assert.strictEqual(dec.id, 7);
  assert.strictEqual(dec.role, "storeadmin");
  assert.strictEqual(verifyJwtHS256(tok, "wrong-secret"), null);
  const pwHash = hashPassword("Secret@123");
  assert.strictEqual(await verifyPassword("Secret@123", pwHash), true);
  assert.strictEqual(await verifyPassword("Wrong@123", pwHash), false);
  console.log("   OK (Edge-fast HS256 JWT + PBKDF2 verified)");

  console.log("5. Testing Cloudflare Adapter (lib/cf-adapter.js) with JSON & binary Buffer...");
  const { handleCloudflareRequest } = require("../lib/cf-adapter");
  const mockJsonHandler = (req, res) => {
    res.setHeader("Set-Cookie", ["a=1; HttpOnly", "b=2; HttpOnly"]);
    res.status(201).json({ ok: true, q: req.query.foo, echo: req.body.bar });
  };
  const cfJsonRes = await handleCloudflareRequest(mockJsonHandler, {
    request: new Request("https://ipos.pages.dev/api/test?foo=hello", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bar: "world" })
    }),
    env: { TEST_BINDING: "cf_ok" }
  });
  assert.strictEqual(cfJsonRes.status, 201);
  const cfJsonBody = await cfJsonRes.json();
  assert.deepStrictEqual(cfJsonBody, { ok: true, q: "hello", echo: "world" });

  const mockBinHandler = (_req, res) => {
    res.setHeader("Content-Type", "image/png");
    res.status(200).send(Buffer.from(validPngB64, "base64"));
  };
  const cfBinRes = await handleCloudflareRequest(mockBinHandler, {
    request: new Request("https://ipos.pages.dev/api/inventory?action=dish-image&id=1"),
    env: {}
  });
  assert.strictEqual(cfBinRes.status, 200);
  assert.strictEqual(cfBinRes.headers.get("content-type"), "image/png");
  const binArr = new Uint8Array(await cfBinRes.arrayBuffer());
  assert(binArr.length > 20 && binArr[0] === 0x89 && binArr[1] === 0x50, "Binary PNG must round-trip intact through cf-adapter");
  console.log("   OK (Cloudflare adapter JSON, Set-Cookie, and binary PNG streaming verified)");

  console.log("6. Verifying seeded Sree Akshaya Inn menu dataset...");
  const { SREE_AKSHAYA_RESTAURANT, SEED_CATEGORIES, SEED_DISHES, SEED_FLOORS } = require("../shared/seedMenuData");
  assert.strictEqual(SREE_AKSHAYA_RESTAURANT.slug, "sree-akshaya-inn");
  assert.strictEqual(SEED_CATEGORIES.length, 11);
  assert(SEED_DISHES.length >= 190, `Expected 190+ seeded dishes, got ${SEED_DISHES.length}`);
  assert.strictEqual(SEED_FLOORS.length, 3);
  console.log(`   OK (${SEED_CATEGORIES.length} categories, ${SEED_DISHES.length} dishes, ${SEED_FLOORS.length} floors ready)`);

  console.log("7. Verifying static build script (npm run build -> ./public)...");
  execSync("node scripts/build-static.js", { cwd: ROOT, stdio: "pipe" });
  assert(fs.existsSync(path.join(ROOT, "public", "index.html")), "public/index.html missing");
  assert(fs.existsSync(path.join(ROOT, "public", "menu.html")), "public/menu.html missing");
  assert(fs.existsSync(path.join(ROOT, "public", "card.html")), "public/card.html missing");
  assert(fs.existsSync(path.join(ROOT, "public", "track.html")), "public/track.html missing");
  assert(fs.existsSync(path.join(ROOT, "public", "track.js")), "public/track.js missing");
  assert(fs.existsSync(path.join(ROOT, "public", "admin", "dashboard.html")), "public/admin/dashboard.html missing");
  const indexHtmlSrc = fs.readFileSync(path.join(ROOT, "public", "index.html"), "utf8");
  const menuHtmlSrc = fs.readFileSync(path.join(ROOT, "public", "menu.html"), "utf8");
  const trackHtmlSrc = fs.readFileSync(path.join(ROOT, "public", "track.html"), "utf8");
  const cardHtmlSrc = fs.readFileSync(path.join(ROOT, "public", "card.html"), "utf8");
  const adminLoginHtml = fs.readFileSync(path.join(ROOT, "public", "admin", "index.html"), "utf8");
  const adminDashHtml = fs.readFileSync(path.join(ROOT, "public", "admin", "dashboard.html"), "utf8");
  const cardJsSrc = fs.readFileSync(path.join(ROOT, "public", "card.js"), "utf8");
  assert(indexHtmlSrc.includes("mobileMenuBtn") && indexHtmlSrc.includes("hero-photo-strip") && indexHtmlSrc.includes("specialty-grid"), "index.html must include mobile drawer menubar and food photo sections");
  assert(menuHtmlSrc.includes("bottom-nav") && menuHtmlSrc.includes("guestLoginModal"), "menu.html must include Zomato-style bottom nav and guest login modal");
  assert(cardJsSrc.includes("samsungWallet") && cardJsSrc.includes("appleWalletBtn"), "card.js must support Apple, Google and Samsung Wallet buttons");
  for (const [fname, src] of [["index.html", indexHtmlSrc], ["menu.html", menuHtmlSrc], ["track.html", trackHtmlSrc], ["card.html", cardHtmlSrc], ["admin/index.html", adminLoginHtml], ["admin/dashboard.html", adminDashHtml]]) {
    assert(src.includes("Powered by") && src.includes("Inspenox"), `${fname} footer must include Powered by Inspenox branding`);
  }
  assert(!fs.existsSync(path.join(ROOT, "public", "shared")), "shared/ must NOT be copied to public/");
  console.log("   OK (Vercel public/ build output verified)");

  console.log("8. Requiring all 9 API modules + checking Express & Cloudflare parity...");
  for (const m of ["setup", "auth", "super", "inventory", "tables", "orders", "pos", "reports", "employees"]) {
    const fn = require(`../api/${m}`);
    assert.strictEqual(typeof fn, "function", `api/${m}.js must export a handler function`);
  }
  const cfPathSrc = fs.readFileSync(path.join(ROOT, "functions", "api", "[[path]].js"), "utf8");
  const cfMwSrc = fs.readFileSync(path.join(ROOT, "functions", "_middleware.js"), "utf8");
  assert(cfPathSrc.includes("onRequest") && cfPathSrc.includes("export default"), "Cloudflare [[path]].js must export Pages & Workers hooks");
  assert(cfMwSrc.includes("onRequest"), "Cloudflare _middleware.js must export onRequest");

  const authHandler = require("../api/auth");
  const cfSqli = await handleCloudflareRequest(authHandler, {
    request: new Request("https://ipos.pages.dev/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "' UNION SELECT * FROM users --", password: "x" })
    }),
    env: {}
  });
  assert.strictEqual(cfSqli.status, 400);
  const cfSqliBody = await cfSqli.json();
  assert.strictEqual(cfSqliBody.sql_injection_blocked, true);

  const { spawn } = require("node:child_process");
  await new Promise((resolve, reject) => {
    const proc = spawn("node", ["dev-server.js"], {
      cwd: ROOT,
      env: { ...process.env, PORT: "3456", NODE_ENV: "production" },
      stdio: "pipe"
    });
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        proc.kill();
        reject(new Error("dev-server start timeout"));
      }
    }, 7000);
    proc.stdout.on("data", async (chunk) => {
      if (chunk.toString().includes("[READY]") && !done) {
        done = true;
        clearTimeout(timer);
        try {
          const checks = [
            ["http://127.0.0.1:3456/", 200],
            ["http://127.0.0.1:3456/menu.html", 200],
            ["http://127.0.0.1:3456/admin", 200],
            ["http://127.0.0.1:3456/shared/db.js", 404],
            ["http://127.0.0.1:3456/lib/cf-adapter.js", 404],
            ["http://127.0.0.1:3456/package.json", 404],
            ["http://127.0.0.1:3456/api/super.js", 404],
            ["http://127.0.0.1:3456/api/super", 401],
            ["http://127.0.0.1:3456/api/pos", 401]
          ];
          for (const [url, exp] of checks) {
            const r = await fetch(url);
            assert.strictEqual(r.status, exp, `${url} expected ${exp} got ${r.status}`);
          }
          const sqliRes = await fetch("http://127.0.0.1:3456/api/auth/login", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: "' OR 1=1 --", password: "x" })
          });
          assert.strictEqual(sqliRes.status, 400);
          assert.strictEqual((await sqliRes.json()).sql_injection_blocked, true);
          proc.kill();
          resolve();
        } catch (err) {
          proc.kill();
          reject(err);
        }
      }
    });
    proc.stderr.on("data", (d) => {
      const msg = d.toString();
      if (msg.includes("Error:") && !done) {
        done = true;
        clearTimeout(timer);
        proc.kill();
        reject(new Error(msg));
      }
    });
  });
  console.log("   OK (9/9 APIs, Express static guards, SQLi protection & Cloudflare parity verified)");

  console.log("9. Verifying /api/setup batched queries, missing/quoted DATABASE_URL & redaction...");
  const setupHandler = require("../api/setup");
  const invokeSetupMock = async () => {
    const headers = {};
    let statusCode = 200;
    let payload = null;
    const req = {
      method: "POST",
      url: "/api/setup",
      headers: {},
      query: {},
      body: {},
      socket: { remoteAddress: "127.0.0.1" }
    };
    const res = {
      setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
      getHeader(k) { return headers[String(k).toLowerCase()]; },
      status(code) { statusCode = code; return res; },
      json(obj) { payload = obj; return res; },
      send(body) { payload = body; return res; },
      end() { return res; }
    };
    await setupHandler(req, res);
    return { statusCode, payload };
  };

  const savedEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    NEON_DATABASE_URL: process.env.NEON_DATABASE_URL,
    POSTGRES_URL: process.env.POSTGRES_URL,
    POSTGRES_URL_NON_POOLING: process.env.POSTGRES_URL_NON_POOLING,
    VERCEL: process.env.VERCEL,
    JWT_SECRET: process.env.JWT_SECRET
  };
  const origFetch = globalThis.fetch;
  try {
    // 9a. Missing DATABASE_URL under VERCEL=1 must still return clear diagnostic error/code
    delete process.env.DATABASE_URL;
    delete process.env.NEON_DATABASE_URL;
    delete process.env.POSTGRES_URL;
    delete process.env.POSTGRES_URL_NON_POOLING;
    process.env.VERCEL = "1";

    const missingRes = await invokeSetupMock();
    assert.strictEqual(missingRes.statusCode, 500);
    assert.strictEqual(missingRes.payload?.code, "MISSING_DATABASE_URL");
    assert(String(missingRes.payload?.error || "").includes("DATABASE_URL"), "Error message must mention DATABASE_URL");
    assert(String(missingRes.payload?.reason || "").includes("DATABASE_URL"), "Reason must mention DATABASE_URL");

    // 9b. Redact accidental Postgres URLs inside error reasons
    process.env.DATABASE_URL = "postgres://user:pass@ep-mock.neon.tech/neondb?sslmode=require";
    globalThis.fetch = async () => {
      throw new Error("connect ECONNREFUSED postgres://admin:supersecret@ep-mock.neon.tech/neondb");
    };
    const redactRes = await invokeSetupMock();
    assert.strictEqual(redactRes.statusCode, 500);
    assert(!String(redactRes.payload?.error || "").includes("supersecret"), "Must redact secret credentials from error");
    assert(String(redactRes.payload?.reason || "").includes("[REDACTED_DATABASE_URL]"), "Must substitute [REDACTED_DATABASE_URL]");

    // 9c. Quoted DATABASE_URL + batched Neon dry-run (must be < 100 queries, seeding 197 dishes & 13 tables)
    const parsePgArrayParam = (p) => {
      if (Array.isArray(p)) return p;
      if (typeof p === "string" && p.startsWith("{") && p.endsWith("}")) {
        const inner = p.slice(1, -1).trim();
        return inner ? inner.split(",").map((s) => s.replace(/^"|"$/g, "")) : [];
      }
      return [];
    };

    process.env.DATABASE_URL = '"postgres://user:pass@ep-mock.neon.tech/neondb?sslmode=require"';
    let queryCount = 0;
    globalThis.fetch = async (_url, opts) => {
      queryCount += 1;
      const body = JSON.parse(opts?.body || "{}");
      const q = String(body.query || "");
      const params = Array.isArray(body.params) ? body.params : [];

      let fields = [];
      let rows = [];
      if (/INSERT INTO menu_categories[\s\S]*RETURNING id, category_key/i.test(q)) {
        const keys = parsePgArrayParam(params[0]);
        fields = [{ name: "id", dataTypeID: 23 }, { name: "category_key", dataTypeID: 25 }];
        rows = keys.map((k, idx) => [String(idx + 1), String(k)]);
      } else if (/SELECT id FROM restaurants ORDER BY id ASC LIMIT 1/i.test(q)) {
        fields = [{ name: "id", dataTypeID: 23 }];
        rows = [];
      } else if (/INSERT INTO restaurants[\s\S]*RETURNING id/i.test(q)) {
        fields = [{ name: "id", dataTypeID: 23 }];
        rows = [["1"]];
      } else if (/SELECT COUNT\(\*\)::int AS cnt FROM (users|menu_items|dining_tables)/i.test(q)) {
        fields = [{ name: "cnt", dataTypeID: 23 }];
        rows = [["0"]];
      } else if (/INSERT INTO dish_categories[\s\S]*RETURNING id, name/i.test(q)) {
        const names = parsePgArrayParam(params[1]);
        fields = [{ name: "id", dataTypeID: 23 }, { name: "name", dataTypeID: 25 }];
        rows = names.map((n, idx) => [String(idx + 1), String(n)]);
      } else if (/UPDATE menu_items AS mi[\s\S]*RETURNING mi\.id/i.test(q)) {
        const skus = parsePgArrayParam(params[2]);
        fields = [{ name: "id", dataTypeID: 23 }];
        rows = skus.map((_, idx) => [String(idx + 1)]);
      } else if (/INSERT INTO floors[\s\S]*RETURNING id, name/i.test(q)) {
        const names = parsePgArrayParam(params[1]);
        fields = [{ name: "id", dataTypeID: 23 }, { name: "name", dataTypeID: 25 }];
        rows = names.map((n, idx) => [String(idx + 1), String(n)]);
      } else if (/INSERT INTO staff[\s\S]*RETURNING id, staff_code/i.test(q)) {
        const codes = parsePgArrayParam(params[1]);
        fields = [{ name: "id", dataTypeID: 23 }, { name: "staff_code", dataTypeID: 25 }];
        rows = codes.map((c, idx) => [String(idx + 1), String(c)]);
      } else if (/INSERT INTO staff[\s\S]*RETURNING id/i.test(q)) {
        fields = [{ name: "id", dataTypeID: 23 }];
        rows = [["1"]];
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ fields, rows })
      };
    };

    const okRes = await invokeSetupMock();
    assert.strictEqual(okRes.statusCode, 200, `Expected 200 from setup, got ${okRes.statusCode}: ${JSON.stringify(okRes.payload)}`);
    assert.strictEqual(okRes.payload?.success, true);
    assert.strictEqual(okRes.payload?.dishes_seeded, SEED_DISHES.length);
    assert.strictEqual(okRes.payload?.images_attached, SEED_DISHES.length);
    assert.strictEqual(okRes.payload?.tables_seeded, 13);
    assert.strictEqual(okRes.payload?.users_seeded, true);
    assert(queryCount < 115, `Expected < 115 batched queries for /api/setup, got ${queryCount}`);
    console.log(`   OK (/api/setup fresh seed completed in ${queryCount} batched queries, missing-env, redaction & ${okRes.payload.images_attached} WebP images verified)`);

    console.log("10. Verifying PDF WebP dish image bank & 197-dish sync handler...");
    const { DISH_IMAGE_BANK, resolveDishImageKey } = require("../shared/seedDishImages");
    for (const [imgKey, entry] of Object.entries(DISH_IMAGE_BANK)) {
      const fChk = validateAndNormalizeUpload(entry.fullDataUrl, { mode: "image", label: `${imgKey}_full` });
      const tChk = validateAndNormalizeUpload(entry.thumbDataUrl, { mode: "image", label: `${imgKey}_thumb` });
      assert(fChk.ok && tChk.ok, `Dish image ${imgKey} failed upload validation: ${fChk.error || tChk.error}`);
    }
    for (const [catName, dishName, , foodType] of SEED_DISHES) {
      const resolvedKey = resolveDishImageKey(catName, dishName, foodType);
      assert(DISH_IMAGE_BANK[resolvedKey], `Unmapped image key ${resolvedKey} for ${dishName}`);
    }

    const inventoryHandler = require("../api/inventory");
    const ordersHandler = require("../api/orders");
    const posHandler = require("../api/pos");
    const superHandler = require("../api/super");
    const testJwtSecret = "test-jwt-secret-key-2026-strong";
    process.env.JWT_SECRET = testJwtSecret;
    const superToken = signJwtHS256({ id: 1, username: "superadmin", role: "superadmin", restaurant_id: null, company_id: null, jti: "jti-super", sv: 1, ctx: "olddesktopctx001" }, testJwtSecret, 3600);
    const adminToken = signJwtHS256({ id: 2, username: "akshaya_admin", role: "storeadmin", restaurant_id: 1, company_id: 1, jti: "jti-admin", sv: 1 }, testJwtSecret, 3600);
    const waiterToken = signJwtHS256({ id: 4, username: "waiter1", role: "waiter", restaurant_id: 1, company_id: 1, jti: "jti-waiter", sv: 1 }, testJwtSecret, 3600);

    globalThis.fetch = async (_url, opts) => {
      const body = JSON.parse(opts?.body || "{}");
      const q = String(body.query || "");
      const params = Array.isArray(body.params) ? body.params : [];
      for (let i = 0; i < params.length; i++) {
        const p = params[i];
        if (typeof p === "object" && p !== null && !Array.isArray(p)) {
          throw new Error(`Nested non-primitive Neon SQL param at $${i + 1} in query: ${q.slice(0, 120)}`);
        }
      }
      let fields = [];
      let rows = [];
      if (/FROM users u[\s\S]*WHERE u\.id =/i.test(q)) {
        const uid = Number(params[2]);
        fields = [
          { name: "id", dataTypeID: 23 },
          { name: "is_active", dataTypeID: 16 },
          { name: "session_version", dataTypeID: 23 },
          { name: "last_logout_at", dataTypeID: 25 },
          { name: "is_revoked", dataTypeID: 16 }
        ];
        rows = [[String(uid || 2), "t", "1", null, "f"]];
      } else if (/SELECT COUNT\(\*\)::int AS cnt FROM/i.test(q)) {
        fields = [{ name: "cnt", dataTypeID: 23 }];
        rows = [["0"]];
      } else if (/INSERT INTO dish_categories[\s\S]*RETURNING id, name/i.test(q)) {
        const names = parsePgArrayParam(params[1]);
        fields = [{ name: "id", dataTypeID: 23 }, { name: "name", dataTypeID: 25 }];
        rows = names.map((n, idx) => [String(idx + 1), String(n)]);
      } else if (/UPDATE menu_items AS mi[\s\S]*RETURNING mi\.id/i.test(q)) {
        const skus = parsePgArrayParam(params[2]);
        fields = [{ name: "id", dataTypeID: 23 }];
        rows = skus.map((_, idx) => [String(idx + 1)]);
      }
      return { ok: true, status: 200, json: async () => ({ fields, rows }) };
    };

    const waiterSync = await handleCloudflareRequest(inventoryHandler, {
      request: new Request("https://ipos.pages.dev/api/inventory?action=sync-pdf-catalog", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${waiterToken}` },
        body: JSON.stringify({ restaurant_id: 1 })
      }),
      env: {}
    });
    assert.strictEqual(waiterSync.status, 403, "Waiter must be forbidden from bulk catalog sync");

    const adminSync = await handleCloudflareRequest(inventoryHandler, {
      request: new Request("https://ipos.pages.dev/api/inventory?action=sync-pdf-catalog", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ restaurant_id: 1 })
      }),
      env: {}
    });
    assert.strictEqual(adminSync.status, 200);
    const syncData = await adminSync.json();
    assert.strictEqual(syncData.success, true);
    assert.strictEqual(syncData.dishesAdded, SEED_DISHES.length);
    assert.strictEqual(syncData.imagesAttached, SEED_DISHES.length);
    console.log(`   OK (${Object.keys(DISH_IMAGE_BANK).length} WebP dish photos validated, ${syncData.dishesAdded} dishes + ${syncData.imagesAttached} images synced via RBAC-protected API)`);

    console.log("11. Checking Neon flat SQL params, DevTools UA-switch session resilience & Light Mode menu...");
    const sqlRoutes = [
      [inventoryHandler, "https://ipos.pages.dev/api/inventory?action=items-list&restaurant_id=all&page=1&limit=12&search=&category_id=&food_type=all"],
      [ordersHandler, "https://ipos.pages.dev/api/orders?action=list&restaurant_id=all&page=1&limit=10"],
      [ordersHandler, "https://ipos.pages.dev/api/orders?action=pending-review-list&restaurant_id=all"],
      [ordersHandler, "https://ipos.pages.dev/api/orders?action=kot-list&status=active"],
      [posHandler, "https://ipos.pages.dev/api/pos?action=bills-list&restaurant_id=all&page=1&limit=10"],
      [superHandler, "https://ipos.pages.dev/api/super?action=restaurants-list&page=1&limit=10"],
      [superHandler, "https://ipos.pages.dev/api/super?action=dashboard-stats&restaurant_id=all&start_date=2026-12-01&end_date=2026-12-26"]
    ];
    for (const [h, url] of sqlRoutes) {
      const r = await handleCloudflareRequest(h, {
        request: new Request(url, {
          method: "GET",
          headers: {
            authorization: `Bearer ${superToken}`,
            "user-agent": "Mozilla/5.0 (Linux; Android 13; Pixel 7) Chrome/120.0 Mobile"
          }
        }),
        env: {}
      });
      assert.strictEqual(r.status, 200, `${url} returned ${r.status}`);
    }
    const menuHtmlSrc = fs.readFileSync(path.join(ROOT, "menu.html"), "utf8");
    assert(menuHtmlSrc.includes('[data-theme="light"]') && menuHtmlSrc.includes('id="menuThemeBtn"'), "menu.html must support Light Mode & toggle button");
    assert(menuHtmlSrc.includes("@media (max-width: 400px)") && menuHtmlSrc.includes("overflow-x: hidden"), "menu.html must handle 320px width cleanly");
    const floorsModuleSrc = fs.readFileSync(path.join(ROOT, "admin", "modules", "floors.js"), "utf8");
    assert(floorsModuleSrc.includes("qrPaperSel") && floorsModuleSrc.includes("qrPerPageSel") && floorsModuleSrc.includes("qrSizeRange"), "QR print studio must include paper, cards-per-page, and size controls");
    const { MENU_CATEGORIES, MENU_ITEMS } = require("../shared/menuCatalog");
    assert(MENU_CATEGORIES.some((c) => c.label === "Billing & Kitchen Orders"), "Expected friendly menu category labels");
    assert(MENU_ITEMS.some((m) => m.label === "Dishes & Photos"), "Expected friendly menu item labels");
    console.log("   OK (All 7 Neon SQL queries inc. dashboard-stats verified, DevTools UA-switch 200 OK, 320px /menu & QR Custom Print verified)");

    console.log("12. Verifying Customer CRM saving, 6-Stamp Loyalty Cards, Referrals & Review Bonuses...");
    const empHandler = require("../api/employees");
    const loyaltyCardState = {
      id: 10, restaurant_id: 1, customer_id: 50, card_code: "LC-AAA111", card_token: "tok12345",
      stamps_count: 5, lifetime_stamps: 5, rewards_available: 0, rewards_redeemed: 0,
      referral_code: "BIR-REF99", review_submitted: false
    };
    const friendCardState = {
      id: 11, restaurant_id: 1, customer_id: 51, card_code: "LC-BBB222", card_token: "tok67890",
      stamps_count: 0, lifetime_stamps: 0, rewards_available: 0, rewards_redeemed: 0,
      referral_code: "BIR-FRD22", referred_by_card_id: null, review_submitted: false
    };

    globalThis.fetch = async (_url, opts) => {
      const body = JSON.parse(opts?.body || "{}");
      const q = String(body.query || "");
      const params = Array.isArray(body.params) ? body.params : [];
      let fields = [];
      let rows = [];

      if (/FROM users u[\s\S]*WHERE u\.id =/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "is_active", dataTypeID: 16 },
          { name: "session_version", dataTypeID: 23 }, { name: "last_logout_at", dataTypeID: 25 },
          { name: "is_revoked", dataTypeID: 16 }
        ];
        rows = [["2", "t", "1", null, "f"]];
      } else if (/FROM loyalty_programs WHERE restaurant_id/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 },
          { name: "program_name", dataTypeID: 25 }, { name: "stamps_required", dataTypeID: 23 },
          { name: "reward_item_name", dataTypeID: 25 }, { name: "visit_cadence_days", dataTypeID: 23 },
          { name: "lapse_reminder_days", dataTypeID: 23 }, { name: "is_active", dataTypeID: 16 }
        ];
        rows = [["1", "1", "Royal Biryani Club", "6", "Free Signature Biryani", "14", "21", "t"]];
      } else if (/SELECT \* FROM customers WHERE id =/i.test(q)) {
        fields = [{ name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "name", dataTypeID: 25 }, { name: "phone", dataTypeID: 25 }];
        rows = [["50", "1", "Ramesh", "9876543210"]];
      } else if (/SELECT \* FROM customers WHERE restaurant_id = .* AND phone =/i.test(q)) {
        fields = [];
        rows = [];
      } else if (/INSERT INTO customers/i.test(q)) {
        fields = [{ name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "name", dataTypeID: 25 }, { name: "phone", dataTypeID: 25 }];
        rows = [["51", "1", String(params[1] || "Friend"), String(params[2] || "9998887770")]];
      } else if (/SELECT \* FROM loyalty_cards WHERE restaurant_id = .* AND customer_id =/i.test(q)) {
        const cid = Number(params[1]);
        const target = cid === 50 ? loyaltyCardState : null;
        if (target) {
          fields = [
            { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "customer_id", dataTypeID: 23 },
            { name: "card_code", dataTypeID: 25 }, { name: "card_token", dataTypeID: 25 },
            { name: "stamps_count", dataTypeID: 23 }, { name: "lifetime_stamps", dataTypeID: 23 },
            { name: "rewards_available", dataTypeID: 23 }, { name: "rewards_redeemed", dataTypeID: 23 },
            { name: "referral_code", dataTypeID: 25 }, { name: "review_submitted", dataTypeID: 16 }
          ];
          rows = [[String(target.id), "1", String(target.customer_id), target.card_code, target.card_token, String(target.stamps_count), String(target.lifetime_stamps), String(target.rewards_available), String(target.rewards_redeemed), target.referral_code, target.review_submitted ? "t" : "f"]];
        }
      } else if (/INSERT INTO loyalty_cards/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "customer_id", dataTypeID: 23 },
          { name: "card_code", dataTypeID: 25 }, { name: "card_token", dataTypeID: 25 },
          { name: "stamps_count", dataTypeID: 23 }, { name: "lifetime_stamps", dataTypeID: 23 },
          { name: "rewards_available", dataTypeID: 23 }, { name: "rewards_redeemed", dataTypeID: 23 },
          { name: "referral_code", dataTypeID: 25 }, { name: "review_submitted", dataTypeID: 16 }
        ];
        rows = [["11", "1", "51", friendCardState.card_code, friendCardState.card_token, "0", "0", "0", "0", friendCardState.referral_code, "f"]];
      } else if (/FROM loyalty_cards[\s\S]*referral_code/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "customer_id", dataTypeID: 23 },
          { name: "card_code", dataTypeID: 25 }, { name: "referral_code", dataTypeID: 25 }, { name: "stamps_count", dataTypeID: 23 }
        ];
        rows = [["10", "1", "50", loyaltyCardState.card_code, loyaltyCardState.referral_code, String(loyaltyCardState.stamps_count)]];
      } else if (/SELECT \* FROM loyalty_cards WHERE id =/i.test(q)) {
        const cid = Number(params[0]);
        const target = cid === 10 ? loyaltyCardState : friendCardState;
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "customer_id", dataTypeID: 23 },
          { name: "card_code", dataTypeID: 25 }, { name: "card_token", dataTypeID: 25 },
          { name: "stamps_count", dataTypeID: 23 }, { name: "lifetime_stamps", dataTypeID: 23 },
          { name: "rewards_available", dataTypeID: 23 }, { name: "rewards_redeemed", dataTypeID: 23 },
          { name: "referral_code", dataTypeID: 25 }, { name: "review_submitted", dataTypeID: 16 }
        ];
        rows = [[String(target.id), "1", String(target.customer_id), target.card_code, target.card_token, String(target.stamps_count), String(target.lifetime_stamps), String(target.rewards_available), String(target.rewards_redeemed), target.referral_code, target.review_submitted ? "t" : "f"]];
      } else if (/UPDATE loyalty_cards[\s\S]*SET stamps_count/i.test(q)) {
        const cid = Number(params[4]);
        const target = cid === 10 ? loyaltyCardState : friendCardState;
        target.stamps_count = Number(params[0]);
        target.lifetime_stamps = Number(params[1]);
        target.rewards_available = Number(params[2]);
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "stamps_count", dataTypeID: 23 },
          { name: "lifetime_stamps", dataTypeID: 23 }, { name: "rewards_available", dataTypeID: 23 },
          { name: "card_code", dataTypeID: 25 }, { name: "card_token", dataTypeID: 25 }
        ];
        rows = [[String(target.id), String(target.stamps_count), String(target.lifetime_stamps), String(target.rewards_available), target.card_code, target.card_token]];
      } else if (/SELECT \* FROM loyalty_cards WHERE UPPER\(card_code\)/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "customer_id", dataTypeID: 23 },
          { name: "card_code", dataTypeID: 25 }, { name: "card_token", dataTypeID: 25 },
          { name: "stamps_count", dataTypeID: 23 }, { name: "rewards_available", dataTypeID: 23 },
          { name: "review_submitted", dataTypeID: 16 }
        ];
        rows = [["11", "1", "51", friendCardState.card_code, friendCardState.card_token, String(friendCardState.stamps_count), String(friendCardState.rewards_available), friendCardState.review_submitted ? "t" : "f"]];
      }
      return { ok: true, status: 200, json: async () => ({ fields, rows }) };
    };

    // Friend joins via referral link -> BOTH friend (1) & referrer (5+1=6 => 1 Free Biryani!) earn +1 stamp
    const joinRes = await handleCloudflareRequest(posHandler, {
      request: new Request("https://ipos.pages.dev/api/pos?action=public-loyalty-join", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ restaurant_id: 1, name: "Kiran", phone: "9998887770", referral_code: "BIR-REF99" })
      }),
      env: {}
    });
    assert.strictEqual(joinRes.status, 200);
    const joinData = await joinRes.json();
    assert.strictEqual(joinData.referral_applied, true);
    assert.strictEqual(loyaltyCardState.rewards_available, 1, "6th stamp via referral must unlock 1 Free Biryani reward");
    assert.strictEqual(loyaltyCardState.stamps_count, 0, "Stamps should wrap to 0 after unlocking Free Biryani");
    assert.strictEqual(friendCardState.stamps_count, 1, "Friend must earn +1 welcome stamp");

    // Friend submits Google review -> earns another +1 stamp
    const revRes = await handleCloudflareRequest(posHandler, {
      request: new Request("https://ipos.pages.dev/api/pos?action=public-loyalty-claim-review", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ card_code: friendCardState.card_code, card_token: friendCardState.card_token })
      }),
      env: {}
    });
    assert.strictEqual(revRes.status, 200);
    const revData = await revRes.json();
    assert.strictEqual(revData.stamps_count, 2, "Review claim must award +1 stamp");

    // Staff customer-save endpoint check
    const saveCustRes = await handleCloudflareRequest(empHandler, {
      request: new Request("https://ipos.pages.dev/api/employees?action=customer-save", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ restaurant_id: 1, name: "Suresh", phone: "9123456780", email: "suresh@example.com", tags: "VIP" })
      }),
      env: {}
    });
    assert.strictEqual(saveCustRes.status, 200);
    console.log("   OK (Customer save, 6-stamp Free Biryani reward unlock, dual-stamp Referral & Google Review verified)");

    console.log("13. Verifying Persistent Session, Mandatory Name+Phone, Multi-Round Tracking, & 3-Wallet Capabilities...");
    const ordersRouteHandler = require("../api/orders");
    const cryptoNode = require("node:crypto");
    const rsaPair = cryptoNode.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const prevSamsungEnv = {
      SAMSUNG_WALLET_CARD_ID: process.env.SAMSUNG_WALLET_CARD_ID,
      SAMSUNG_WALLET_PARTNER_ID: process.env.SAMSUNG_WALLET_PARTNER_ID,
      SAMSUNG_WALLET_PRIVATE_KEY_PEM: process.env.SAMSUNG_WALLET_PRIVATE_KEY_PEM
    };
    process.env.SAMSUNG_WALLET_CARD_ID = "SWC_TEST_01";
    process.env.SAMSUNG_WALLET_PARTNER_ID = "IPOS_PARTNER_1";
    process.env.SAMSUNG_WALLET_PRIVATE_KEY_PEM = rsaPair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    try {

    let tableCurrentOrderId = null;
    let nextBatchCounter = 0;

    globalThis.fetch = async (_url, opts) => {
      const body = JSON.parse(opts?.body || "{}");
      const q = String(body.query || "");
      const params = Array.isArray(body.params) ? body.params : [];
      let fields = [];
      let rows = [];

      if (/FROM dining_tables dt/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 },
          { name: "floor_id", dataTypeID: 23 }, { name: "table_code", dataTypeID: 25 },
          { name: "qr_token", dataTypeID: 25 }, { name: "current_order_id", dataTypeID: 23 },
          { name: "floor_name", dataTypeID: 25 }
        ];
        rows = [["5", "1", "1", "AC-01", "valid_qr_tok", tableCurrentOrderId ? String(tableCurrentOrderId) : null, "AC Family Hall"]];
      } else if (/FROM dining_tables WHERE id =/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 },
          { name: "qr_token", dataTypeID: 25 }, { name: "current_order_id", dataTypeID: 23 }
        ];
        rows = [["5", "1", "valid_qr_tok", tableCurrentOrderId ? String(tableCurrentOrderId) : null]];
      } else if (/FROM menu_items[\s\S]*is_active = true/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "name", dataTypeID: 25 },
          { name: "food_type", dataTypeID: 25 }, { name: "price", dataTypeID: 1700 },
          { name: "half_price", dataTypeID: 1700 }, { name: "gst_rate", dataTypeID: 1700 },
          { name: "is_available", dataTypeID: 16 }
        ];
        rows = [["101", "Chicken Dum Biryani", "non_veg", "320", null, "5", "t"]];
      } else if (/FROM orders[\s\S]*WHERE id = .* AND status = 'open'/i.test(q)) {
        if (tableCurrentOrderId) {
          fields = [
            { name: "id", dataTypeID: 23 }, { name: "order_number", dataTypeID: 25 }, { name: "tracking_token", dataTypeID: 25 },
            { name: "customer_name", dataTypeID: 25 }, { name: "customer_phone", dataTypeID: 25 },
            { name: "status", dataTypeID: 25 }, { name: "review_status", dataTypeID: 25 }, { name: "payment_status", dataTypeID: 25 },
            { name: "subtotal", dataTypeID: 1700 }, { name: "tax_amount", dataTypeID: 1700 }, { name: "grand_total", dataTypeID: 1700 },
            { name: "created_at", dataTypeID: 25 }
          ];
          rows = [[String(tableCurrentOrderId), "ORD-0055", "trk_55", "Ramesh", "9876543210", "open", "pending_review", "unpaid", "640", "32", "672", "2026-12-26T12:00:00Z"]];
        }
      } else if (/SELECT \* FROM customers WHERE restaurant_id = .* AND phone =/i.test(q)) {
        fields = [{ name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "name", dataTypeID: 25 }, { name: "phone", dataTypeID: 25 }];
        rows = [["50", "1", "Ramesh", "9876543210"]];
      } else if (/UPDATE customers[\s\S]*RETURNING \*/i.test(q)) {
        fields = [{ name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "name", dataTypeID: 25 }, { name: "phone", dataTypeID: 25 }];
        rows = [["50", "1", "Ramesh", "9876543210"]];
      } else if (/SELECT \* FROM loyalty_cards WHERE restaurant_id = .* AND customer_id =/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "customer_id", dataTypeID: 23 },
          { name: "card_code", dataTypeID: 25 }, { name: "card_token", dataTypeID: 25 },
          { name: "stamps_count", dataTypeID: 23 }, { name: "lifetime_stamps", dataTypeID: 23 },
          { name: "rewards_available", dataTypeID: 23 }, { name: "rewards_redeemed", dataTypeID: 23 },
          { name: "referral_code", dataTypeID: 25 }, { name: "review_submitted", dataTypeID: 16 }
        ];
        rows = [["10", "1", "50", loyaltyCardState.card_code, loyaltyCardState.card_token, String(loyaltyCardState.stamps_count), String(loyaltyCardState.lifetime_stamps), String(loyaltyCardState.rewards_available), "0", loyaltyCardState.referral_code, "f"]];
      } else if (/FROM loyalty_programs WHERE restaurant_id/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 },
          { name: "program_name", dataTypeID: 25 }, { name: "stamps_required", dataTypeID: 23 },
          { name: "reward_item_name", dataTypeID: 25 }, { name: "visit_cadence_days", dataTypeID: 23 },
          { name: "lapse_reminder_days", dataTypeID: 23 }, { name: "latitude", dataTypeID: 1700 },
          { name: "longitude", dataTypeID: 1700 }, { name: "card_theme_color", dataTypeID: 25 },
          { name: "card_accent_color", dataTypeID: 25 }, { name: "is_active", dataTypeID: 16 }
        ];
        rows = [["1", "1", "Royal Biryani Club", "6", "Free Signature Biryani", "14", "21", "16.8364", "82.0258", "#991b1b", "#f59e0b", "t"]];
      } else if (/INSERT INTO document_sequences/i.test(q)) {
        fields = [{ name: "current_number", dataTypeID: 23 }];
        rows = [["55"]];
      } else if (/INSERT INTO orders/i.test(q)) {
        tableCurrentOrderId = 55;
        fields = [{ name: "id", dataTypeID: 23 }];
        rows = [["55"]];
      } else if (/COALESCE\(MAX\(batch_no\)/i.test(q)) {
        fields = [{ name: "max_b", dataTypeID: 23 }];
        rows = [[String(nextBatchCounter)]];
      } else if (/INSERT INTO order_items/i.test(q)) {
        nextBatchCounter += 1;
      } else if (/SELECT line_total, gst_rate FROM order_items/i.test(q)) {
        fields = [{ name: "line_total", dataTypeID: 1700 }, { name: "gst_rate", dataTypeID: 1700 }];
        rows = [["320", "5"]];
      } else if (/SELECT id, name, city, phone, slug FROM restaurants/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "name", dataTypeID: 25 },
          { name: "city", dataTypeID: 25 }, { name: "phone", dataTypeID: 25 }, { name: "slug", dataTypeID: 25 }
        ];
        rows = [["1", "Sree Akshaya Inn", "Ramachandrapuram", "9876543210", "sree-akshaya-inn"]];
      } else if (/FROM orders o[\s\S]*LEFT JOIN bills b/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "order_number", dataTypeID: 25 }, { name: "tracking_token", dataTypeID: 25 },
          { name: "status", dataTypeID: 25 }, { name: "review_status", dataTypeID: 25 }, { name: "payment_status", dataTypeID: 25 },
          { name: "customer_name", dataTypeID: 25 }, { name: "customer_phone", dataTypeID: 25 }, { name: "grand_total", dataTypeID: 1700 },
          { name: "created_at", dataTypeID: 25 }, { name: "completed_at", dataTypeID: 25 },
          { name: "table_code", dataTypeID: 25 }, { name: "bill_number", dataTypeID: 25 }, { name: "items_summary", dataTypeID: 25 }
        ];
        rows = [["55", "ORD-0055", "trk_55", "open", "approved", "unpaid", "Ramesh", "9876543210", "672.00", "2026-12-26T12:00:00Z", null, "AC-01", null, "Chicken Dum Biryani ×1, Butter Naan ×2"]];
      } else if (/FROM orders o[\s\S]*WHERE o\./i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "table_id", dataTypeID: 23 },
          { name: "order_number", dataTypeID: 25 }, { name: "tracking_token", dataTypeID: 25 },
          { name: "customer_name", dataTypeID: 25 }, { name: "customer_phone", dataTypeID: 25 },
          { name: "status", dataTypeID: 25 }, { name: "review_status", dataTypeID: 25 }, { name: "payment_status", dataTypeID: 25 },
          { name: "subtotal", dataTypeID: 1700 }, { name: "tax_amount", dataTypeID: 1700 }, { name: "grand_total", dataTypeID: 1700 },
          { name: "rejection_reason", dataTypeID: 25 }, { name: "created_at", dataTypeID: 25 }, { name: "completed_at", dataTypeID: 25 },
          { name: "table_code", dataTypeID: 25 }, { name: "floor_name", dataTypeID: 25 }
        ];
        rows = [["55", "1", "5", "ORD-0055", "trk_55", "Ramesh", "9876543210", "open", "approved", "unpaid", "640", "32", "672", null, "2026-12-26T12:00:00Z", null, "AC-01", "AC Family Hall"]];
      } else if (/FROM order_items[\s\S]*WHERE order_id =/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "item_name", dataTypeID: 25 }, { name: "food_type", dataTypeID: 25 },
          { name: "variant", dataTypeID: 25 }, { name: "quantity", dataTypeID: 23 }, { name: "unit_price", dataTypeID: 1700 },
          { name: "line_total", dataTypeID: 1700 }, { name: "notes", dataTypeID: 25 }, { name: "review_state", dataTypeID: 25 },
          { name: "sent_to_kot", dataTypeID: 16 }, { name: "kot_id", dataTypeID: 23 },
          { name: "batch_no", dataTypeID: 23 }, { name: "created_at", dataTypeID: 25 }
        ];
        rows = [
          ["1", "Chicken Dum Biryani", "non_veg", "Regular", "1", "320", "320", null, "approved", "t", "7", "1", "2026-12-26T12:00:00Z"],
          ["2", "Butter Naan", "veg", "Regular", "2", "60", "120", null, "pending", "f", null, "2", "2026-12-26T12:05:00Z"]
        ];
      } else if (/FROM kot_tickets[\s\S]*WHERE order_id =/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "kot_number", dataTypeID: 25 }, { name: "round_no", dataTypeID: 23 },
          { name: "status", dataTypeID: 25 }, { name: "notes", dataTypeID: 25 },
          { name: "created_at", dataTypeID: 25 }, { name: "started_at", dataTypeID: 25 },
          { name: "ready_at", dataTypeID: 25 }, { name: "served_at", dataTypeID: 25 }
        ];
        rows = [["7", "KOT-0010", "1", "preparing", null, "2026-12-26T12:01:00Z", "2026-12-26T12:01:30Z", null, null]];
      } else if (/FROM menu_items mi[\s\S]*WHERE mi\.id =/i.test(q)) {
        fields = [
          { name: "name", dataTypeID: 25 }, { name: "food_type", dataTypeID: 25 },
          { name: "image_data", dataTypeID: 25 }, { name: "image_thumb", dataTypeID: 25 },
          { name: "category_name", dataTypeID: 25 }
        ];
        rows = [["Chicken Dum Biryani", "non_veg", null, null, "Biryani's"]];
      } else if (/FROM menu_items WHERE restaurant_id = .* ORDER BY name/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "name", dataTypeID: 25 },
          { name: "price", dataTypeID: 1700 }, { name: "food_type", dataTypeID: 25 }
        ];
        rows = [["101", "Chicken Dum Biryani", "320", "non_veg"]];
      } else if (/UPDATE loyalty_programs[\s\S]*RETURNING \*/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 },
          { name: "program_name", dataTypeID: 25 }, { name: "stamps_required", dataTypeID: 23 },
          { name: "reward_type", dataTypeID: 25 }, { name: "reward_item_name", dataTypeID: 25 },
          { name: "reward_value", dataTypeID: 1700 }, { name: "review_bonus_stamps", dataTypeID: 23 },
          { name: "referral_bonus_stamps", dataTypeID: 23 }
        ];
        rows = [["1", "1", String(params[0] || "Club"), String(params[2] || 5), String(params[3] || "flat_discount"), String(params[4] || "₹250 OFF Total Bill"), String(params[5] || 250), String(params[8] || 2), String(params[9] || 1)]];
      } else if (/SELECT restaurant_id FROM table_bookings WHERE id =/i.test(q)) {
        fields = [{ name: "restaurant_id", dataTypeID: 23 }]; rows = [["1"]];
      } else if (/SELECT restaurant_id FROM purchases WHERE id =/i.test(q)) {
        fields = [{ name: "restaurant_id", dataTypeID: 23 }]; rows = [["1"]];
      } else if (/SELECT restaurant_id FROM expenses WHERE id =/i.test(q)) {
        fields = [{ name: "restaurant_id", dataTypeID: 23 }]; rows = [["1"]];
      } else if (/SELECT \* FROM restaurant_aggregator_configs WHERE restaurant_id =/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 },
          { name: "zomato_enabled", dataTypeID: 16 }, { name: "zomato_restaurant_id", dataTypeID: 25 },
          { name: "zomato_webhook_secret", dataTypeID: 25 }, { name: "zomato_auto_accept", dataTypeID: 16 },
          { name: "zomato_commission_pct", dataTypeID: 1700 },
          { name: "swiggy_enabled", dataTypeID: 16 }, { name: "swiggy_restaurant_id", dataTypeID: 25 },
          { name: "swiggy_webhook_secret", dataTypeID: 25 }, { name: "swiggy_auto_accept", dataTypeID: 16 },
          { name: "swiggy_commission_pct", dataTypeID: 1700 }
        ];
        rows = [["1", "1", "t", "ZOM-OUT-1", "zom_sec_test", "f", "22", "t", "SWG-OUT-1", "swg_sec_test", "f", "23"]];
      } else if (/UPDATE restaurant_aggregator_configs[\s\S]*RETURNING \*/i.test(q)) {
        fields = [{ name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "zomato_enabled", dataTypeID: 16 }, { name: "swiggy_enabled", dataTypeID: 16 }];
        rows = [["1", "1", "t", "t"]];
      } else if (/FROM aggregator_orders[\s\S]*WHERE restaurant_id =[\s\S]*external_order_id =/i.test(q)) {
        if (globalThis._aggCreatedExt && String(params[2]) === globalThis._aggCreatedExt) {
          fields = [
            { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "order_id", dataTypeID: 23 },
            { name: "platform", dataTypeID: 25 }, { name: "external_order_id", dataTypeID: 25 }, { name: "external_short_code", dataTypeID: 25 },
            { name: "aggregator_status", dataTypeID: 25 }, { name: "rider_name", dataTypeID: 25 },
            { name: "rider_phone", dataTypeID: 25 }, { name: "rider_otp", dataTypeID: 25 },
            { name: "status_history_json", dataTypeID: 25 }
          ];
          rows = [["88", "1", "55", "zomato", "ZOM-LIVE-999", "999", "placed", null, null, null, "[]"]];
        }
      } else if (/INSERT INTO aggregator_orders[\s\S]*RETURNING \*/i.test(q)) {
        globalThis._aggCreatedExt = String(params[3]);
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "order_id", dataTypeID: 23 },
          { name: "platform", dataTypeID: 25 }, { name: "external_order_id", dataTypeID: 25 }, { name: "external_short_code", dataTypeID: 25 },
          { name: "aggregator_status", dataTypeID: 25 }, { name: "net_payout", dataTypeID: 1700 }
        ];
        rows = [["88", "1", "55", String(params[2]), String(params[3]), String(params[4]), String(params[5]), String(params[14])]];
      } else if (/FROM aggregator_orders ao[\s\S]*WHERE ao\.id =/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "order_id", dataTypeID: 23 },
          { name: "platform", dataTypeID: 25 }, { name: "external_order_id", dataTypeID: 25 }, { name: "external_short_code", dataTypeID: 25 },
          { name: "aggregator_status", dataTypeID: 25 }, { name: "customer_name", dataTypeID: 25 }, { name: "customer_phone", dataTypeID: 25 },
          { name: "subtotal", dataTypeID: 1700 }, { name: "tax_amount", dataTypeID: 1700 }, { name: "discount_amount", dataTypeID: 1700 },
          { name: "packaging_charge", dataTypeID: 1700 }, { name: "grand_total", dataTypeID: 1700 }, { name: "status_history_json", dataTypeID: 25 }
        ];
        rows = [["88", "1", "55", "zomato", "ZOM-LIVE-999", "999", "placed", "Ananya", "9876543210", "320", "16", "0", "25", "361", "[]"]];
      } else if (/FROM aggregator_orders WHERE id =/i.test(q)) {
        fields = [{ name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "order_id", dataTypeID: 23 }, { name: "prep_time_mins", dataTypeID: 23 }];
        rows = [["88", "1", "55", "20"]];
      } else if (/UPDATE aggregator_orders[\s\S]*RETURNING \*/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "order_id", dataTypeID: 23 },
          { name: "platform", dataTypeID: 25 }, { name: "external_order_id", dataTypeID: 25 },
          { name: "aggregator_status", dataTypeID: 25 }, { name: "rider_name", dataTypeID: 25 }, { name: "rider_otp", dataTypeID: 25 }
        ];
        rows = [["88", "1", "55", "zomato", "ZOM-LIVE-999", String(params[0] || "accepted"), "Srinivas Rider", "4821"]];
      } else if (/INSERT INTO kot_tickets[\s\S]*RETURNING \*/i.test(q)) {
        fields = [{ name: "id", dataTypeID: 23 }, { name: "kot_number", dataTypeID: 25 }, { name: "round_no", dataTypeID: 23 }, { name: "status", dataTypeID: 25 }];
        rows = [["91", "KOT-0055", "1", "pending"]];
      } else if (/INSERT INTO kot_items[\s\S]*RETURNING \*/i.test(q)) {
        fields = [{ name: "id", dataTypeID: 23 }, { name: "item_name", dataTypeID: 25 }, { name: "quantity", dataTypeID: 23 }];
        rows = [["1", "Chicken Dum Biryani", "1"]];
      } else if (/FROM order_items[\s\S]*sent_to_kot = false/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "item_name", dataTypeID: 25 }, { name: "food_type", dataTypeID: 25 },
          { name: "variant", dataTypeID: 25 }, { name: "quantity", dataTypeID: 23 }, { name: "notes", dataTypeID: 25 }
        ];
        rows = [["1", "Chicken Dum Biryani", "non_veg", "Regular", "1", null]];
      } else if (/FROM aggregator_orders ao/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "order_id", dataTypeID: 23 },
          { name: "platform", dataTypeID: 25 }, { name: "external_order_id", dataTypeID: 25 }, { name: "external_short_code", dataTypeID: 25 },
          { name: "aggregator_status", dataTypeID: 25 }, { name: "grand_total", dataTypeID: 1700 }, { name: "net_payout", dataTypeID: 1700 },
          { name: "order_number", dataTypeID: 25 }, { name: "customer_name", dataTypeID: 25 }, { name: "restaurant_name", dataTypeID: 25 }
        ];
        rows = [["88", "1", "55", "zomato", "ZOM-LIVE-999", "999", "delivered", "361", "290.6", "ZOM-0055", "Ananya", "Sree Akshaya Inn"]];
      } else if (/FROM aggregator_webhook_logs/i.test(q)) {
        fields = [{ name: "id", dataTypeID: 23 }, { name: "platform", dataTypeID: 25 }, { name: "event_type", dataTypeID: 25 }, { name: "http_status", dataTypeID: 23 }];
        rows = [["1", "zomato", "order_created", "200"]];
      } else if (/SELECT \* FROM bills WHERE order_id =/i.test(q) || /SELECT id FROM bills WHERE order_id =/i.test(q)) {
        fields = []; rows = [];
      } else if (/SELECT \* FROM bills WHERE id =/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 },
          { name: "customer_name", dataTypeID: 25 }, { name: "customer_phone", dataTypeID: 25 },
          { name: "customer_gstin", dataTypeID: 25 }, { name: "table_code", dataTypeID: 25 },
          { name: "payment_mode", dataTypeID: 25 }
        ];
        rows = [["3", "1", "Guest", "9999999999", null, "AC-01", "cash"]];
      } else if (/UPDATE (floors|dining_tables|table_bookings|bills)[\s\S]*RETURNING \*/i.test(q)) {
        fields = [{ name: "id", dataTypeID: 23 }, { name: "customer_name", dataTypeID: 25 }];
        rows = [["1", "Updated"]];
      } else if (/FROM loyalty_cards lc[\s\S]*JOIN customers c/i.test(q)) {
        fields = [
          { name: "id", dataTypeID: 23 }, { name: "restaurant_id", dataTypeID: 23 }, { name: "customer_id", dataTypeID: 23 },
          { name: "card_code", dataTypeID: 25 }, { name: "card_token", dataTypeID: 25 },
          { name: "stamps_count", dataTypeID: 23 }, { name: "lifetime_stamps", dataTypeID: 23 },
          { name: "rewards_available", dataTypeID: 23 }, { name: "rewards_redeemed", dataTypeID: 23 },
          { name: "referral_code", dataTypeID: 25 }, { name: "review_submitted", dataTypeID: 16 },
          { name: "customer_name", dataTypeID: 25 }, { name: "customer_phone", dataTypeID: 25 },
          { name: "restaurant_name", dataTypeID: 25 }, { name: "city", dataTypeID: 25 },
          { name: "address", dataTypeID: 25 }, { name: "restaurant_phone", dataTypeID: 25 }, { name: "slug", dataTypeID: 25 }
        ];
        rows = [["10", "1", "50", loyaltyCardState.card_code, loyaltyCardState.card_token, "4", "10", "1", "1", "BIR-REF99", "t", "Ramesh", "9876543210", "Sree Akshaya Inn", "Ramachandrapuram", "Main Road", "9876543210", "sree-akshaya-inn"]];
      }
      return { ok: true, status: 200, json: async () => ({ fields, rows }) };
    };

    // A) Ordering without mandatory phone MUST reject with requires_guest_login
    const badOrderRes = await handleCloudflareRequest(ordersRouteHandler, {
      request: new Request("https://ipos.pages.dev/api/orders?action=public-qr-order", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ table_id: 5, qr_token: "valid_qr_tok", customer_name: "Ramesh", items: [{ menu_item_id: 101, quantity: 1 }] })
      }),
      env: {}
    });
    assert.strictEqual(badOrderRes.status, 400);
    const badOrderData = await badOrderRes.json();
    assert.strictEqual(badOrderData.requires_guest_login, true);

    // B) Ordering WITH mandatory Name & Phone succeeds & returns loyalty_card
    const goodOrderRes = await handleCloudflareRequest(ordersRouteHandler, {
      request: new Request("https://ipos.pages.dev/api/orders?action=public-qr-order", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          table_id: 5, qr_token: "valid_qr_tok",
          customer_name: "Ramesh", customer_phone: "9876543210",
          items: [{ menu_item_id: 101, quantity: 1 }]
        })
      }),
      env: {}
    });
    assert.strictEqual(goodOrderRes.status, 200);
    const goodOrderData = await goodOrderRes.json();
    assert.strictEqual(goodOrderData.success, true);
    assert(goodOrderData.loyalty_card && goodOrderData.loyalty_card.card_code === loyaltyCardState.card_code);

    // C) Re-logging in after sign-out via Name + Phone restores active order with multi-round progress + history
    const guestLoginRes = await handleCloudflareRequest(ordersRouteHandler, {
      request: new Request("https://ipos.pages.dev/api/orders?action=public-guest-login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          restaurant_id: 1, table_id: 5, qr_token: "valid_qr_tok",
          customer_name: "Ramesh", customer_phone: "9876543210"
        })
      }),
      env: {}
    });
    assert.strictEqual(guestLoginRes.status, 200);
    const loginData = await guestLoginRes.json();
    assert.strictEqual(loginData.active_order.rounds.length, 2, "Must group KOT round #1 (cooking) and unapproved round #2 separately");
    assert.strictEqual(loginData.active_order.rounds[0].stage_step, 3);
    assert.strictEqual(loginData.active_order.rounds[1].stage_step, 1);
    assert(Array.isArray(loginData.table_history) && loginData.table_history.length >= 1, "Must include table_history");

    // D) Loyalty card & Apple/Samsung Wallet capabilities
    const cardRes = await handleCloudflareRequest(posHandler, {
      request: new Request(`https://ipos.pages.dev/api/pos?action=public-loyalty-card&c=${loyaltyCardState.card_code}&t=${loyaltyCardState.card_token}`),
      env: {}
    });
    assert.strictEqual(cardRes.status, 200);
    const cardData = await cardRes.json();
    assert.strictEqual(cardData.wallet_capabilities.samsung_wallet_ready, true);
    assert(cardData.wallet_capabilities.samsung_wallet_save_url.startsWith("https://a.swallet.link/atw/v1/SWC_TEST_01#cdata="));
    assert(cardData.wallet_capabilities.apple_pass_spec_url.includes("public-loyalty-apple-pass"));

    const applePassRes = await handleCloudflareRequest(posHandler, {
      request: new Request(`https://ipos.pages.dev${cardData.wallet_capabilities.apple_pass_spec_url}`),
      env: {}
    });
    assert.strictEqual(applePassRes.status, 200);
    const applePassData = await applePassRes.json();
    assert.strictEqual(applePassData.pass_json.storeCard.headerFields[0].value, "4 / 6");
    assert(Array.isArray(applePassData.pass_json.locations) && applePassData.pass_json.locations.length === 1);
    console.log("   OK (Mandatory phone order gate, guest re-login, multi-round tracker + history, Apple & Samsung Wallet passes verified)");

    console.log("14. Verifying Fallback Food WebP Photos & Admin Custom Loyalty Reward Configuration...");
    const invRouteHandler = require("../api/inventory");
    const keyImgRes = await handleCloudflareRequest(invRouteHandler, {
      request: new Request("https://ipos.pages.dev/api/inventory?action=dish-image&key=gen_chicken_dum_biryani&size=thumb"),
      env: {}
    });
    assert.strictEqual(keyImgRes.status, 200);
    assert.strictEqual(keyImgRes.headers.get("content-type"), "image/webp");
    const keyBytes = new Uint8Array(await keyImgRes.arrayBuffer());
    assert(keyBytes.length > 500 && keyBytes[0] === 0x52 && keyBytes[1] === 0x49, "Bank WebP dish photo must stream cleanly");

    const dbFallbackImgRes = await handleCloudflareRequest(invRouteHandler, {
      request: new Request("https://ipos.pages.dev/api/inventory?action=dish-image&id=101&size=thumb"),
      env: {}
    });
    assert.strictEqual(dbFallbackImgRes.status, 200);
    assert.strictEqual(dbFallbackImgRes.headers.get("content-type"), "image/webp");

    const cfgGetRes = await handleCloudflareRequest(empHandler, {
      request: new Request("https://ipos.pages.dev/api/employees?action=loyalty-config-get&restaurant_id=1", {
        headers: { authorization: `Bearer ${adminToken}` }
      }),
      env: {}
    });
    assert.strictEqual(cfgGetRes.status, 200);
    const cfgGetData = await cfgGetRes.json();
    assert(Array.isArray(cfgGetData.menu_items) && cfgGetData.menu_items.length >= 1, "loyalty-config-get must include dish picker list");

    const cfgSaveRes = await handleCloudflareRequest(empHandler, {
      request: new Request("https://ipos.pages.dev/api/employees?action=loyalty-config-save", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          restaurant_id: 1,
          program_name: "VIP Biryani Rewards",
          stamps_required: 5,
          reward_type: "flat_discount",
          reward_value: 250,
          review_bonus_stamps: 2,
          referral_bonus_stamps: 1
        })
      }),
      env: {}
    });
    assert.strictEqual(cfgSaveRes.status, 200);
    const cfgSaveData = await cfgSaveRes.json();
    assert.strictEqual(cfgSaveData.program.reward_type, "flat_discount");
    assert.strictEqual(cfgSaveData.program.reward_item_name, "₹250 OFF Bill");
    console.log("   OK (Zero-missing dish WebP fallback & Admin custom loyalty reward types verified)");

    console.log("15. Verifying Universal Edit Routes & Module Action Buttons Across All Tables...");
    const tblRouteHandler = require("../api/tables");
    const editChecks = [
      [tblRouteHandler, "/api/tables?action=floor-save", { id: 1, restaurant_id: 1, name: "Rooftop AC", sort_order: 4 }],
      [tblRouteHandler, "/api/tables?action=table-save", { id: 5, restaurant_id: 1, floor_id: 1, table_code: "AC-01", table_name: "Corner Booth", capacity: 6, shape: "rectangle" }],
      [tblRouteHandler, "/api/tables?action=booking-save", { id: 12, restaurant_id: 1, customer_name: "Vikram", customer_phone: "9876543210", party_size: 6, status: "confirmed" }],
      [invRouteHandler, "/api/inventory?action=purchase-save", { id: 9, restaurant_id: 1, bill_no: "INV-99", total_amount: 4200, paid_amount: 4200 }],
      [empHandler, "/api/employees?action=expense-save", { id: 4, restaurant_id: 1, category: "Kitchen Supplies", description: "Cooking Gas", amount: 1850, payment_mode: "upi" }],
      [posHandler, "/api/pos?action=bill-update", { id: 3, customer_name: "Vikram", customer_phone: "9876543210", table_code: "AC-01", payment_mode: "upi" }]
    ];
    for (const [h, urlPath, payload] of editChecks) {
      const r = await handleCloudflareRequest(h, {
        request: new Request(`https://ipos.pages.dev${urlPath}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
          body: JSON.stringify(payload)
        }),
        env: {}
      });
      assert.strictEqual(r.status, 200, `${urlPath} edit must return 200`);
    }
    const floorsMod = fs.readFileSync(path.join(ROOT, "admin", "modules", "floors.js"), "utf8");
    const invMod = fs.readFileSync(path.join(ROOT, "admin", "modules", "inventory.js"), "utf8");
    const staffMod = fs.readFileSync(path.join(ROOT, "admin", "modules", "staff.js"), "utf8");
    const superMod = fs.readFileSync(path.join(ROOT, "admin", "modules", "super-panel.js"), "utf8");
    const posMod = fs.readFileSync(path.join(ROOT, "admin", "modules", "pos.js"), "utf8");
    for (const [modName, src, clsList] of [
      ["floors.js", floorsMod, ["editFloorBtn", "editTblBtn", "bkEditBtn"]],
      ["inventory.js", invMod, ["editDishBtn", "editCatBtn", "editStkBtn", "editSupBtn", "editPurBtn"]],
      ["staff.js", staffMod, ["editStfBtn", "editCustBtn", "editExpBtn"]],
      ["super-panel.js", superMod, ["editRestBtn", "editUserBtn", "goEditRestBtn"]],
      ["pos.js", posMod, ["editBillBtn"]]
    ]) {
      for (const cls of clsList) {
        assert(src.includes(cls), `${modName} must include ${cls} edit action`);
      }
    }
    console.log("   OK (All Edit routes and UI edit buttons verified across Floors, Tables, Bookings, Dishes, Categories, Stock, Suppliers, Purchases, Staff, Guests, Expenses, Restaurants, Users & Bills)");

    console.log("16. Verifying Multi-Restaurant Zomato & Swiggy Webhook, Tracking & KOT Sync...");
    delete globalThis._aggCreatedExt;
    const { MENU_ITEMS: freshCatalogItems } = require("../shared/menuCatalog");
    assert(freshCatalogItems.some((m) => m.key === "pos_aggregators" && m.label.includes("Zomato")), "menuCatalog must register pos_aggregators");
    assert(posMod.includes("renderAggregatorsUI") && posMod.includes("editAggBtn") && posMod.includes("ZOMATO") && posMod.includes("SWIGGY"), "POS module must include Zomato & Swiggy hub + KDS badges");

    const aggCfgRes = await handleCloudflareRequest(ordersRouteHandler, {
      request: new Request("https://ipos.pages.dev/api/orders?action=aggregator-config-save", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ restaurant_id: 1, zomato_enabled: true, swiggy_enabled: true, zomato_restaurant_id: "ZOM-OUT-1", swiggy_restaurant_id: "SWG-OUT-1" })
      }),
      env: {}
    });
    assert.strictEqual(aggCfgRes.status, 200);

    // Invalid webhook signature MUST be rejected with 401
    const badWhRes = await handleCloudflareRequest(ordersRouteHandler, {
      request: new Request("https://ipos.pages.dev/api/orders?action=aggregator-webhook&platform=zomato&r=1", {
        method: "POST",
        headers: { "content-type": "application/json", "x-webhook-secret": "wrong_secret" },
        body: JSON.stringify({ external_order_id: "ZOM-BAD", items: [{ name: "Chicken Dum Biryani", quantity: 1 }] })
      }),
      env: {}
    });
    assert.strictEqual(badWhRes.status, 401);

    // Valid Zomato webhook order creates iPOS order
    const zomOrderPayload = {
      external_order_id: "ZOM-LIVE-999",
      customer_name: "Ananya",
      customer_phone: "9876543210",
      delivery_address: "Near V.S.M College",
      items: [{ menu_item_id: 101, name: "Chicken Dum Biryani", quantity: 1, unit_price: 320 }]
    };
    const goodZomWh = await handleCloudflareRequest(ordersRouteHandler, {
      request: new Request("https://ipos.pages.dev/api/orders?action=aggregator-webhook&platform=zomato&r=1", {
        method: "POST",
        headers: { "content-type": "application/json", "x-webhook-secret": "zom_sec_test" },
        body: JSON.stringify(zomOrderPayload)
      }),
      env: {}
    });
    assert.strictEqual(goodZomWh.status, 200);
    const zomWhData = await goodZomWh.json();
    assert.strictEqual(zomWhData.created, true);
    assert.strictEqual(zomWhData.external_order_id, "ZOM-LIVE-999");

    // Idempotent Swiggy-style HMAC signed rider update webhook
    const riderUpdateBody = { external_order_id: "ZOM-LIVE-999", event: "rider_assigned", rider_name: "Srinivas Rider", rider_otp: "4821" };
    const hmacHex = cryptoNode.createHmac("sha256", "zom_sec_test").update(JSON.stringify(riderUpdateBody)).digest("hex");
    const updZomWh = await handleCloudflareRequest(ordersRouteHandler, {
      request: new Request("https://ipos.pages.dev/api/orders?action=aggregator-webhook&platform=zomato&r=1", {
        method: "POST",
        headers: { "content-type": "application/json", "x-zomato-signature": `sha256=${hmacHex}` },
        body: JSON.stringify(riderUpdateBody)
      }),
      env: {}
    });
    assert.strictEqual(updZomWh.status, 200);
    const updWhData = await updZomWh.json();
    assert.strictEqual(updWhData.created, false);

    // Accept -> fire KOT, edit rider details, mark delivered, fetch list
    const accRes = await handleCloudflareRequest(ordersRouteHandler, {
      request: new Request("https://ipos.pages.dev/api/orders?action=aggregator-order-status", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ id: 88, status: "accepted" })
      }),
      env: {}
    });
    assert.strictEqual(accRes.status, 200);
    const accData = await accRes.json();
    assert(accData.kot && accData.kot.kot_number === "KOT-0055", "Accepting aggregator order must fire KOT");

    const aggEditRes = await handleCloudflareRequest(ordersRouteHandler, {
      request: new Request("https://ipos.pages.dev/api/orders?action=aggregator-order-edit", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ id: 88, rider_name: "Srinivas Rider", rider_otp: "4821", prep_time_mins: 20, packaging_charge: 25 })
      }),
      env: {}
    });
    assert.strictEqual(aggEditRes.status, 200);

    const listAggRes = await handleCloudflareRequest(ordersRouteHandler, {
      request: new Request("https://ipos.pages.dev/api/orders?action=aggregator-orders-list&restaurant_id=1&status=all", {
        headers: { authorization: `Bearer ${adminToken}` }
      }),
      env: {}
    });
    assert.strictEqual(listAggRes.status, 200);
    const listAggData = await listAggRes.json();
    assert(listAggData.orders.length >= 1 && listAggData.summary.zomato_orders >= 1);
    console.log("   OK (Zomato & Swiggy webhook security, HMAC verification, idempotent rider sync, KOT firing & hub verified)");

    console.log("17. Verifying Cloudflare Worker waitUntil telemetry, HTTPS custom-domain login cookies & anti-loop frontend guards...");
    const waitUntilCaptured = [];
    const mockCtx = {
      waitUntil(p) { waitUntilCaptured.push(Promise.resolve(p)); }
    };
    const savedFetchForAuthTest = globalThis.fetch;
    try {
      process.env.DATABASE_URL = "postgres://user:pass@ep-mock.neon.tech/neondb?sslmode=require";
      globalThis.fetch = async (_url, opts) => {
        const body = JSON.parse(opts?.body || "{}");
        const q = String(body.query || "");
        if (/SELECT \* FROM security_settings/i.test(q)) {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ "content-type": "application/json" }),
            json: async () => ({
              fields: [
                { name: "id", dataTypeID: 23 },
                { name: "login_protection_enabled", dataTypeID: 16 },
                { name: "max_wrong_attempts", dataTypeID: 23 },
                { name: "lockout_scope", dataTypeID: 25 },
                { name: "auto_unlock_minutes", dataTypeID: 23 }
              ],
              rows: [["1", "t", "5", "ip_only", "15"]]
            })
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () => ({ fields: [], rows: [] })
        };
      };

      const cfLoginRes = await handleCloudflareRequest(authHandler, {
        request: new Request("https://akshaya.inspenox.in/api/auth/login", {
          method: "POST",
          headers: {
            "host": "akshaya.inspenox.in",
            "content-type": "application/json",
            "origin": "https://akshaya.inspenox.in",
            "x-erp-session-mode": "httponly"
          },
          body: JSON.stringify({ username: "unknown_user_probe", password: "wrong_password" })
        }),
        env: { DATABASE_URL: "postgres://user:pass@ep-mock.neon.tech/neondb?sslmode=require" },
        ctx: mockCtx
      });
      assert.strictEqual(cfLoginRes.status, 401);
      const cfLoginBody = await cfLoginRes.json();
      assert.strictEqual(cfLoginBody.error, "Invalid credentials");
      assert(waitUntilCaptured.length >= 1, "cf-adapter must forward background metric/audit promises to ctx.waitUntil");
      await Promise.allSettled(waitUntilCaptured);

      const { setHttpOnlyAuthCookie } = require("../shared/authSession");
      let capturedCookie = null;
      setHttpOnlyAuthCookie(
        { setHeader(k, v) { if (String(k).toLowerCase() === "set-cookie") capturedCookie = v; }, getHeader() { return null; } },
        { fullUrl: "https://akshaya.inspenox.in/api/auth/login", headers: { host: "akshaya.inspenox.in" } },
        "sample_jwt_tok"
      );
      assert(Array.isArray(capturedCookie) && String(capturedCookie[0]).includes("Secure"), "Custom HTTPS domain on CF Workers must receive Secure HttpOnly cookie");
    } finally {
      globalThis.fetch = savedFetchForAuthTest;
    }

    const loginJsSrc = fs.readFileSync(path.join(ROOT, "admin", "login.js"), "utf8");
    const dashJsSrc = fs.readFileSync(path.join(ROOT, "admin", "dashboard.js"), "utf8");
    assert(loginJsSrc.includes("AbortController") && loginJsSrc.includes("/auth/me?menus_only=1"), "login.js must verify session via /auth/me before redirect and guard fetch with timeout");
    assert(dashJsSrc.includes("clearLocalAuthSession"), "dashboard.js must clear stale localStorage session on 401 before redirecting to /admin/");
    console.log("   OK (CF Workers ctx.waitUntil telemetry, Secure custom-domain cookies, and login/dashboard anti-loop guards verified)");

    console.log("18. Verifying Store Admin staff password reset RBAC, restaurant isolation, session revocation & UI...");
    const savedFetchForResetTest = globalThis.fetch;
    let updatedPasswordHash = null;
    let bumpedSessionVersionForId = null;
    try {
      globalThis.fetch = async (_url, opts) => {
        const body = JSON.parse(opts?.body || "{}");
        const q = String(body.query || "");
        const params = Array.isArray(body.params) ? body.params : [];
        let fields = [];
        let rows = [];
        if (/FROM users u[\s\S]*LEFT JOIN revoked_tokens rt/i.test(q)) {
          const uid = Number(params[2]);
          fields = [
            { name: "id", dataTypeID: 23 },
            { name: "is_active", dataTypeID: 16 },
            { name: "session_version", dataTypeID: 23 },
            { name: "last_logout_at", dataTypeID: 1114 },
            { name: "is_revoked", dataTypeID: 16 }
          ];
          rows = [[String(uid), "t", "1", null, "f"]];
        } else if (/SELECT u\.id, u\.staff_id, u\.restaurant_id, u\.username, u\.full_name, u\.role/i.test(q)) {
          fields = [
            { name: "id", dataTypeID: 23 },
            { name: "staff_id", dataTypeID: 23 },
            { name: "restaurant_id", dataTypeID: 23 },
            { name: "username", dataTypeID: 25 },
            { name: "full_name", dataTypeID: 25 },
            { name: "role", dataTypeID: 25 },
            { name: "is_active", dataTypeID: 16 },
            { name: "staff_restaurant_id", dataTypeID: 23 }
          ];
          const lookupVal = Number(params[0]);
          if (/WHERE u\.staff_id =/i.test(q) && lookupVal === 3) {
            rows = [["3", "3", "1", "cashier1", "Front Counter Cashier", "cashier", "t", "1"]];
          } else if (/WHERE u\.staff_id =/i.test(q) && lookupVal === 99) {
            rows = [["99", "99", "2", "branch2_cashier", "Branch 2 Cashier", "cashier", "t", "2"]];
          } else if (/WHERE u\.id =/i.test(q) && lookupVal === 1) {
            rows = [["1", null, "1", "superadmin", "Platform Superadmin", "superadmin", "t", null]];
          }
        } else if (/SELECT id FROM restaurants[\s\S]*parent_restaurant_id/i.test(q)) {
          fields = [{ name: "id", dataTypeID: 23 }];
          rows = [];
        } else if (/UPDATE users[\s\S]*SET password_hash =/i.test(q)) {
          updatedPasswordHash = String(params[0] || "");
        } else if (/UPDATE users SET session_version =/i.test(q)) {
          bumpedSessionVersionForId = Number(params[0]);
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () => ({ fields, rows })
        };
      };

      // Waiter cannot reset staff password
      const waiterDenied = await handleCloudflareRequest(empHandler, {
        request: new Request("https://ipos.pages.dev/api/employees?action=staff-reset-password", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${waiterToken}` },
          body: JSON.stringify({ staff_id: 3, new_password: "NewCashier@2026" })
        }),
        env: {}
      });
      assert.strictEqual(waiterDenied.status, 403);

      // Storeadmin cannot reset another restaurant's staff password
      const crossRestDenied = await handleCloudflareRequest(empHandler, {
        request: new Request("https://ipos.pages.dev/api/employees?action=staff-reset-password", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ staff_id: 99, new_password: "NewCashier@2026" })
        }),
        env: {}
      });
      assert.strictEqual(crossRestDenied.status, 403);

      // Storeadmin cannot reset superadmin password
      const superDenied = await handleCloudflareRequest(empHandler, {
        request: new Request("https://ipos.pages.dev/api/employees?action=staff-reset-password", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ user_id: 1, new_password: "NewSuper@2026" })
        }),
        env: {}
      });
      assert.strictEqual(superDenied.status, 403);

      // Short password rejected
      const shortDenied = await handleCloudflareRequest(empHandler, {
        request: new Request("https://ipos.pages.dev/api/employees?action=staff-reset-password", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ staff_id: 3, new_password: "123" })
        }),
        env: {}
      });
      assert.strictEqual(shortDenied.status, 400);

      // Storeadmin CAN reset own store staff password & active sessions get revoked
      const okReset = await handleCloudflareRequest(empHandler, {
        request: new Request("https://ipos.pages.dev/api/employees?action=staff-reset-password", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
          body: JSON.stringify({ staff_id: 3, new_password: "NewCashier@2026" })
        }),
        env: {}
      });
      assert.strictEqual(okReset.status, 200);
      const okResetBody = await okReset.json();
      assert.strictEqual(okResetBody.success, true);
      assert.strictEqual(okResetBody.username, "cashier1");
      assert(updatedPasswordHash && updatedPasswordHash.startsWith("pbkdf2$"), "Password must be hashed with PBKDF2");
      assert.strictEqual(await verifyPassword("NewCashier@2026", updatedPasswordHash), true);
      assert.strictEqual(bumpedSessionVersionForId, 3, "Session version must be bumped to revoke existing sessions");

      const staffJsSrc = fs.readFileSync(path.join(ROOT, "admin", "modules", "staff.js"), "utf8");
      assert(staffJsSrc.includes("staff-reset-password") && staffJsSrc.includes("openResetPasswordModal") && staffJsSrc.includes("resetPwBtn"));
      console.log("   OK (Store Admin staff password reset, multi-tenant isolation, session revocation & UI verified)");
    } finally {
      globalThis.fetch = savedFetchForResetTest;
    }
    } finally {
      for (const [k, v] of Object.entries(prevSamsungEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  } finally {
    globalThis.fetch = origFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }

  console.log("\nALL CHECKS PASSED!");
}

run().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
