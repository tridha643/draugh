import { Predicate } from "effect";
import type { IncomingMessage } from "node:http";
import type { Caller } from "../../domain/api.ts";
import { isTailnetOrLoopbackIp } from "../../domain/env.ts";
import { ForbiddenError, UnauthorizedError } from "../../ports/errors.ts";
import { hasScope } from "../auth/grant.ts";
import {
  PUBLIC_READER,
  cookieToken,
  isPublicReadable,
  keyCookieHeader,
  requestScheme,
  safeRedirectLocation,
  validatedHost,
} from "./access.ts";
import type { BaseCtx, CallerCtx } from "./request-context.ts";
import { headerValue } from "./request-params.ts";
import { DEFAULT_SECURITY_HEADERS } from "./responses.ts";
import type { AuthedRoute } from "./route-handlers.ts";
import { viaServe } from "./serve-socket.ts";

const BEARER_RE = /^Bearer\s+(\S+)\s*$/i;

const WHITESPACE_RE = /\s/;

export const bearerToken = (req: IncomingMessage): string | null => {
  const raw = req.headers["authorization"];
  if (!Predicate.isString(raw)) return null;
  if (raw.startsWith("Bearer ") && raw.length > 7 && !WHITESPACE_RE.test(raw.slice(7))) return raw.slice(7);
  const match = BEARER_RE.exec(raw.trim());
  return match?.[1] ?? null;
};

const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

const isAllowedOrigin = (req: IncomingMessage, origin: string, extraOrigins: ReadonlyArray<string> = []): boolean => {
  const parsed = URL.parse(origin);
  if (parsed === null || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return false;
  if (viaServe(req.socket)) return parsed.origin === `https://${validatedHost(req.headers["x-forwarded-host"])}`;
  if (parsed.host.toLowerCase() === headerValue(req, "host")?.toLowerCase()) return true;
  return extraOrigins.includes(parsed.origin);
};

/** Rejects mismatched cross-origin `Origin` headers on WebSocket upgrades and live event streams. */
export const rejectCrossOriginStream = (
  req: IncomingMessage,
  extraOrigins: ReadonlyArray<string> | undefined,
  message: string,
): void => {
  const origin = headerValue(req, "origin");
  if (origin !== null && !isAllowedOrigin(req, origin, extraOrigins)) throw new ForbiddenError({ message });
};

/** WhoIs auth rides on the source IP, so a cross-site page in the human's browser must not reuse it to write. */
export const rejectCrossSite = (req: IncomingMessage, extraOrigins?: ReadonlyArray<string>): void => {
  const origin = headerValue(req, "origin");
  if (SAFE_METHODS.has(req.method ?? "GET") || origin === null) return;
  if (isAllowedOrigin(req, origin, extraOrigins)) return;
  throw new ForbiddenError({ message: "cross-origin writes are not accepted without a bearer token" });
};

export const bearerCaller = async (ctx: CallerCtx, token: string, oauthMcp = false): Promise<Caller> => {
  const agent = await ctx.opts.auth.verifyBearer(token, oauthMcp);
  if (agent === null) throw new UnauthorizedError({ message: "invalid or revoked bearer token; enroll again" });
  return agent;
};

/** WhoIs and the `draugh_key` cookie both ride along on any browser request, so both get the cross-site check. */
const ambientCaller = async (ctx: CallerCtx): Promise<Caller | null> => {
  const { headers, socket } = ctx.req;
  const serve = viaServe(socket);
  const login = headers[ctx.opts.exeDev && !serve ? "x-exedev-email" : "tailscale-user-login"];
  const forwarded = Object.keys(headers).some(
    (key) => key.startsWith("tailscale-") || key.startsWith("x-forwarded-") || key === "forwarded",
  );
  const identity = Predicate.isString(login) ? login : forwarded ? null : undefined;
  const human = await ctx.opts.auth.whois(socket.remoteAddress ?? "", identity, serve);
  const cookie = human === null ? cookieToken(headers.cookie) : null;
  const caller = cookie === null ? human : await ctx.opts.auth.verifyBearer(cookie);
  if (caller !== null) rejectCrossSite(ctx.req, ctx.opts.allowedOrigins);
  return caller;
};

const hookCaller = (ctx: CallerCtx): Promise<Caller | null> =>
  ctx.opts.authenticate === undefined ? Promise.resolve(null) : ctx.opts.authenticate(ctx.req);

/** Hook, then bearer, then WhoIs / cookie; an anonymous `publicRead` GET falls back to `PUBLIC_READER`. */
export const authenticateCaller = async (ctx: CallerCtx, method: string, template: string): Promise<Caller> => {
  const hooked = await hookCaller(ctx);
  if (hooked !== null) return hooked;
  const token = bearerToken(ctx.req);
  if (token !== null) return bearerCaller(ctx, token);
  const ambient = await ambientCaller(ctx);
  if (ambient !== null) return ambient;
  if (isPublicReadable(ctx.opts.publicRead ?? "off", method, template)) return PUBLIC_READER;
  throw new UnauthorizedError({ message: "missing bearer token; request access via /mcp/enroll" });
};

export const authorizeCaller = (auth: AuthedRoute["auth"], caller: Caller): void => {
  if (auth === "authenticated") return;
  if (auth === "human") {
    if (caller.kind !== "human")
      throw new ForbiddenError({ message: "human-only action; agent tokens cannot do this" });
    return;
  }
  if (!hasScope(caller.scopes, auth)) throw new ForbiddenError({ message: `this token lacks the '${auth}' scope` });
};

export const rejectForeignClient = ({ opts, req }: CallerCtx): void => {
  if (opts.tailnetOnly && !viaServe(req.socket) && !isTailnetOrLoopbackIp(String(req.socket.remoteAddress))) {
    throw new UnauthorizedError({ message: "Draugh accepts only tailnet and loopback clients" });
  }
};

/**
 * `GET ...?key=<token>` trades a valid bearer token for an `HttpOnly; SameSite=Lax` `draugh_key` cookie, then
 * redirects to the same URL without `key` so the token never lingers in history or a `Referer`.
 */
export const keyBootstrap = async ({ req, res, url, opts, caches }: BaseCtx, method: string): Promise<boolean> => {
  const key = method === "GET" ? url.searchParams().get("key") : null;
  if (key === null) return false;
  if ((await opts.auth.verifyBearer(key)) === null)
    throw new UnauthorizedError({ message: "invalid or revoked ?key= token" });
  res.writeHead(303, {
    ...DEFAULT_SECURITY_HEADERS,
    Location: safeRedirectLocation(caches.basePath, url.pathname, url.rawQuery),
    "Set-Cookie": keyCookieHeader(key, requestScheme(req, opts.trustProxy) === "https", caches.basePath),
    "Cache-Control": "no-store",
  });
  res.end();
  return true;
};
