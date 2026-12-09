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
  "/v1/cards/:id",
  "/v1/stream",
  "/v1/ws",
  "/a/:id",
  "/p/:id",
]);

/** Whether an unauthenticated request may fall back to `PUBLIC_READER` for this route. */
export const isPublicReadable = (mode: PublicReadMode, method: string, template: string): boolean => {
  if (mode === "off" || method !== "GET") return false;
  return mode === "full" || BOARD_PUBLIC_TEMPLATES.has(template);
};

/** The cookie a `?key=<token>` visit sets so later browser requests carry the bearer token. */
export const KEY_COOKIE = "draugh_key";
const KEY_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 90;

/** The `draugh_key` value from the `Cookie` header, or null. */
export const cookieToken = (req: IncomingMessage): string | null => {
  const header = req.headers.cookie;
  if (header === undefined) return null;
  for (const part of header.split(";")) {
    const [name, value] = part.split("=", 2);
    if (name?.trim() === KEY_COOKIE && value !== undefined && value.trim() !== "") return value.trim();
  }
  return null;
};

/** `HttpOnly; SameSite=Lax` so scripts and cross-site writes never see or send it; `Secure` behind HTTPS. */
export const keyCookieHeader = (token: string, secure: boolean, basePath: string): string =>
  [
    `${KEY_COOKIE}=${token}`,
    `Path=${basePath === "" ? "/" : basePath}`,
    `Max-Age=${KEY_COOKIE_MAX_AGE_SECONDS}`,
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

/** The request's scheme as the browser saw it: `X-Forwarded-Proto` from a TLS-terminating proxy, else `http`. */
export const requestScheme = (req: IncomingMessage): "http" | "https" => {
  const raw = req.headers["x-forwarded-proto"];
  const first = (Array.isArray(raw) ? raw[0] : raw)?.split(",")[0]?.trim().toLowerCase();
  return first === "https" ? "https" : "http";
};

/** The public origin a browser used, honoring `X-Forwarded-Proto` / `X-Forwarded-Host` from a proxy. */
export const publicOrigin = (req: IncomingMessage): string => {
  const forwarded = req.headers["x-forwarded-host"];
  const host = (Array.isArray(forwarded) ? forwarded[0] : forwarded) ?? req.headers.host ?? "localhost";
  return `${requestScheme(req)}://${host.split(",")[0]?.trim()}`;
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
