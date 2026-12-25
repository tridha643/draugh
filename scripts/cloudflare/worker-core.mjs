// Runtime-neutral Cloudflare Worker request handler with owner-only access gating by default.

import { oauthPaths } from "../../src/adapters/auth/oauth.ts";
import { cookieToken, keyCookieHeader, safeRedirectLocation } from "../../src/adapters/http/access.ts";

const API_PREFIXES = ["/v1/", "/auth/", "/s/", "/a/", "/p/"];
const API_EXACT = new Set(["/health", "/mcp", "/mcp/enroll", "/guide", "/llms.txt", "/setup"]);

const PRIVATE_SECURITY_HEADERS = {
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

function isBackendPath(pathname) {
  return oauthPaths.has(pathname) || API_EXACT.has(pathname) || API_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

function injectRuntimeGlobals(html, privateBoard) {
  const login = privateBoard ? '<meta name="draugh-login" content="required">' : "";
  const script = `${login}<script>window.__DRAUGH_LIVE_TRANSPORT__="ws";window.__DRAUGH_SANDBOX_ORIGIN__=location.origin;</script>`;
  return html.includes("</head>") ? html.replace("</head>", `${script}</head>`) : `${script}${html}`;
}

export function extractRequestToken(request) {
  const auth = request.headers.get("authorization");
  if (auth && /^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, "").trim() || null;
  return cookieToken(request.headers.get("cookie"));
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

function unauthorizedPage(invalid = false) {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Sign in to Draugh</title>
    <style>body{font:16px system-ui;background:#101113;color:#f2f2f2;display:grid;place-items:center;min-height:95vh}
    form{width:min(22rem,90vw)}h1{font-size:1.5rem;font-weight:500}input,button{box-sizing:border-box;width:100%;margin-top:.6rem;padding:.8rem;border-radius:.5rem;border:1px solid #555;font:inherit}
    input{color:inherit;background:#202124}button{cursor:pointer}</style>
    <form method="post"><h1>Sign in to Draugh</h1>
    ${invalid ? '<p role="alert">That key didn’t work. Check your key and try again.</p>' : ""}
    <label>Board owner key<input type="password" name="key" autocomplete="current-password" required></label>
    <button>Sign in</button></form></html>`,
    { status: 401, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'", ...PRIVATE_SECURITY_HEADERS, "referrer-policy": "same-origin" } },
  );
}

async function handleKeyExchange(url, stub, token) {
  if (!(await verifyTokenWithDo(stub, url.origin, token))) return unauthorizedPage(true);
  return new Response(null, {
    status: 302,
    headers: {
      location: safeRedirectLocation("", url.pathname, url.search),
      "set-cookie": keyCookieHeader(token, url.protocol === "https:", "", 30 * 86400),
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
    headers.set("x-frame-options", "DENY");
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
    return new Response(injectRuntimeGlobals(await assetResponse.text(), !isPublicRead(env)), {
      status: assetResponse.status,
      headers: withPrivateHeaders(assetResponse, true),
    });
  }
  const headers = withPrivateHeaders(assetResponse, false);
  // why: /assets/ names are content-hashed, so repeat loads can skip the Worker and its sign-in check.
  // A 304 counts too: it replaces the must-revalidate header on copies browsers already hold.
  if ((assetResponse.ok || assetResponse.status === 304) && new URL(request.url).pathname.startsWith("/assets/")) {
    headers.set("cache-control", "private, max-age=31536000, immutable");
  }
  return new Response(assetResponse.body, { status: assetResponse.status, headers });
}

function isPublicRead(env) {
  return env.DESK_PUBLIC_READ === "board" || env.DESK_PUBLIC_READ === "full";
}

async function handleSessionPost(request, url, stub, backend) {
  const origin = request.headers.get("origin");
  if (origin && origin !== url.origin && !request.headers.has("authorization")) return new Response("Cross-origin request denied", { status: 403 });
  if (url.pathname === "/auth/logout") {
    return Response.json({ signedOut: true }, { headers: {
      "set-cookie": keyCookieHeader("", url.protocol === "https:", "", 0), "cache-control": "no-store",
    } });
  }
  if (!backend && request.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded")) {
    const key = new URLSearchParams(await request.text()).get("key");
    return handleKeyExchange(url, stub, key?.trim());
  }
  return null;
}

export async function handleWorkerRequest(request, env) {
  const url = new URL(request.url);
  const stub = env.DRAUGH_WORKSPACE.get(env.DRAUGH_WORKSPACE.idFromName(env.DRAUGH_WORKSPACE_NAME || "default"));
  const backend = isBackendPath(url.pathname);

  if (request.method === "GET" && url.searchParams.has("key") && !backend) {
    return handleKeyExchange(url, stub, url.searchParams.get("key").trim());
  }
  if (request.method === "POST") {
    const response = await handleSessionPost(request, url, stub, backend);
    if (response) return response;
  }
  if (backend) return stub.fetch(request);
  if (!isPublicRead(env) && !(await verifyTokenWithDo(stub, url.origin, extractRequestToken(request)))) {
    return unauthorizedPage();
  }
  return serveUiAsset(request, env);
}
