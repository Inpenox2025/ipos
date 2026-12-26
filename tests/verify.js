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
  assert(fs.existsSync(path.join(ROOT, "public", "admin", "dashboard.html")), "public/admin/dashboard.html missing");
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
    assert(queryCount < 100, `Expected < 100 batched queries for /api/setup, got ${queryCount}`);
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
      [superHandler, "https://ipos.pages.dev/api/super?action=restaurants-list&page=1&limit=10"]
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
    const { MENU_CATEGORIES, MENU_ITEMS } = require("../shared/menuCatalog");
    assert(MENU_CATEGORIES.some((c) => c.label === "Billing & Kitchen Orders"), "Expected friendly menu category labels");
    assert(MENU_ITEMS.some((m) => m.label === "Dishes & Photos"), "Expected friendly menu item labels");
    console.log("   OK (All 6 paginated/filtered Neon SQL queries verified flat, DevTools UA-switch 200 OK & Light Mode /menu verified)");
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
