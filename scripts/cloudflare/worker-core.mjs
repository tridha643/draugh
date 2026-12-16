// Runtime-neutral Cloudflare Worker request handler with owner-only access gating by default.

const API_PREFIXES = ["/v1/", "/auth/", "/s/", "/a/", "/p/"];
const API_EXACT = new Set(["/health", "/mcp", "/guide", "/llms.txt", "/setup"]);

const PRIVATE_SECURITY_HEADERS = {
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

function isBackendPath(pathname) {
  return API_EXACT.has(pathname) || API_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function injectRuntimeGlobals(html) {
  const script = `<script>window.__DRAUGH_LIVE_TRANSPORT__="ws";window.__DRAUGH_SANDBOX_ORIGIN__=location.origin;</script>`;
  return html.includes("</head>") ? html.replace("</head>", `${script}</head>`) : `${script}${html}`;
}

function extractCookieToken(cookie) {
  if (!cookie) return null;
  for (const part of cookie.split(";")) {
    const eq = part.indexOf("=");
    if (eq !== -1 && part.slice(0, eq).trim() === "draugh_key") return decodeURIComponent(part.slice(eq + 1).trim());
  }
  return null;
}

function extractRequestToken(request) {
  const auth = request.headers.get("authorization");
  if (auth && /^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, "").trim() || null;
  return extractCookieToken(request.headers.get("cookie"));
}

async function verifyTokenWithDo(stub, origin, token) {
  if (!token) return false;
  const res = await stub.fetch(
    new Request(`${origin}/internal/verify-token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    }),
  );
  return res.ok;
}

function unauthorizedPage() {
  return new Response(
    "<!doctype html><meta charset=utf-8><meta name=robots content=noindex,nofollow><title>Private Draugh</title><body style='font-family:system-ui,sans-serif;background:#09090b;color:#f2f2f2;display:grid;place-items:center;min-height:100vh;margin:0'><p>Private Draugh workspace. Open using your owner link.</p></body>",
    { status: 401, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...PRIVATE_SECURITY_HEADERS } },
  );
}

async function handleKeyExchange(url, stub) {
  const token = (url.searchParams.get("key") ?? "").trim();
  if (!token) return null;
  if (!(await verifyTokenWithDo(stub, url.origin, token))) return unauthorizedPage();
  const cleanUrl = new URL(url.toString());
  cleanUrl.searchParams.delete("key");
  const secure = url.protocol === "https:" ? "; Secure" : "";
  return new Response(null, {
    status: 302,
    headers: {
      location: cleanUrl.pathname + cleanUrl.search,
      "set-cookie": `draugh_key=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`,
      "cache-control": "no-store",
      ...PRIVATE_SECURITY_HEADERS,
    },
  });
}

function withPrivateHeaders(response, isHtml) {
  const headers = new Headers(response.headers);
  headers.set("x-robots-tag", "noindex, nofollow");
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-content-type-options", "nosniff");
  if (isHtml) {
    headers.delete("content-length");
    headers.set("cache-control", "no-store");
  }
  return headers;
}

async function serveUiAsset(request, env) {
  if (!env.ASSETS) return new Response("Static assets binding (ASSETS) not configured", { status: 500 });
  const assetResponse = await env.ASSETS.fetch(request);
  const contentType = assetResponse.headers.get("content-type") ?? "";
  if (assetResponse.ok && contentType.includes("text/html")) {
    return new Response(injectRuntimeGlobals(await assetResponse.text()), {
      status: assetResponse.status,
      headers: withPrivateHeaders(assetResponse, true),
    });
  }
  return new Response(assetResponse.body, { status: assetResponse.status, headers: withPrivateHeaders(assetResponse, false) });
}

function isPublicRead(env) {
  return env.DESK_PUBLIC_READ === "board" || env.DESK_PUBLIC_READ === "full";
}

export async function handleWorkerRequest(request, env) {
  const url = new URL(request.url);
  const stub = env.DRAUGH_WORKSPACE.get(env.DRAUGH_WORKSPACE.idFromName(env.DRAUGH_WORKSPACE_NAME || "default"));
  const backend = isBackendPath(url.pathname);

  if (request.method === "GET" && url.searchParams.has("key") && !backend) {
    const exchanged = await handleKeyExchange(url, stub);
    if (exchanged) return exchanged;
  }
  if (backend) return stub.fetch(request);
  if (!isPublicRead(env) && !(await verifyTokenWithDo(stub, url.origin, extractRequestToken(request)))) {
    return unauthorizedPage();
  }
  return serveUiAsset(request, env);
}
