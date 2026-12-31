const { handleCloudflareRequest } = require("../../lib/cf-adapter");

const setupHandler = require("../../api/setup");
const authHandler = require("../../api/auth");
const superHandler = require("../../api/super");
const inventoryHandler = require("../../api/inventory");
const tablesHandler = require("../../api/tables");
const ordersHandler = require("../../api/orders");
const posHandler = require("../../api/pos");
const reportsHandler = require("../../api/reports");
const employeesHandler = require("../../api/employees");

const routes = {
  setup: setupHandler,
  auth: authHandler,
  settings: authHandler,
  notifications: authHandler,
  super: superHandler,
  inventory: inventoryHandler,
  tables: tablesHandler,
  orders: ordersHandler,
  pos: posHandler,
  reports: reportsHandler,
  employees: employeesHandler
};

const BLOCKED_STATIC_RE =
  /^\/(shared|lib|functions|scripts|tests|node_modules|public|\.git|\.wrangler)\/|^\/(\.env|package\.json|package-lock\.json|vercel\.json|wrangler\.toml|dev-server\.js|.*\.md$)|^\/api\/[^/]+\.js$/i;

async function handleApi(request, env, paramsPath = null, ctx = null) {
  const url = new URL(request.url);
  let segments = [];
  if (paramsPath && Array.isArray(paramsPath) && paramsPath.length > 0) {
    segments = paramsPath.filter(Boolean);
  } else {
    const cleanPath = url.pathname.replace(/^\/api\/?/, "").replace(/^\//, "");
    segments = cleanPath ? cleanPath.split("/").filter(Boolean) : [];
  }

  const routeName = (segments[0] || "").toLowerCase();
  const subSegment = segments[1] || "";
  const handler = routes[routeName];

  if (!handler) {
    return new Response(JSON.stringify({ error: `API route /api/${routeName || ""} not found` }), {
      status: 404,
      headers: {
        "Content-Type": "application/json",
        "X-Content-Type-Options": "nosniff"
      }
    });
  }

  // Mirror Vercel rewrites (/api/auth/login -> action=login, /api/employees/:id -> id=:id)
  if (routeName === "auth" && subSegment && !url.searchParams.has("action")) {
    url.searchParams.set("action", subSegment);
    request = new Request(url.toString(), request);
  } else if (routeName === "employees" && subSegment && !url.searchParams.has("id")) {
    url.searchParams.set("id", subSegment);
    request = new Request(url.toString(), request);
  }

  return handleCloudflareRequest(handler, { request, env, ctx });
}

// Cloudflare Pages Functions entrypoint
async function onRequest(context) {
  return handleApi(context.request, context.env, context.params ? context.params.path : null, context);
}

// Cloudflare Workers (with Static Assets) entrypoint
const workerExport = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      return handleApi(request, env, null, ctx);
    }
    if (BLOCKED_STATIC_RE.test(url.pathname)) {
      return new Response(JSON.stringify({ error: "Not found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" }
      });
    }
    if (env && env.ASSETS && typeof env.ASSETS.fetch === "function") {
      return env.ASSETS.fetch(request);
    }
    return new Response("Not found", { status: 404 });
  }
};

export default workerExport;
export { onRequest };
