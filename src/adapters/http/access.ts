import type { IncomingMessage } from "node:http";
import { Schema } from "effect";
import type { Caller } from "../../domain/api.ts";
import { InstanceId } from "../../domain/board.ts";
import type { PublicReadMode } from "../../domain/env.ts";

/**
 * The anonymous viewer on a `publicRead` deployment: an agent-kind caller with only the `read` scope, so every
 * `write`, `ingest`, `webhooks`, and human-only route still answers `403`.
 */
export const PUBLIC_READER: Caller = {
  kind: "agent",
  instance: Schema.decodeSync(InstanceId)("public@web"),
  scopes: new Set(["read"]),
};

/** Route templates an anonymous `GET` reaches in `publicRead: "board"` mode. */
const BOARD_PUBLIC_TEMPLATES: ReadonlySet<string> = new Set([
  "/v1/board",
  "/v1/cards",
  "/v1/cards/:id",
  "/v1/stream",
  "/v1/ws",
  "/a/:id",
  "/p/:id",
]);

/** Whether an unauthenticated request may fall back to `PUBLIC_READER` for this route. */
export const isPublicReadable = (mode: PublicReadMode, method: string, template: string): boolean => {
  if (mode === "off" || method !== "GET" || template === "/auth/me") return false;
  return mode === "full" || BOARD_PUBLIC_TEMPLATES.has(template);
};

/** The cookie a `?key=<token>` visit sets so later browser requests carry the bearer token. */
export const KEY_COOKIE = "draugh_key";
const KEY_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 90;

/** The `draugh_key` value from the `Cookie` header, or null. */
export const cookieToken = (header: string | undefined | null): string | null => {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [name, value] = part.split("=", 2);
    if (name?.trim() === KEY_COOKIE && value?.trim()) {
      try {
        return decodeURIComponent(value.trim());
      } catch {
        return null;
      }
    }
  }
  return null;
};

/** `HttpOnly; SameSite=Lax` so scripts and cross-site writes never see or send it; `Secure` behind HTTPS. */
export const keyCookieHeader = (
  token: string,
  secure: boolean,
  basePath: string,
  maxAge = KEY_COOKIE_MAX_AGE_SECONDS,
): string =>
  [
    `${KEY_COOKIE}=${encodeURIComponent(token)}`,
    `Path=${basePath === "" ? "/" : basePath}`,
    `Max-Age=${maxAge}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");

/** The query string without `key`, prefixed with `?` when anything is left. */
export const withoutKeyQuery = (rawQuery: string): string => {
  const params = new URLSearchParams(rawQuery);
  params.delete("key");
  const rest = params.toString();
  return rest === "" ? "" : `?${rest}`;
};

const hasControlChar = (value: string): boolean =>
  [...value].some((ch) => {
    const code = ch.charCodeAt(0);
    return code <= 0x1f || code === 0x7f;
  });

/** True only for a strictly origin-relative path starting with a single `/` and never `//`, `/\`, or control chars. */
export const isSafeRelativePath = (path: string): boolean =>
  path.startsWith("/") && !path.startsWith("//") && !path.startsWith("/\\") && !hasControlChar(path);

/**
 * Same-origin redirect target for `?key=` cookie bootstrap: drops `key` and refuses protocol-relative (`//evil.com`)
 * or backslash (`/\evil.com`) paths by falling back to `/`.
 */
export const safeRedirectLocation = (basePath: string, pathname: string, rawQuery: string): string => {
  const safePath = isSafeRelativePath(pathname) ? pathname : "/";
  const combined = `${basePath}${safePath}`;
  const locationPath = isSafeRelativePath(combined) ? combined : "/";
  return `${locationPath}${withoutKeyQuery(rawQuery)}`;
};

const firstToken = (raw: string | ReadonlyArray<string> | undefined): string => {
  const entry = Array.isArray(raw) ? raw[0] : raw;
  if (entry === undefined) return "";
  const comma = entry.indexOf(",");
  return (comma === -1 ? entry : entry.slice(0, comma)).trim().toLowerCase();
};

/** Validates a host header value through `URL.parse` so paths, userinfo, and markup cannot slip through. */
export const validatedHost = (raw: string | ReadonlyArray<string> | undefined): string | null => {
  const host = firstToken(raw);
  const parsed = URL.parse(`http://${host}`);
  return parsed !== null && parsed.host === host ? parsed.host : null;
};

/**
 * The request's scheme: honors `X-Forwarded-Proto` only when `trustProxy` is explicitly enabled; otherwise `"http"`.
 */
export const requestScheme = (req: IncomingMessage, trustProxy = false): "http" | "https" =>
  trustProxy && firstToken(req.headers["x-forwarded-proto"]) === "https" ? "https" : "http";

/**
 * The public origin a browser used: honors validated `X-Forwarded-Host` / `X-Forwarded-Proto` only when
 * `trustProxy` is explicitly enabled; otherwise uses the validated `Host` header (defaulting to `localhost`).
 */
export const publicOrigin = (req: IncomingMessage, trustProxy = false): string => {
  const forwarded = trustProxy ? validatedHost(req.headers["x-forwarded-host"]) : null;
  const host = forwarded ?? validatedHost(req.headers.host) ?? "localhost";
  return `${requestScheme(req, trustProxy)}://${host}`;
};

/** Strips the public `basePath` prefix so routes match whether or not the proxy already removed it. */
export const stripBasePath = (pathname: string, basePath: string): string => {
  if (!pathname.startsWith(basePath)) return pathname;
  const rest = pathname.slice(basePath.length);
  if (rest === "") return "/";
  return rest.startsWith("/") ? rest : pathname;
};

/** Points the built web UI at its public prefix: `/assets/*` URLs plus a `__DRAUGH_BASE_PATH__` global. */
export const withBasePath = (html: string, basePath: string): string =>
  html
    .replaceAll('="/assets/', `="${basePath}/assets/`)
    .replace(
      "</head>",
      `<script>window.__DRAUGH_BASE_PATH__=${JSON.stringify(basePath).replaceAll("<", "\\u003c")};</script></head>`,
    );
