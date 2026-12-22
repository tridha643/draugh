import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import {
  KEY_COOKIE,
  PUBLIC_READER,
  cookieToken,
  isPublicReadable,
  isSafeRelativePath,
  keyCookieHeader,
  publicOrigin,
  requestScheme,
  safeRedirectLocation,
  stripBasePath,
  validatedHost,
  withBasePath,
  withoutKeyQuery,
} from "./access.ts";

const req = (headers: IncomingMessage["headers"]): IncomingMessage => ({ headers }) as IncomingMessage;

describe("adapters/http/access", () => {
  it("makes the anonymous reader a read-only agent", () => {
    expect(PUBLIC_READER.kind).toBe("agent");
    expect(PUBLIC_READER.instance).toBe("public@web");
    expect([...PUBLIC_READER.scopes]).toEqual(["read"]);
  });

  it("opens board reads in board mode, every GET in full mode, and nothing when off or not a GET", () => {
    for (const template of ["/v1/board", "/v1/cards", "/v1/cards/:id", "/v1/stream", "/v1/ws", "/a/:id", "/p/:id"]) {
      expect(isPublicReadable("board", "GET", template)).toBe(true);
      expect(isPublicReadable("off", "GET", template)).toBe(false);
    }
    expect(isPublicReadable("board", "GET", "/v1/workspace")).toBe(false);
    expect(isPublicReadable("board", "GET", "/v1/marks")).toBe(false);
    expect(isPublicReadable("full", "GET", "/v1/workspace")).toBe(true);
    expect(isPublicReadable("full", "POST", "/v1/board")).toBe(false);
    expect(isPublicReadable("board", "PUT", "/v1/cards/:id")).toBe(false);
  });

  it("reads the draugh_key cookie among others and ignores empty or missing values", () => {
    expect(KEY_COOKIE).toBe("draugh_key");
    expect(cookieToken("a=1; draugh_key=tok-1 ; b=2")).toBe("tok-1");
    expect(cookieToken("draugh_key=")).toBeNull();
    expect(cookieToken("draugh_key= ")).toBeNull();
    expect(cookieToken("draugh_key")).toBeNull();
    expect(cookieToken("other=tok")).toBeNull();
    expect(cookieToken(undefined)).toBeNull();
    expect(cookieToken(`${KEY_COOKIE}=${encodeURIComponent("a b")}`)).toBe("a b");
    expect(cookieToken(`${KEY_COOKIE}=%`)).toBeNull();
  });

  it("sets an HttpOnly SameSite=Lax cookie scoped to the base path, Secure only over HTTPS", () => {
    expect(keyCookieHeader("tok", false, "")).toBe("draugh_key=tok; Path=/; Max-Age=7776000; HttpOnly; SameSite=Lax");
    expect(keyCookieHeader("tok", true, "/u/tri")).toBe(
      "draugh_key=tok; Path=/u/tri; Max-Age=7776000; HttpOnly; SameSite=Lax; Secure",
    );
  });

  it("drops only the key parameter from the query", () => {
    expect(withoutKeyQuery("key=tok")).toBe("");
    expect(withoutKeyQuery("board=side&key=tok&x=1")).toBe("?board=side&x=1");
  });

  it("ignores forwarded headers by default and honors validated ones only when trustProxy is enabled", () => {
    expect(requestScheme(req({}))).toBe("http");
    expect(requestScheme(req({ "x-forwarded-proto": "https" }))).toBe("http");
    expect(requestScheme(req({ "x-forwarded-proto": " HTTPS , http" }), true)).toBe("https");
    expect(requestScheme(req({ "x-forwarded-proto": ["https"] }), true)).toBe("https");
    expect(requestScheme(req({ "x-forwarded-proto": "http" }), true)).toBe("http");
    expect(publicOrigin(req({ host: "127.0.0.1:4242" }))).toBe("http://127.0.0.1:4242");
    expect(
      publicOrigin(req({ host: "127.0.0.1:4242", "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" })),
    ).toBe("http://127.0.0.1:4242");
    expect(
      publicOrigin(
        req({ host: "inner:4242", "x-forwarded-host": "desk.example, edge", "x-forwarded-proto": "https" }),
        true,
      ),
    ).toBe("https://desk.example");
    expect(publicOrigin(req({ "x-forwarded-host": ["a.example"] }), true)).toBe("http://a.example");
    expect(publicOrigin(req({ "x-forwarded-host": "evil.example/path", host: "good.example" }), true)).toBe(
      "http://good.example",
    );
    expect(publicOrigin(req({ host: "bad host" }))).toBe("http://localhost");
    expect(publicOrigin(req({}))).toBe("http://localhost");
    expect(validatedHost("Desk.Example:8443")).toBe("desk.example:8443");
    expect(validatedHost("user@evil.example")).toBeNull();
    expect(validatedHost("")).toBeNull();
  });

  it("blocks protocol-relative, backslash, and control-char redirect locations", () => {
    expect(isSafeRelativePath("/v1/board")).toBe(true);
    expect(isSafeRelativePath("//evil.com")).toBe(false);
    expect(isSafeRelativePath("/\\evil.com")).toBe(false);
    expect(isSafeRelativePath("https://evil.com")).toBe(false);
    expect(isSafeRelativePath("/ok\r\nX-Injected: 1")).toBe(false);
    expect(isSafeRelativePath("/ok\u001f")).toBe(false);
    expect(isSafeRelativePath("/ok\u007f")).toBe(false);
    expect(isSafeRelativePath("/ok ")).toBe(true);
    expect(safeRedirectLocation("", "/v1/board", "key=tok&x=1")).toBe("/v1/board?x=1");
    expect(safeRedirectLocation("", "//evil.com", "key=tok")).toBe("/");
    expect(safeRedirectLocation("", "/\\evil.com", "key=tok")).toBe("/");
    expect(safeRedirectLocation("/u/tri", "//evil.com", "key=tok")).toBe("/u/tri/");
    expect(safeRedirectLocation("//evil.com", "/ok", "key=tok")).toBe("/");
  });

  it("strips the base path only at a segment boundary", () => {
    expect(stripBasePath("/v1/board", "")).toBe("/v1/board");
    expect(stripBasePath("/u/tri", "/u/tri")).toBe("/");
    expect(stripBasePath("/u/tri/v1/board", "/u/tri")).toBe("/v1/board");
    expect(stripBasePath("/u/trivial", "/u/tri")).toBe("/u/trivial");
    expect(stripBasePath("/v1/board", "/u/tri")).toBe("/v1/board");
    expect(stripBasePath("/x", "/y")).toBe("/x");
  });

  it("rewrites asset URLs and injects the base path global into index.html", () => {
    const html = '<head><script src="/assets/app.js"></script><link href="/assets/app.css"></head>';
    expect(withBasePath(html, "/u/tri")).toBe(
      '<head><script src="/u/tri/assets/app.js"></script><link href="/u/tri/assets/app.css">' +
        '<script>window.__DRAUGH_BASE_PATH__="/u/tri";</script></head>',
    );
    expect(withBasePath("<head></head>", "/</script>")).toContain('"/\\u003c/script>"');
  });
});
