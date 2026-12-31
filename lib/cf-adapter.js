/**
 * Adapter to bridge Cloudflare Pages Functions & Workers (Web Fetch API Request/Response)
 * with Node.js style (req, res) API route handlers.
 */
const { Buffer } = require("node:buffer");

async function handleCloudflareRequest(handler, context) {
  const { request, env, ctx } = context;
  const url = new URL(request.url);
  const waitUntilPromises = [];
  let waitUntilFlushed = false;

  function registerWaitUntil(promise) {
    if (!promise) return;
    const safePromise = Promise.resolve(promise).catch(() => {});
    waitUntilPromises.push(safePromise);
  }

  function flushWaitUntil() {
    if (waitUntilFlushed || waitUntilPromises.length === 0) return;
    waitUntilFlushed = true;
    const waitFn =
      (ctx && typeof ctx.waitUntil === "function" && ctx.waitUntil.bind(ctx)) ||
      (typeof context.waitUntil === "function" && context.waitUntil.bind(context)) ||
      null;
    if (waitFn) {
      try {
        waitFn(Promise.allSettled(waitUntilPromises));
      } catch (_) {}
    }
  }

  // Hydrate process.env with Cloudflare environment bindings
  if (env && typeof env === "object") {
    if (typeof process !== "undefined" && process.env) {
      for (const [k, v] of Object.entries(env)) {
        if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
          process.env[k] = String(v);
        }
      }
    }
  }

  // Extract search query parameters into req.query
  const query = {};
  for (const [key, value] of url.searchParams.entries()) {
    query[key] = value;
  }

  // Parse request body
  let body = {};
  if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "OPTIONS") {
    const contentType = request.headers.get("content-type") || "";
    try {
      if (contentType.includes("application/json")) {
        body = await request.json();
      } else if (contentType.includes("application/x-www-form-urlencoded")) {
        const text = await request.text();
        body = Object.fromEntries(new URLSearchParams(text).entries());
      } else if (contentType.includes("text/")) {
        body = await request.text();
      } else if (contentType.includes("multipart/form-data")) {
        try {
          const formData = await request.formData();
          body = {};
          for (const [key, value] of formData.entries()) {
            body[key] = value;
          }
        } catch (_) {
          body = {};
        }
      } else {
        try {
          body = await request.json();
        } catch (_) {
          body = {};
        }
      }
    } catch (_) {
      body = {};
    }
  }

  let statusCode = 200;
  const responseHeaders = new Headers();

  let responseSent = false;
  let resolveResponse;
  const responsePromise = new Promise((resolve) => {
    resolveResponse = resolve;
  });

  function finalizeHeaders() {
    if (!responseHeaders.has("Access-Control-Allow-Origin")) {
      const reqOrigin = request.headers.get("origin");
      if (reqOrigin) {
        responseHeaders.set("Access-Control-Allow-Origin", reqOrigin);
        responseHeaders.set("Access-Control-Allow-Credentials", "true");
        responseHeaders.set("Vary", "Origin");
      } else {
        responseHeaders.set("Access-Control-Allow-Origin", "*");
      }
    }
    if (!responseHeaders.has("Access-Control-Allow-Methods")) {
      responseHeaders.set("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
    }
    if (!responseHeaders.has("Access-Control-Allow-Headers")) {
      responseHeaders.set(
        "Access-Control-Allow-Headers",
        "Content-Type,Authorization,X-Security-Token,X-Erp-Session-Mode"
      );
    }
  }

  // Handle OPTIONS preflight directly if origin is trusted or clean
  if (request.method === "OPTIONS") {
    finalizeHeaders();
    return new Response(null, { status: 204, headers: responseHeaders });
  }

  const res = {
    statusCode: 200,
    headersSent: false,
    status(code) {
      statusCode = Number(code) || 200;
      res.statusCode = statusCode;
      return res;
    },
    setHeader(name, value) {
      if (Array.isArray(value)) {
        responseHeaders.delete(name);
        for (const v of value) responseHeaders.append(name, String(v));
      } else {
        responseHeaders.set(name, String(value));
      }
      return res;
    },
    getHeader(name) {
      return responseHeaders.get(name);
    },
    json(data) {
      if (responseSent) return res;
      responseSent = true;
      res.headersSent = true;
      finalizeHeaders();
      flushWaitUntil();
      if (!responseHeaders.has("content-type")) {
        responseHeaders.set("content-type", "application/json; charset=utf-8");
      }
      resolveResponse(
        new Response(JSON.stringify(data), {
          status: statusCode,
          headers: responseHeaders
        })
      );
      return res;
    },
    redirect(targetUrl, status = 302) {
      if (responseSent) return res;
      responseSent = true;
      res.headersSent = true;
      flushWaitUntil();
      responseHeaders.set("Location", targetUrl);
      resolveResponse(
        new Response(null, {
          status,
          headers: responseHeaders
        })
      );
      return res;
    },
    send(data) {
      if (responseSent) return res;
      responseSent = true;
      res.headersSent = true;
      finalizeHeaders();
      flushWaitUntil();
      let bodyContent;
      const isBinary =
        data instanceof ArrayBuffer ||
        (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(data)) ||
        (typeof Buffer !== "undefined" && Buffer.isBuffer(data)) ||
        (typeof ReadableStream !== "undefined" && data instanceof ReadableStream);
      if (isBinary) {
        bodyContent = data;
      } else if (typeof data === "object" && data !== null) {
        bodyContent = JSON.stringify(data);
        if (!responseHeaders.has("content-type")) {
          responseHeaders.set("content-type", "application/json; charset=utf-8");
        }
      } else {
        bodyContent = String(data);
      }
      resolveResponse(
        new Response(bodyContent, {
          status: statusCode,
          headers: responseHeaders
        })
      );
      return res;
    },
    end(data) {
      return this.send(data || "");
    }
  };

  const req = {
    method: request.method,
    url: `${url.pathname}${url.search}`,
    fullUrl: request.url,
    headers: Object.fromEntries(request.headers.entries()),
    query,
    body,
    env,
    rawRequest: request,
    waitUntil: registerWaitUntil
  };

  try {
    const fn = typeof handler === "function" ? handler : handler.default || handler;
    const handlerPromise = Promise.resolve(fn(req, res, env));
    handlerPromise.catch(() => {});
    await Promise.race([handlerPromise, responsePromise]);
    if (!responseSent) {
      responseSent = true;
      finalizeHeaders();
      flushWaitUntil();
      resolveResponse(new Response("", { status: statusCode, headers: responseHeaders }));
    }
  } catch (err) {
    if (!responseSent) {
      responseSent = true;
      finalizeHeaders();
      flushWaitUntil();
      responseHeaders.set("content-type", "application/json; charset=utf-8");
      resolveResponse(
        new Response(JSON.stringify({ error: err.message || "Internal server error" }), {
          status: 500,
          headers: responseHeaders
        })
      );
    }
  }

  flushWaitUntil();
  return responsePromise;
}

module.exports = { handleCloudflareRequest };
module.exports.default = handleCloudflareRequest;
