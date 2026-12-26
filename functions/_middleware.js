const BLOCKED_STATIC_RE =
  /^\/(shared|lib|functions|scripts|tests|node_modules|public|\.git|\.wrangler)\/|^\/(\.env|package\.json|package-lock\.json|vercel\.json|wrangler\.toml|dev-server\.js|.*\.md$)|^\/api\/[^/]+\.js$/i;

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const pathLower = url.pathname.toLowerCase();

  if (BLOCKED_STATIC_RE.test(pathLower)) {
    return new Response(JSON.stringify({ error: "Not found" }), {
      status: 404,
      headers: {
        "Content-Type": "application/json",
        "X-Content-Type-Options": "nosniff"
      }
    });
  }

  const response = await context.next();
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");

  if (pathLower.startsWith("/admin") || pathLower.startsWith("/api")) {
    headers.set("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet, noimageindex");
    if (pathLower.startsWith("/admin")) {
      headers.set("X-Frame-Options", "SAMEORIGIN");
      headers.set("Referrer-Policy", "same-origin");
      headers.set("Content-Security-Policy", "frame-ancestors 'self'; object-src 'none'; base-uri 'self'");
    }
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}
