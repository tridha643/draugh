import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Duplex, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Option, Predicate, Result, Schema, SchemaIssue } from "effect";
import {
  AGENT_SETUP_MARKDOWN,
  API_ROUTES,
  AckMarkRequest,
  AnnotateRequest,
  ApproveRequest,
  BoardHistoryQuery,
  BoardSnapshotQuery,
  CanvasDrawRequest,
  CardHistoryQuery,
  ConnectCardsRequest,
  CreateMarkRequest,
  DEFAULT_DRAUGH_ORIGIN,
  FocusViewportRequest,
  ForkCardRequest,
  IngestXRequest,
  IssueGrantRequest,
  LLMS_TXT_CONTENT,
  ListMarksQuery,
  MutateCanvasRequest,
  PatchFrameRequest,
  PutCardRequest,
  ReadAnnotationsQuery,
  RegisterWebhookRequest,
  RestoreBoardRequest,
  RevertCardRequest,
  RevokeRequest,
  SetCanvasRequest,
  SetPaletteRequest,
  SubmitFeedbackRequest,
  UpdateMarkRequest,
  httpStatusForError,
  isEphemeralEvent,
  openApiDocument,
  withOrigin,
  type ApiRoute,
  type Caller,
  type DeskApiHandlers,
  type DeskEvent,
  type ValidationIssue,
} from "../../domain/api.ts";
import { UploadAssetRequest, uploadFromEnvelope, type AssetUpload } from "../../domain/assets.ts";
import { parseCardId, parseMarkId, type CardId, type InstanceId, type MarkId } from "../../domain/board.ts";
import { isTailnetOrLoopbackIp, normalizeBasePath, type PublicReadMode } from "../../domain/env.ts";
import { cardMarkdown } from "../../domain/markdown-export.ts";
import {
  BOARD_FIELDS,
  CARD_DETAIL_FIELDS,
  FEED_ITEM_FIELDS,
  MARK_SUMMARY_FIELDS,
  TRACE_STEP_FIELDS,
  WORKSPACE_FIELDS,
  parseFieldMask,
  pickEntries,
  splitCsv,
} from "../../domain/projection.ts";
import {
  CreateBoardRequest,
  CreateProjectRequest,
  DEFAULT_BOARD_ID,
  FeedQuery,
  UpdateBoardRequest,
  UpdateProjectRequest,
  parseBoardId,
  parseProjectId,
  type BoardId,
  type FeedView,
  type ProjectId,
  type WorkspaceHandlers,
  type WorkspaceView,
} from "../../domain/workspace.ts";
import {
  MAX_BODY_BYTES,
  MAX_HOLD_CONNECTIONS,
  ASSET_ENVELOPE_BODY_LIMIT,
  assetBodyLimit,
  isSafeInlineMime,
  mimeEssence,
} from "../../domain/limits.ts";
import { ReadTraceQuery, SyncTraceRequest, type TraceView } from "../../domain/trace.ts";
import type { AnnotationsView, BoardListView, CardDetailView } from "../../domain/views.ts";
import type { AuthHandlers } from "../../ports/auth.ts";
import {
  BadRequestError,
  ForbiddenError,
  InternalError,
  NotFoundError,
  PayloadTooLargeError,
  UnauthorizedError,
  UnavailableError,
  toApiErrorEnvelope,
  type DeskError,
} from "../../ports/errors.ts";
import { REMOTE_SCOPES, callerIdentity, hasScope } from "../auth/grant.ts";
import { oauthChallenge, oauthPaths, publicOAuth, reviewOAuth, type OAuthConfig } from "../auth/oauth.ts";
import { enrollmentRpc } from "../mcp/enrollment.ts";
import { handleMcpLineJson, withMcpBoard } from "../mcp/server.ts";
import { withCardDiagnostics } from "./rich-card.ts";
import { isDeskError } from "../mcp/tools.ts";
import {
  PUBLIC_READER,
  cookieToken,
  isPublicReadable,
  keyCookieHeader,
  publicOrigin,
  requestScheme,
  safeRedirectLocation,
  stripBasePath,
  validatedHost,
  withBasePath,
} from "./access.ts";
import { viaServe } from "./serve-socket.ts";
import { permalinkCsp, permalinkHtml } from "./permalink.ts";
import { DEFAULT_RENDER_TOKEN_TTL_MS, type RenderTokenScope } from "./render-token.ts";
import { kitSummaries } from "./surface-kit.ts";
import {
  compressBody,
  compressCached,
  createLruCache,
  etagMatches,
  isCompressibleExt,
  preferredEncoding,
  strongEtag,
  type CacheStatus,
  type ContentEncoding,
  type EncodedCache,
  type LruCache,
  type LruLimits,
} from "./http-cache.ts";
import {
  CLOSE_FRAME,
  PING_FRAME,
  handshakeResponse,
  hasCloseFrame,
  isWebSocketUpgrade,
  rejectResponse,
  textFrame,
} from "./ws.ts";

export interface DeskHttpServerOptions {
  readonly relayDir?: string | undefined;
  readonly workspace: WorkspaceHandlers;
  readonly auth: AuthHandlers;
  /** Built web UI served at `/` and `/assets/*`. */
  readonly webDistDir?: string;
  readonly tailnetOnly: boolean;
  /** Origin of the `/s/:id` sandbox server, used for card render URLs in `GET /v1/board`. */
  readonly sandboxOrigin: string;
  readonly heartbeatMs?: number;
  /** Anonymous `GET` access; `"off"` (default) keeps every route behind bearer / cookie / WhoIs auth. */
  readonly publicRead?: PublicReadMode;
  /**
   * Hosted-wrapper auth seam, consulted before the built-in bearer / `draugh_key` cookie / WhoIs chain: a
   * `Caller` wins, `null` falls through. The hook owns any cross-site checks for credentials it accepts.
   */
  readonly authenticate?: (req: IncomingMessage) => Promise<Caller | null>;
  /** Public path prefix (`/u/tri`) when mounted below an origin root; stripped from incoming paths. */
  readonly basePath?: string;
  /** Honor `X-Forwarded-Proto` / `X-Forwarded-Host` from a trusted reverse proxy; `false` by default. */
  readonly trustProxy?: boolean;
  /** Read the human from exe.dev's `X-ExeDev-Email` instead of Tailscale Serve's `Tailscale-User-Login`. */
  readonly exeDev?: boolean;
  readonly proxyLogin?: boolean;
  readonly mcpUrl?: string | undefined;
  readonly oauth?: OAuthConfig | undefined;
  /** Also answers `/s/:id` on this origin, for proxies like exe.dev that sign visitors in separately on each port. */
  readonly sandbox?: Server;
  /** Extra origins explicitly allowed for cross-origin WebSockets, event streams, and cookie/WhoIs writes. */
  readonly allowedOrigins?: ReadonlyArray<string>;
  /** Signs short-lived `?rt=` render tokens for `/s/:id` when `publicRead === "off"`. */
  readonly signRenderToken?: (scope: RenderTokenScope) => string;
  /** Render-token lifetime in ms, used to expire cached board snapshots before their tokens lapse. */
  readonly renderTokenTtlMs?: number;
  /** Clock for board-snapshot render-token cache expiry; defaults to `Date.now`. */
  readonly now?: () => number;
}

export interface DeskHttpServer {
  readonly server: Server;
  readonly remoteMcp: Server | undefined;
  /** Open SSE streams plus enrollment long-polls, capped at `MAX_HOLD_CONNECTIONS`. */
  readonly getHeldConnections: () => number;
}

const HOLD_RETRY_AFTER_SECONDS = 5;
const DEFAULT_HEARTBEAT_MS = 15_000;
const MAX_MARK_WAIT_SECONDS = 60;

interface HoldGate {
  readonly count: () => number;
  /**
   * Takes a slot or throws `UnavailableError`; the returned release is idempotent. Check that the client is still
   * connected first: once its `close` event has fired, nothing would release the slot.
   */
  readonly acquire: () => () => void;
}

const createHoldGate = (max: number): HoldGate => {
  let held = 0;
  return {
    count: () => held,
    acquire: () => {
      if (held >= max) {
        throw new UnavailableError({
          message: `held-connection cap (${max}) reached`,
          retryAfterSeconds: HOLD_RETRY_AFTER_SECONDS,
        });
      }
      held += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        held -= 1;
      };
    },
  };
};

interface AgentConnections {
  readonly add: (instance: InstanceId, connection: Writable) => void;
  readonly close: (instance: InstanceId) => void;
}

/** Tokens are checked when a request starts, so a revoke has to cut off whatever the agent still has open. */
export const createAgentConnections = (): AgentConnections => {
  const open = new Map<Writable, InstanceId>();
  return {
    add: (instance, connection) => {
      if (connection.destroyed) return;
      open.set(connection, instance);
      connection.once("close", () => open.delete(connection));
    },
    close: (instance) => {
      for (const [connection, owner] of open) if (owner === instance) connection.destroy();
    },
  };
};

interface ParsedUrl {
  readonly pathname: string;
  readonly rawQuery: string;
  readonly searchParams: () => URLSearchParams;
}

interface StaticCacheEntry {
  readonly bytes: Buffer;
  readonly mtimeMs: number;
  readonly size: number;
  readonly etag: string;
  readonly mime: string;
  readonly compressible: boolean;
  readonly immutable: boolean;
  readonly encoded: EncodedCache;
}

/** One board's serialized `GET /v1/board` body, valid while the store hands back the same `view` and tokens stay fresh. */
interface BoardSnapshotEntry {
  readonly view: BoardListView;
  readonly body: Buffer;
  readonly etag: string;
  readonly expiresAt: number;
  readonly encoded: EncodedCache;
}

/** Write and read-only variants of up to 32 boards, capped at 32 MiB of JSON. */
const BOARD_CACHE_LIMITS: LruLimits = { maxEntries: 64, maxBytes: 32 * 1024 * 1024 };
/** Up to 64 `(boardId, head, limit)` history JSON bodies, capped at 4 MiB. */
const HISTORY_CACHE_LIMITS: LruLimits = { maxEntries: 64, maxBytes: 4 * 1024 * 1024 };
/** Up to 256 `(boardId, cardId, head, limit)` card history JSON bodies, capped at 4 MiB. */
const CARD_HISTORY_CACHE_LIMITS: LruLimits = { maxEntries: 256, maxBytes: 4 * 1024 * 1024 };

interface ServerCaches {
  /** Keyed by `boardId`, or `read:<boardId>` for read-only callers, so switching boards evicts nothing. */
  readonly boards: LruCache<string, BoardSnapshotEntry>;
  /** Keyed by `(boardId, head, limit)` so Activity drawer opens avoid repeated history queries. */
  readonly boardHistory: LruCache<string, Buffer>;
  /** Keyed by `(boardId, cardId, head, limit)` so repeated card history reads skip SQL scans. */
  readonly cardHistory: LruCache<string, Buffer>;
  readonly staticFiles: Map<string, StaticCacheEntry>;
  readonly webDistRoot: string | null;
  /** `normalizeBasePath(opts.basePath)`: `""` at the origin root. */
  readonly basePath: string;
  readonly rewriteIndex: (html: string) => string;
}

interface RequestCtx {
  /** The `?board=` / `X-Desk-Board` board's handlers on authed routes; board `main` on open ones. */
  readonly handlers: DeskApiHandlers & { readonly boardGeneration?: string | undefined };
  readonly boardId: BoardId;
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly url: ParsedUrl;
  readonly params: Readonly<Record<string, string>>;
  readonly opts: DeskHttpServerOptions;
  readonly gate: HoldGate;
  readonly agents: AgentConnections;
  readonly caches: ServerCaches;
}

interface AuthedCtx extends RequestCtx {
  readonly caller: Caller;
}

type OpenRoute = Extract<ApiRoute, { readonly auth: "tailnet" }>;
type AuthedRoute = Exclude<ApiRoute, OpenRoute>;
type OpenRouteHandlers = Partial<Record<OpenRoute["key"], (ctx: RequestCtx) => Promise<void>>>;
type AuthedRouteHandlers = Partial<Record<AuthedRoute["key"], (ctx: AuthedCtx) => Promise<void>>>;

type Route =
  | (Pick<OpenRoute, "method" | "template" | "auth"> & {
      readonly path: RegExp;
      readonly run: (ctx: RequestCtx) => Promise<void>;
    })
  | (Pick<AuthedRoute, "method" | "template" | "auth"> & {
      readonly path: RegExp;
      readonly run: (ctx: AuthedCtx) => Promise<void>;
    });

type ResponseHeaders = Readonly<Record<string, string>>;

const JSON_CONTENT_TYPE = "application/json; charset=utf-8";
const NDJSON_CONTENT_TYPE = "application/x-ndjson; charset=utf-8";
const MARKDOWN_CONTENT_TYPE = "text/markdown; charset=utf-8";
const OPENAPI_JSON_BUF = Buffer.from(JSON.stringify(openApiDocument()), "utf8");
const KITS_JSON_BUF = Buffer.from(JSON.stringify(kitSummaries()), "utf8");
const MCP_NO_STREAM_BUF = Buffer.from(
  JSON.stringify({ error: { code: "bad_request", message: "Draugh MCP is stateless; use POST /mcp" } }),
  "utf8",
);

const DEFAULT_SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
} as const satisfies ResponseHeaders;

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const satisfies ResponseHeaders;

const byteLengthOf = (body: string | Uint8Array): number =>
  body instanceof Uint8Array ? body.byteLength : Buffer.byteLength(body);

const sendResponseBody = (
  res: ServerResponse,
  status: number,
  contentType: string,
  body: string | Uint8Array,
  headers?: ResponseHeaders,
): void => {
  const length = byteLengthOf(body);
  res.writeHead(
    status,
    headers === undefined
      ? { ...DEFAULT_SECURITY_HEADERS, "Content-Type": contentType, "Content-Length": length }
      : { ...DEFAULT_SECURITY_HEADERS, ...headers, "Content-Type": contentType, "Content-Length": length },
  );
  res.end(body);
};

const sendJson = (res: ServerResponse, status: number, payload: unknown, headers?: ResponseHeaders): void =>
  sendResponseBody(res, status, JSON_CONTENT_TYPE, JSON.stringify(payload), headers);

const sendJsonRaw = (res: ServerResponse, status: number, body: string | Uint8Array, headers?: ResponseHeaders): void =>
  sendResponseBody(res, status, JSON_CONTENT_TYPE, body, headers);

const sendNdjson = (res: ServerResponse, items: ReadonlyArray<unknown>): void => {
  res.writeHead(200, { ...DEFAULT_SECURITY_HEADERS, "Content-Type": NDJSON_CONTENT_TYPE });
  for (const item of items) res.write(`${JSON.stringify(item)}\n`);
  res.end();
};

const wantsNdjson = ({ url, req }: Pick<RequestCtx, "url" | "req">): boolean => {
  const format = url.rawQuery === "" ? null : url.searchParams().get("format");
  if (format !== null) {
    if (format === "ndjson") return true;
    if (format === "json") return false;
    throw new BadRequestError({
      message: `unsupported format '${format}'; expected 'json' or 'ndjson'`,
      issues: [{ path: "format", message: "expected 'json' or 'ndjson'" }],
    });
  }
  const accept = headerValue(req, "accept");
  return accept !== null && accept.toLowerCase().includes("application/x-ndjson");
};

const queryFieldMask = (url: ParsedUrl, allowed: ReadonlySet<string>): ReadonlyArray<string> | null => {
  if (url.rawQuery === "") return null;
  const raw = url.searchParams().get("fields");
  if (raw === null) return null;
  const parsed = parseFieldMask(raw, allowed);
  if (!parsed.ok) {
    throw new BadRequestError({ message: parsed.message, issues: [{ path: "fields", message: parsed.message }] });
  }
  return parsed.fields;
};

const projectFields = <T extends WeakKey>(item: T, fields: ReadonlyArray<string>) =>
  pickEntries(Object.entries(item), fields);

const projectListFields = <T extends WeakKey>(
  items: ReadonlyArray<T>,
  fields: ReadonlyArray<string> | null,
): ReadonlyArray<unknown> => (fields === null ? items : items.map((item) => projectFields(item, fields)));

const MAX_BATCH_CARD_IDS = 50;

const parseBatchCardIds = (url: ParsedUrl): ReadonlyArray<CardId> => {
  const raw = url.searchParams().get("ids");
  const parts = raw === null ? [] : splitCsv(raw);
  if (parts.length === 0 || parts.length > MAX_BATCH_CARD_IDS) {
    throw new BadRequestError({
      message: `ids must contain between 1 and ${MAX_BATCH_CARD_IDS} card ids`,
      issues: [{ path: "ids", message: `expected 1..${MAX_BATCH_CARD_IDS} card ids` }],
    });
  }
  const ids: Array<CardId> = [];
  for (const part of parts) {
    const parsed = parseCardId(part);
    if (parsed === null) {
      throw new BadRequestError({
        message: `invalid card id '${part}'`,
        issues: [{ path: "ids", message: `invalid card id '${part}'` }],
      });
    }
    ids.push(parsed);
  }
  return ids;
};

const sendPng = (res: ServerResponse, png: Uint8Array): void => sendResponseBody(res, 200, "image/png", png);

const errorResponseHeaders = (err: DeskError): ResponseHeaders | undefined => {
  switch (err._tag) {
    case "UnavailableError":
      return { "Retry-After": String(err.retryAfterSeconds) };
    case "UnauthorizedError":
      return { "WWW-Authenticate": "Bearer" };
    default:
      return undefined;
  }
};

const sendErrorResponse = (res: ServerResponse, err: unknown, noStore: boolean, resource?: string): void => {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const deskError = isDeskError(err) ? err : new InternalError({ message: "unhandled route error", cause: err });
  const envelope = toApiErrorEnvelope(deskError);
  const extra =
    resource && deskError._tag === "UnauthorizedError"
      ? { "WWW-Authenticate": oauthChallenge(resource) }
      : errorResponseHeaders(deskError);
  const headers = noStore ? { ...NO_STORE_HEADERS, ...extra } : extra;
  sendJson(res, httpStatusForError(envelope.error.code), envelope, headers);
};

const tooLarge = (req: IncomingMessage, maxBytes: number): PayloadTooLargeError => {
  req.resume();
  return new PayloadTooLargeError({ message: `request body exceeds ${maxBytes} bytes` });
};

const toBuffer = (chunk: unknown): Buffer => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));

const EMPTY_BYTES = Buffer.alloc(0);

const readBodyBytes = (req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> => {
  if (Number(req.headers["content-length"] ?? 0) > maxBytes) return Promise.reject(tooLarge(req, maxBytes));
  return new Promise((resolveBody, rejectBody) => {
    let first: Buffer | null = null;
    let rest: Array<Buffer> | null = null;
    let size = 0;
    let overflowed = false;
    const onData = (chunk: unknown): void => {
      if (overflowed) return;
      const buf = toBuffer(chunk);
      size += buf.byteLength;
      if (size > maxBytes) {
        overflowed = true;
        req.off("data", onData);
        rejectBody(tooLarge(req, maxBytes));
        return;
      }
      if (first === null) first = buf;
      else if (rest === null) rest = [first, buf];
      else rest.push(buf);
    };
    req.on("data", onData);
    req.once("error", rejectBody);
    req.once("end", () => {
      if (overflowed) return;
      resolveBody(rest === null ? (first ?? EMPTY_BYTES) : Buffer.concat(rest, size));
    });
  });
};

const readBodyText = async (req: IncomingMessage): Promise<string> => (await readBodyBytes(req)).toString("utf8");

const jsonRecordOf = (value: unknown): Readonly<Record<string, unknown>> =>
  Predicate.isObject(value) && !Array.isArray(value) ? value : {};

const readJsonRecord = async (req: IncomingMessage): Promise<Readonly<Record<string, unknown>>> => {
  const text = await readBodyText(req);
  if (text.trim() === "") return {};
  try {
    return jsonRecordOf(JSON.parse(text));
  } catch {
    throw new BadRequestError({ message: "request body is not valid JSON", issues: [] });
  }
};

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

const pathOf = (path: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined): string =>
  (path ?? []).map((seg) => String(Predicate.isObject(seg) ? seg.key : seg)).join(".");

const decodeRequestInput = <A>(schema: Schema.Decoder<A>, input: unknown, what: string): A => {
  const decoded = Schema.decodeUnknownResult(schema)(input, { errors: "all" });
  if (Result.isSuccess(decoded)) return decoded.success;
  const issues: Array<ValidationIssue> = formatIssues(decoded.failure.issue).issues.map((issue) => ({
    path: pathOf(issue.path),
    message: issue.message,
  }));
  throw new BadRequestError({ message: `${what} failed validation`, issues });
};

const readJsonBody = async <A>(ctx: RequestCtx, schema: Schema.Decoder<A>): Promise<A> =>
  decodeRequestInput(schema, await readJsonRecord(ctx.req), `${ctx.req.method ?? "GET"} ${ctx.url.pathname} body`);

/** The common handler shape: decode the JSON body, call the API with it, answer with the result as JSON. */
const jsonBodyRoute =
  <Ctx extends RequestCtx, A, B>(
    status: number,
    schema: Schema.Decoder<A>,
    call: (req: A, ctx: Ctx) => Promise<B>,
    headers?: ResponseHeaders,
  ) =>
  async (ctx: Ctx): Promise<void> =>
    sendJson(ctx.res, status, await call(await readJsonBody(ctx, schema), ctx), headers);

const headerValue = (req: IncomingMessage, name: string): string | null => {
  const raw = req.headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === undefined || value.trim() === "" ? null : value.trim();
};

const decodePathParam = (raw: string | undefined): string => {
  if (raw === undefined || raw === "") return "";
  if (!raw.includes("%")) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new BadRequestError({ message: "malformed path parameter", issues: [] });
  }
};

const cardIdParam = (ctx: RequestCtx): CardId => {
  const id = parseCardId(decodePathParam(ctx.params["id"]));
  if (id === null)
    throw new BadRequestError({ message: "invalid card id", issues: [{ path: "id", message: "expected a card id" }] });
  return id;
};

const markIdParam = (ctx: RequestCtx): MarkId => {
  const id = parseMarkId(decodePathParam(ctx.params["id"]));
  if (id === null)
    throw new BadRequestError({ message: "invalid mark id", issues: [{ path: "id", message: "expected m<number>" }] });
  return id;
};

const orNotFound = <A>(value: A | null, message: string): A => {
  if (value === null) throw new NotFoundError({ message });
  return value;
};

const NUMERIC_QUERY_KEYS: ReadonlySet<string> = new Set(["since", "limit"]);

/** Query string as a decodable record: `since` / `limit` become numbers, other keys stay strings. */
const queryRecord = (url: ParsedUrl, keys: ReadonlyArray<string>) => {
  if (url.rawQuery === "") return {};
  const params = url.searchParams();
  return Object.fromEntries(
    keys.flatMap((key) => {
      const value = params.get(key);
      if (value === null) return [];
      return [[key, NUMERIC_QUERY_KEYS.has(key) ? Number(value) : value] as const];
    }),
  );
};

const queryFlag = (url: ParsedUrl, key: string): boolean => {
  if (url.rawQuery === "") return false;
  const value = url.searchParams().get(key);
  return value === "1" || value === "true";
};

const nonNegativeInt = (raw: string | null): number => {
  const n = Number(raw ?? 0);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};

const BEARER_RE = /^Bearer\s+(\S+)\s*$/i;
const WHITESPACE_RE = /\s/;

const bearerToken = (req: IncomingMessage): string | null => {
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
const rejectCrossOriginStream = (
  req: IncomingMessage,
  extraOrigins: ReadonlyArray<string> | undefined,
  message: string,
): void => {
  const origin = headerValue(req, "origin");
  if (origin !== null && !isAllowedOrigin(req, origin, extraOrigins)) throw new ForbiddenError({ message });
};

/** WhoIs auth rides on the source IP, so a cross-site page in the human's browser must not reuse it to write. */
const rejectCrossSite = (req: IncomingMessage, extraOrigins?: ReadonlyArray<string>): void => {
  const origin = headerValue(req, "origin");
  if (SAFE_METHODS.has(req.method ?? "GET") || origin === null) return;
  if (isAllowedOrigin(req, origin, extraOrigins)) return;
  throw new ForbiddenError({ message: "cross-origin writes are not accepted without a bearer token" });
};

/** What caller resolution reads: the request and the server options. */
type CallerCtx = Pick<RequestCtx, "req" | "opts">;

const bearerCaller = async (ctx: CallerCtx, token: string, oauthMcp = false): Promise<Caller> => {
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
const authenticateCaller = async (ctx: CallerCtx, method: string, template: string): Promise<Caller> => {
  const hooked = await hookCaller(ctx);
  if (hooked !== null) return hooked;
  const token = bearerToken(ctx.req);
  if (token !== null) return bearerCaller(ctx, token);
  const ambient = await ambientCaller(ctx);
  if (ambient !== null) return ambient;
  if (isPublicReadable(ctx.opts.publicRead ?? "off", method, template)) return PUBLIC_READER;
  throw new UnauthorizedError({ message: "missing bearer token; request access via /mcp/enroll" });
};

const authorizeCaller = (auth: AuthedRoute["auth"], caller: Caller): void => {
  if (auth === "authenticated") return;
  if (auth === "human") {
    if (caller.kind !== "human")
      throw new ForbiddenError({ message: "human-only action; agent tokens cannot do this" });
    return;
  }
  if (!hasScope(caller.scopes, auth)) throw new ForbiddenError({ message: `this token lacks the '${auth}' scope` });
};

const health = async ({ res, handlers, gate }: RequestCtx): Promise<void> =>
  sendJson(res, 200, { ...(await handlers.health()), heldConnections: gate.count() });

/**
 * Origin the client reached Draugh at: validated `Host`, plus `X-Forwarded-Proto` / `X-Forwarded-Host` only when
 * `trustProxy` is explicitly enabled. Rejects malformed hosts so crafted headers cannot inject paths or markup.
 */
const requestOrigin = (req: IncomingMessage, trustProxy = false): string => {
  const forwarded = trustProxy ? validatedHost(req.headers["x-forwarded-host"]) : null;
  const host = forwarded ?? validatedHost(req.headers.host);
  return host === null ? DEFAULT_DRAUGH_ORIGIN : `${requestScheme(req, trustProxy)}://${host}`;
};

/** Agent docs are written against `DEFAULT_DRAUGH_ORIGIN`; serve them with the origin this request used. */
const agentDoc =
  (contentType: string, text: string) =>
  async ({ req, res, opts }: RequestCtx): Promise<void> =>
    sendResponseBody(res, 200, contentType, withOrigin(text, requestOrigin(req, opts.trustProxy)));

const guide = async ({ req, res, handlers, opts }: RequestCtx): Promise<void> => {
  const { markdown } = await handlers.designGuide();
  sendResponseBody(res, 200, MARKDOWN_CONTENT_TYPE, withOrigin(markdown, requestOrigin(req, opts.trustProxy)));
};

/** Collecting an approval replaces the identity's previous token, so its open connections end here. */
const collectAgentGrant = async (ctx: BaseCtx, ...args: Parameters<AuthHandlers["pollEnrollment"]>) => {
  const reply = await ctx.opts.auth.pollEnrollment(...args);
  if (reply.status === "approved") ctx.agents.close(reply.instance);
  return reply;
};

const mcpEnrollment = async (ctx: RequestCtx): Promise<void> => {
  rejectCrossSite(ctx.req, ctx.opts.allowedOrigins);
  const reply = await enrollmentRpc(await readJsonRecord(ctx.req), {
    enroll: ctx.opts.auth.enroll,
    pollEnrollment: async (id, wait = 0) => {
      const release = wait > 0 ? ctx.gate.acquire() : () => undefined;
      const abandoned = new AbortController();
      ctx.res.once("close", () => abandoned.abort());
      try {
        return await collectAgentGrant(ctx, id, wait, abandoned.signal);
      } finally {
        release();
      }
    },
  });
  if (reply !== null) return sendJson(ctx.res, 200, reply, NO_STORE_HEADERS);
  ctx.res.writeHead(202, DEFAULT_SECURITY_HEADERS);
  ctx.res.end();
};

/** `?board=<id>` for every board but `main`, so existing URLs stay unchanged. */
const boardQuery = (boardId: BoardId): string => (boardId === DEFAULT_BOARD_ID ? "" : `?board=${boardId}`);

const activeRenderSigner = (opts: DeskHttpServerOptions): DeskHttpServerOptions["signRenderToken"] =>
  (opts.publicRead ?? "off") === "off" ? opts.signRenderToken : undefined;

const sandboxCardUrl = (
  sandboxOrigin: string,
  boardId: BoardId,
  cardId: CardId,
  signRenderToken: DeskHttpServerOptions["signRenderToken"],
): string => {
  const query = boardQuery(boardId);
  const url = `${sandboxOrigin}/s/${cardId}${query}`;
  if (!signRenderToken) return url;
  const token = signRenderToken({ boardId, cardId });
  return `${url}${query ? "&" : "?"}rt=${encodeURIComponent(token)}`;
};

/** Web UI shape: cards point at their `/s/:id` render URL (`apiUrl` keeps the API path) and `marks` mirrors `openMarks`. */
const boardForWeb = (
  view: BoardListView,
  sandboxOrigin: string,
  boardId: BoardId,
  signRenderToken: DeskHttpServerOptions["signRenderToken"],
) => ({
  ...view,
  cards: view.cards.map((card) => ({
    ...card,
    url: sandboxCardUrl(sandboxOrigin, boardId, card.id, signRenderToken),
    apiUrl: card.url,
  })),
  marks: view.openMarks,
});

const EMPTY_BOARD_QUERY: typeof BoardSnapshotQuery.Type = {};
const EMPTY_CARD_OPTS = {};
const RAW_CARD_OPTS = { raw: true };

const webBoard = (view: BoardListView, opts: DeskHttpServerOptions, boardId: BoardId, readonly: boolean) => {
  const body = boardForWeb(view, opts.sandboxOrigin, boardId, activeRenderSigner(opts));
  return readonly ? { ...body, readonly: true } : body;
};

/** The store memoizes `view` per board state, so reference equality is exact invalidation until render tokens age. */
const boardSnapshot = (
  { caches, opts, boardId }: AuthedCtx,
  view: BoardListView,
  readonly: boolean,
): readonly [BoardSnapshotEntry, CacheStatus] => {
  const now = (opts.now ?? Date.now)();
  const key = readonly ? `read:${boardId}` : boardId;
  const cached = caches.boards.get(key);
  if (cached?.view === view && cached.expiresAt > now) return [cached, "hit"];
  const body = Buffer.from(JSON.stringify(webBoard(view, opts, boardId, readonly)), "utf8");
  const expiresAt =
    activeRenderSigner(opts) === undefined
      ? Number.POSITIVE_INFINITY
      : now + Math.floor((opts.renderTokenTtlMs ?? DEFAULT_RENDER_TOKEN_TTL_MS) / 2);
  const entry: BoardSnapshotEntry = { view, body, etag: strongEtag(body), expiresAt, encoded: {} };
  caches.boards.set(key, entry);
  return [entry, "miss"];
};

/** `private`: the body depends on the caller's scopes; `no-cache`: revalidate with `If-None-Match` every load. */
const BOARD_CACHE_CONTROL = "private, no-cache";

/** Incremental reads still include the canvas. Compress large replies without retaining per-cursor bodies. */
const sendPartialBoard = async ({ req, res }: AuthedCtx, payload: unknown) => {
  const body = Buffer.from(JSON.stringify(payload));
  const headers = { "Cache-Control": BOARD_CACHE_CONTROL, Vary: "Accept-Encoding" };
  const encoding = body.length < 1024 ? null : preferredEncoding(headerValue(req, "accept-encoding"));
  if (encoding === null) return sendJsonRaw(res, 200, body, headers);
  sendJsonRaw(res, 200, await compressBody(body, encoding), { ...headers, "Content-Encoding": encoding });
};

const board = async (ctx: AuthedCtx): Promise<void> => {
  const { url, req, res, opts, caller, handlers, boardId } = ctx;
  const query =
    url.rawQuery === ""
      ? EMPTY_BOARD_QUERY
      : decodeRequestInput(BoardSnapshotQuery, queryRecord(url, ["since"]), "board query");
  const fields = queryFieldMask(url, BOARD_FIELDS);
  const view = await handlers.snapshot(query, caller);
  const readonly = !caller.scopes.has("write");
  if (fields !== null || query.since !== undefined) {
    const payload = webBoard(view, opts, boardId, readonly);
    return sendPartialBoard(ctx, fields === null ? payload : projectFields(payload, fields));
  }
  const [snapshot, status] = boardSnapshot(ctx, view, readonly);
  const headers = {
    ETag: snapshot.etag,
    "Cache-Control": BOARD_CACHE_CONTROL,
    "X-Desk-Cache": status,
    Vary: "Accept-Encoding",
  };
  if (etagMatches(headerValue(req, "if-none-match"), snapshot.etag)) {
    res.writeHead(304, { ...DEFAULT_SECURITY_HEADERS, ...headers });
    res.end();
    return;
  }
  const encoding = preferredEncoding(headerValue(req, "accept-encoding"));
  const body = encoding === null ? snapshot.body : await compressCached(snapshot.body, encoding, snapshot.encoded);
  sendJsonRaw(res, 200, body, encoding === null ? headers : { ...headers, "Content-Encoding": encoding });
};

const memoJsonBuf = <T extends WeakKey>(): ((value: T) => Buffer) => {
  const cache = new WeakMap<T, Buffer>();
  return (value: T): Buffer => {
    const cached = cache.get(value);
    if (cached !== undefined) return cached;
    const buf = Buffer.from(JSON.stringify(value), "utf8");
    cache.set(value, buf);
    return buf;
  };
};

const cardDetailBuf = memoJsonBuf<CardDetailView>();
const traceBuf = memoJsonBuf<TraceView>();
const workspaceBuf = memoJsonBuf<WorkspaceView>();
const feedBuf = memoJsonBuf<FeedView>();
const annotationsBuf = memoJsonBuf<AnnotationsView>();
const marksBuf = memoJsonBuf<Awaited<ReturnType<DeskApiHandlers["listMarks"]>>>();

const MAX_MARKDOWN_URLS = 8;
const cardMarkdownCache = new WeakMap<CardDetailView, Map<string, Buffer>>();

const cardMarkdownBuf = (detail: CardDetailView, liveUrl: string): Buffer => {
  let byUrl = cardMarkdownCache.get(detail);
  const cached = byUrl?.get(liveUrl);
  if (cached !== undefined) return cached;
  const buf = Buffer.from(cardMarkdown(detail, { liveUrl }), "utf8");
  if (byUrl === undefined) {
    byUrl = new Map();
    cardMarkdownCache.set(detail, byUrl);
  }
  if (byUrl.size < MAX_MARKDOWN_URLS) byUrl.set(liveUrl, buf);
  return buf;
};

const getCards = async (ctx: AuthedCtx): Promise<void> => {
  const ids = parseBatchCardIds(ctx.url);
  const fields = queryFieldMask(ctx.url, CARD_DETAIL_FIELDS);
  const ndjson = wantsNdjson(ctx);
  const opts = queryFlag(ctx.url, "raw") ? RAW_CARD_OPTS : EMPTY_CARD_OPTS;
  const batch = await ctx.handlers.getCards(ids, opts, ctx.caller);
  const items = projectListFields(batch.items, fields);
  if (ndjson) return sendNdjson(ctx.res, items);
  sendJson(ctx.res, 200, { items, missing: batch.missing });
};

const getCard = async (ctx: AuthedCtx): Promise<void> => {
  const id = cardIdParam(ctx);
  if (ctx.url.rawQuery !== "" && queryFlag(ctx.url, "png"))
    return sendPng(ctx.res, orNotFound(await ctx.handlers.getCardPng(id), `card ${id} has no PNG`));
  const fields = queryFieldMask(ctx.url, CARD_DETAIL_FIELDS);
  const opts = ctx.url.rawQuery !== "" && queryFlag(ctx.url, "raw") ? RAW_CARD_OPTS : EMPTY_CARD_OPTS;
  const detail = orNotFound(await ctx.handlers.getCard(id, opts, ctx.caller), `card ${id} not found`);
  const headers = { "X-Desk-Base-Version": detail.baseVersion };
  if (fields !== null) return sendJson(ctx.res, 200, projectFields(detail, fields), headers);
  sendJsonRaw(ctx.res, 200, cardDetailBuf(detail), headers);
};

/** Portable Markdown of the full card body; an `html` card links back to its live `/s/:id` render. */
const getCardMarkdown = async (ctx: AuthedCtx): Promise<void> => {
  const id = cardIdParam(ctx);
  const detail = orNotFound(await ctx.handlers.getCard(id, RAW_CARD_OPTS, ctx.caller), `card ${id} not found`);
  const liveUrl = `${ctx.opts.sandboxOrigin}/s/${id}${boardQuery(ctx.boardId)}`;
  sendResponseBody(ctx.res, 200, "text/markdown; charset=utf-8", cardMarkdownBuf(detail, liveUrl));
};

const ETAG_QUOTES_RE = /^(?:W\/)?"?([^"]*)"?$/;

/** `If-None-Match: *` means create-only; `If-Match` carries the baseVersion (optionally ETag-quoted). */
const preconditionFields = (req: IncomingMessage) => {
  if (headerValue(req, "if-none-match") === "*") return { baseVersion: null };
  const ifMatch = headerValue(req, "if-match");
  return ifMatch === null ? {} : { baseVersion: ETAG_QUOTES_RE.exec(ifMatch)?.[1] ?? ifMatch };
};

const idempotencyFields = (req: IncomingMessage) => {
  const key = headerValue(req, "idempotency-key");
  return key === null ? {} : { idempotencyKey: key };
};

const putCard = async (ctx: AuthedCtx): Promise<void> => {
  const id = cardIdParam(ctx);
  const merged = {
    ...jsonRecordOf(await readJsonRecord(ctx.req)),
    ...preconditionFields(ctx.req),
    ...idempotencyFields(ctx.req),
  };
  if (!("baseVersion" in merged)) {
    throw new BadRequestError({
      message: "send If-Match: <baseVersion> to update, or If-None-Match: * to create",
      issues: [{ path: "baseVersion", message: "missing precondition" }],
    });
  }
  const req = decodeRequestInput(PutCardRequest, merged, "card write");
  sendJson(ctx.res, 200, await ctx.handlers.putCard(id, req, ctx.caller, withCardDiagnostics));
};

const patchFrame = async (ctx: AuthedCtx): Promise<void> => {
  const id = cardIdParam(ctx);
  const req = decodeRequestInput(PatchFrameRequest, await readJsonRecord(ctx.req), "frame patch");
  sendJson(ctx.res, 200, orNotFound(await ctx.handlers.patchCardFrame(id, req, ctx.caller), `card ${id} not found`));
};

const deleteCard = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.handlers.deleteCard(cardIdParam(ctx), ctx.caller));

const cardHistory = async (ctx: AuthedCtx): Promise<void> => {
  const id = cardIdParam(ctx);
  const query = decodeRequestInput(CardHistoryQuery, queryRecord(ctx.url, ["limit"]), "history query");
  if (wantsNdjson(ctx)) {
    const revisions = orNotFound(await ctx.handlers.cardHistory(id, query), `card ${id} not found`);
    return sendNdjson(ctx.res, revisions);
  }
  const { head } = await ctx.handlers.snapshot(EMPTY_BOARD_QUERY, ctx.caller);
  const key = `${ctx.boardId}:${id}:${String(head)}:${String(query.limit)}`;
  const cached = ctx.caches.cardHistory.get(key);
  if (cached !== undefined) return sendJsonRaw(ctx.res, 200, cached);
  const revisions = orNotFound(await ctx.handlers.cardHistory(id, query), `card ${id} not found`);
  const body = Buffer.from(JSON.stringify({ id, revisions }), "utf8");
  ctx.caches.cardHistory.set(key, body);
  sendJsonRaw(ctx.res, 200, body);
};

const withIdempotencyHeader = async (ctx: AuthedCtx): Promise<Readonly<Record<string, unknown>>> => ({
  ...jsonRecordOf(await readJsonRecord(ctx.req)),
  ...idempotencyFields(ctx.req),
});

const revertCard = async (ctx: AuthedCtx): Promise<void> => {
  const req = decodeRequestInput(RevertCardRequest, await withIdempotencyHeader(ctx), "revert");
  sendJson(ctx.res, 200, await ctx.handlers.revertCard(req, ctx.caller));
};

const forkCard = async (ctx: AuthedCtx): Promise<void> => {
  const body = { ...(await withIdempotencyHeader(ctx)), sourceId: cardIdParam(ctx) };
  sendJson(ctx.res, 200, await ctx.handlers.forkCard(decodeRequestInput(ForkCardRequest, body, "fork"), ctx.caller));
};

const edgeRoute =
  (action: "connect" | "disconnect") =>
  async (ctx: AuthedCtx): Promise<void> => {
    const req = decodeRequestInput(ConnectCardsRequest, { ...(await readJsonRecord(ctx.req)), action }, "edge");
    sendJson(ctx.res, 200, await ctx.handlers.connectCards(req, ctx.caller));
  };

const boardHistory = async (ctx: AuthedCtx): Promise<void> => {
  const query = decodeRequestInput(BoardHistoryQuery, queryRecord(ctx.url, ["limit"]), "board history query");
  if (wantsNdjson(ctx)) return sendNdjson(ctx.res, await ctx.handlers.boardHistory(query, ctx.caller));
  const { head } = await ctx.handlers.snapshot(EMPTY_BOARD_QUERY, ctx.caller);
  const key = `${ctx.boardId}:${String(head)}:${String(query.limit)}`;
  const cached = ctx.caches.boardHistory.get(key);
  if (cached !== undefined) return sendJsonRaw(ctx.res, 200, cached, { "X-Desk-Cache": "hit" });
  const body = Buffer.from(JSON.stringify({ snapshots: await ctx.handlers.boardHistory(query, ctx.caller) }), "utf8");
  ctx.caches.boardHistory.set(key, body);
  sendJsonRaw(ctx.res, 200, body, { "X-Desk-Cache": "miss" });
};

const readTrace = async (ctx: AuthedCtx): Promise<void> => {
  const query = decodeRequestInput(ReadTraceQuery, queryRecord(ctx.url, ["limit", "cursor"]), "trace query");
  const fields = queryFieldMask(ctx.url, TRACE_STEP_FIELDS);
  const ndjson = wantsNdjson(ctx);
  const view = await ctx.handlers.readTrace(query, ctx.caller);
  if (ndjson) return sendNdjson(ctx.res, projectListFields(view.steps, fields));
  if (fields !== null) return sendJson(ctx.res, 200, { ...view, steps: projectListFields(view.steps, fields) });
  sendJsonRaw(ctx.res, 200, traceBuf(view));
};

const ingestX = async (ctx: AuthedCtx): Promise<void> => {
  const req = decodeRequestInput(IngestXRequest, await withIdempotencyHeader(ctx), "ingest");
  sendJson(ctx.res, 200, await ctx.handlers.ingestX(req, ctx.caller));
};

/** Fractional seconds clamped to `0..max`; anything unparseable means no wait. */
const waitSecondsOf = (raw: string, max: number): number => Math.min(Math.max(Number(raw) || 0, 0), max);

/** `?wait=N` long-polls for undelivered marks, holding a connection slot until it settles or the client leaves. */
const waitForFeedback = async ({ res, handlers, caller, gate }: AuthedCtx, raw: string): Promise<void> => {
  if (res.destroyed) return;
  const release = gate.acquire();
  const abandoned = new AbortController();
  res.on("close", () => abandoned.abort());
  try {
    sendJson(
      res,
      200,
      await handlers.waitForFeedback(waitSecondsOf(raw, MAX_MARK_WAIT_SECONDS), caller, abandoned.signal),
    );
  } finally {
    release();
  }
};

const listMarks = async (ctx: AuthedCtx): Promise<void> => {
  const { url, res, handlers, caller } = ctx;
  const wait = url.rawQuery === "" ? null : url.searchParams().get("wait");
  if (wait !== null) return waitForFeedback(ctx, wait);
  const query = decodeRequestInput(
    ListMarksQuery,
    queryRecord(url, ["status", "cardId", "since", "limit", "authorKind", "cursor"]),
    "marks query",
  );
  const fields = queryFieldMask(url, MARK_SUMMARY_FIELDS);
  const ndjson = wantsNdjson(ctx);
  const page = await handlers.listMarks(query, caller);
  if (ndjson) return sendNdjson(res, projectListFields(page.items, fields));
  if (fields !== null) return sendJson(res, 200, { ...page, items: projectListFields(page.items, fields) });
  sendJsonRaw(res, 200, marksBuf(page));
};

const createMark = async (ctx: AuthedCtx): Promise<void> => {
  const req = decodeRequestInput(CreateMarkRequest, await withIdempotencyHeader(ctx), "mark");
  sendJson(ctx.res, 201, await ctx.handlers.createMark(req, ctx.caller));
};

/** The local T3 relay is the only writer. Never expose a thread id, binding, or delivery marker. */
const relayStatus = ({ opts, boardId, handlers }: AuthedCtx, seq: number) => {
  if (opts.relayDir === undefined) return "saved";
  const generation = boardId === DEFAULT_BOARD_ID ? DEFAULT_BOARD_ID : (handlers.boardGeneration ?? null);
  try {
    using db = new DatabaseSync(resolve(opts.relayDir, "routes.sqlite"), { readOnly: true });
    const row = db
      .prepare(`SELECT coalesce(d.status, CASE WHEN r.cursor>=? THEN 'blocked' ELSE 'saved' END) AS status
      FROM routes r LEFT JOIN deliveries d ON r.binding=d.binding AND d.seq=?
      WHERE r.board=? AND r.generation=?`)
      .get(seq, seq, boardId, generation);
    return row === undefined ? "blocked" : row["status"];
  } catch {
    return "blocked";
  }
};

const feedbackStatus = async (ctx: AuthedCtx): Promise<void> => {
  const seq = nonNegativeInt(ctx.url.searchParams().get("seq"));
  if (!seq) throw new BadRequestError({ message: "expected positive review seq", issues: [] });
  const page = await ctx.handlers.replayEvents(seq - 1, ctx.caller, "reviews");
  const event = page.events[0];
  if (event?.seq !== seq || event.type !== "review.submitted") throw new NotFoundError({ message: "review not found" });
  sendJson(ctx.res, 200, { status: relayStatus(ctx, seq) }, NO_STORE_HEADERS);
};

const markCrop = async (ctx: AuthedCtx): Promise<void> => {
  const id = markIdParam(ctx);
  sendPng(ctx.res, orNotFound(await ctx.handlers.getMarkCropPng(id), `mark ${id} not found`));
};

const replyMark = async (ctx: AuthedCtx): Promise<void> => {
  const id = markIdParam(ctx);
  const req = await readJsonBody(ctx, AckMarkRequest);
  sendJson(ctx.res, 200, orNotFound(await ctx.handlers.ackMark(id, req, ctx.caller), `mark ${id} not found`));
};

const updateMark = async (ctx: AuthedCtx): Promise<void> => {
  const id = markIdParam(ctx);
  const req = await readJsonBody(ctx, UpdateMarkRequest);
  sendJson(ctx.res, 200, orNotFound(await ctx.handlers.updateMark(id, req, ctx.caller), `mark ${id} not found`));
};

const resolveMark = async (ctx: AuthedCtx): Promise<void> => {
  const id = markIdParam(ctx);
  sendJson(ctx.res, 200, orNotFound(await ctx.handlers.resolveMark(id, ctx.caller), `mark ${id} not found`));
};

const setPalette = jsonBodyRoute(200, SetPaletteRequest, (req, ctx: AuthedCtx) =>
  ctx.handlers.setPalette(req, ctx.caller),
);

const AnnotationParams = Schema.Struct({
  ...ReadAnnotationsQuery.fields,
  ids: Schema.optionalKey(Schema.fromJsonString(ReadAnnotationsQuery.fields.ids)),
  bounds: Schema.optionalKey(Schema.fromJsonString(ReadAnnotationsQuery.fields.bounds)),
});

const annotations = async ({ url, res, handlers, caller }: AuthedCtx): Promise<void> => {
  const record = {
    ...queryRecord(url, ["cardId", "ids", "bounds", "limit"]),
    ...(queryFlag(url, "includeResolved") ? { includeResolved: true } : {}),
  };
  sendJsonRaw(
    res,
    200,
    annotationsBuf(
      await handlers.readAnnotations(decodeRequestInput(AnnotationParams, record, "annotations query"), caller),
    ),
  );
};

const deleteWebhook = async (ctx: AuthedCtx): Promise<void> => {
  const id = decodePathParam(ctx.params["id"]);
  const out = await ctx.handlers.deleteWebhook(id, ctx.caller);
  if (!out.deleted) throw new NotFoundError({ message: `webhook ${id} not found` });
  sendJson(ctx.res, 200, out);
};

const loginProvider = ({ req, opts, caller }: AuthedCtx): string => {
  if (caller.kind === "agent") return "token";
  if (viaServe(req.socket)) return "tailscale";
  if (opts.exeDev) return "exe.dev";
  return caller.instance === "local@loopback" ? "local" : "tailscale";
};

const grants = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, { grants: await ctx.opts.auth.listGrants(ctx.caller) }, NO_STORE_HEADERS);

/** A revoke that can't be saved still stops the token, so the agent is cut off either way. */
const revokeAgent = (req: typeof RevokeRequest.Type, { opts, agents, caller }: AuthedCtx) =>
  opts.auth.revoke(req, caller).finally(() => {
    agents.close(req.instance);
    return opts.workspace.dropWebhooks(req.instance);
  });

const projectIdParam = (ctx: RequestCtx): ProjectId => {
  const raw = decodePathParam(ctx.params["id"]);
  return orNotFound(parseProjectId(raw), `project ${raw} not found`);
};

const boardIdParam = (ctx: RequestCtx): BoardId => {
  const raw = decodePathParam(ctx.params["id"]);
  return orNotFound(parseBoardId(raw), `board ${raw} not found`);
};

const workspace = async (ctx: AuthedCtx): Promise<void> => {
  const fields = queryFieldMask(ctx.url, WORKSPACE_FIELDS);
  const view = await ctx.opts.workspace.view(ctx.caller);
  if (fields !== null) return sendJson(ctx.res, 200, projectFields(view, fields));
  sendJsonRaw(ctx.res, 200, workspaceBuf(view));
};

const feed = async (ctx: AuthedCtx): Promise<void> => {
  const query = decodeRequestInput(FeedQuery, queryRecord(ctx.url, ["limit", "cursor"]), "feed query");
  const fields = queryFieldMask(ctx.url, FEED_ITEM_FIELDS);
  const ndjson = wantsNdjson(ctx);
  const view = await ctx.opts.workspace.feed(query, ctx.caller);
  if (ndjson) return sendNdjson(ctx.res, projectListFields(view.items, fields));
  if (fields !== null) return sendJson(ctx.res, 200, { ...view, items: projectListFields(view.items, fields) });
  sendJsonRaw(ctx.res, 200, feedBuf(view));
};

const deleteProject = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.opts.workspace.deleteProject(projectIdParam(ctx), ctx.caller));

const deleteBoard = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.opts.workspace.deleteBoard(boardIdParam(ctx), ctx.caller));

const sseFrameCache = new WeakMap<DeskEvent, Buffer>();
const wsFrameCache = new WeakMap<DeskEvent, Buffer>();

/**
 * Only saved events carry an `id:`. An ephemeral event can overtake the saved event whose `seq` it shares, so it must
 * never move a client's `Last-Event-ID`. Neither may `workspace.updated`, whose `seq` is 0.
 */
export const formatSseFrame = (event: DeskEvent): Buffer => {
  const cached = sseFrameCache.get(event);
  if (cached !== undefined) return cached;
  const frame = Buffer.from(
    `${event.seq === 0 || isEphemeralEvent(event) ? "" : `id: ${event.seq}\n`}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
    "utf8",
  );
  sseFrameCache.set(event, frame);
  return frame;
};

/** Shared RFC 6455 text frame for one broadcast event, serialized once across every WS subscriber. */
export const formatWsFrame = (event: DeskEvent): Buffer => {
  const cached = wsFrameCache.get(event);
  if (cached !== undefined) return cached;
  const frame = textFrame(JSON.stringify(event));
  wsFrameCache.set(event, frame);
  return frame;
};

/** `Last-Event-ID` (set by EventSource on reconnect) wins over a stale `?since=` when it is newer. */
const streamSince = (ctx: Pick<RequestCtx, "url" | "req">): number => {
  const querySince = ctx.url.rawQuery === "" ? null : ctx.url.searchParams().get("since");
  return Math.max(nonNegativeInt(querySince), nonNegativeInt(headerValue(ctx.req, "last-event-id")));
};

/** One live feed (SSE or WebSocket): what it subscribes to and how it writes each event. */
interface LiveFeed {
  readonly handlers: Pick<DeskApiHandlers, "subscribeEvents">;
  readonly caller: Caller;
  readonly since: number;
  readonly write: (event: DeskEvent) => void;
  readonly onClose: (listener: () => void) => void;
}

export const pumpEvents = (feed: LiveFeed): Promise<void> =>
  new Promise((done) => {
    const events = feed.handlers
      .subscribeEvents(feed.since, feed.caller, { includeSelf: feed.caller.kind === "human" })
      [Symbol.asyncIterator]();
    let stopped = false;
    const stop = (): void => {
      if (stopped) return;
      stopped = true;
      Promise.resolve(events.return?.()).catch(() => undefined);
      done();
    };
    feed.onClose(stop);
    void (async () => {
      try {
        for (;;) {
          const next = await events.next();
          if (stopped || next.done === true) break;
          feed.write(next.value);
        }
      } catch {
        // Stream errored; finally closes the subscription.
      } finally {
        stop();
      }
    })();
  });

const stream = async (ctx: AuthedCtx): Promise<void> => {
  rejectCrossOriginStream(ctx.req, ctx.opts.allowedOrigins, "cross-origin event streams are not accepted");
  if (ctx.res.destroyed) return;
  const release = ctx.gate.acquire();
  ctx.res.writeHead(200, {
    ...DEFAULT_SECURITY_HEADERS,
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  ctx.res.write("retry: 3000\n: connected\n\n");
  const heartbeat = setInterval(() => ctx.res.write(": heartbeat\n\n"), ctx.opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
  try {
    await pumpEvents({
      handlers: ctx.handlers,
      caller: ctx.caller,
      since: streamSince(ctx),
      write: (event) => ctx.res.write(formatSseFrame(event)),
      onClose: (listener) => {
        ctx.res.once("close", listener);
      },
    });
  } finally {
    clearInterval(heartbeat);
    release();
    ctx.res.end();
  }
};

const LIVE_SOCKET_PATH = "/v1/ws";

/** Everything an upgrade needs: the raw socket replaces `ServerResponse`. */
interface UpgradeCtx extends Pick<RequestCtx, "req" | "url" | "opts" | "gate" | "agents"> {
  readonly socket: Duplex;
}

/** Same JSON events as `/v1/stream`, one text frame each, with ping frames as the heartbeat. */
const pumpSocket = async (ctx: UpgradeCtx, handlers: DeskApiHandlers, caller: Caller): Promise<void> => {
  const { socket } = ctx;
  socket.on("data", (chunk: Buffer) => {
    if (hasCloseFrame(chunk)) socket.end(CLOSE_FRAME);
  });
  const heartbeat = setInterval(() => socket.write(PING_FRAME), ctx.opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
  try {
    await pumpEvents({
      handlers,
      caller,
      since: streamSince(ctx),
      write: (event) => socket.write(formatWsFrame(event)),
      onClose: (listener) => {
        socket.once("close", listener);
      },
    });
  } finally {
    clearInterval(heartbeat);
    socket.end();
  }
};

/** `GET /v1/ws` upgrade: the `/v1/stream` auth, board scope, and hold-slot rules over RFC 6455 frames. */
const openLiveSocket = async (ctx: UpgradeCtx): Promise<void> => {
  rejectForeignClient(ctx);
  if (ctx.url.pathname !== LIVE_SOCKET_PATH || !isWebSocketUpgrade(ctx.req))
    throw new NotFoundError({ message: `route not found: upgrade ${ctx.url.pathname}` });
  const key = headerValue(ctx.req, "sec-websocket-key");
  if (key === null) throw new BadRequestError({ message: "missing Sec-WebSocket-Key", issues: [] });
  rejectCrossOriginStream(ctx.req, ctx.opts.allowedOrigins, "cross-origin WebSocket upgrades are not accepted");
  const caller = await authenticateCaller(ctx, "GET", LIVE_SOCKET_PATH);
  if (caller.kind === "agent") ctx.agents.add(caller.instance, ctx.socket);
  authorizeCaller("read", caller);
  const { handlers } = await boardScope(ctx);
  if (ctx.socket.destroyed) return;
  const release = ctx.gate.acquire();
  ctx.socket.write(handshakeResponse(key));
  try {
    await pumpSocket(ctx, handlers, caller);
  } finally {
    release();
  }
};

const rejectSocket = (socket: Duplex, err: unknown): void => {
  const deskError = isDeskError(err) ? err : new InternalError({ message: "unhandled upgrade error", cause: err });
  const envelope = toApiErrorEnvelope(deskError);
  const status = httpStatusForError(envelope.error.code);
  socket.end(rejectResponse(status, JSON.stringify(envelope), errorResponseHeaders(deskError)));
};

const answerMcpRequest = async (
  ctx: Pick<AuthedCtx, "req" | "res" | "opts" | "gate" | "boardId" | "caller">,
): Promise<void> => {
  const abandoned = new AbortController();
  ctx.res.once("close", () => abandoned.abort());
  if (ctx.caller.apiOnly) throw new ForbiddenError({ message: "This token is for the HTTP API only" });
  // exe.dev has its own MCP sign-in. It adds the owner's email, so an agent using it would act as the owner.
  if (ctx.opts.exeDev && ctx.caller.kind === "human")
    throw new ForbiddenError({ message: "An exe.dev sign-in acts as you. Connect agents with a Draugh token." });
  const handle = (line: string) =>
    handleMcpLineJson(line, ctx.opts.workspace, ctx.caller, {
      acquireHold: ctx.gate.acquire,
      signal: abandoned.signal,
    });
  const run = withMcpBoard(handle, ctx.boardId);
  const response = await run(await readBodyText(ctx.req));
  if (response !== null) return sendJsonRaw(ctx.res, 200, response);
  ctx.res.writeHead(202, DEFAULT_SECURITY_HEADERS);
  ctx.res.end();
};

const refuseMcpStream = async ({ res }: Pick<RequestCtx, "res">): Promise<void> =>
  sendJsonRaw(res, 405, MCP_NO_STREAM_BUF, { Allow: "POST" });

const remoteCaller = async (ctx: CallerCtx, token: string) => {
  const caller = await bearerCaller(ctx, token, ctx.req.url === "/mcp");
  if (caller.kind !== "agent" || !caller.remoteMcp)
    throw new ForbiddenError({ message: "This grant does not allow remote access" });
  authorizeCaller("read", caller);
  if ([...caller.scopes].some((s) => !REMOTE_SCOPES.has(s)))
    throw new ForbiddenError({ message: "Only read, write and edit scopes are accepted here" });
  return caller;
};

/** The remote listener never serves the UI or authenticates a cookie, proxy header or URL key. */
const REMOTE_API_ROUTES = new Set([
  "GET /auth/me",
  "GET /v1/board",
  "GET /v1/workspace",
  "GET /v1/marks",
  "GET /v1/cards/:id",
  "PUT /v1/cards/:id",
  "POST /v1/marks/:id/reply",
]);

const remoteApi = async (ctx: BaseCtx, token: string): Promise<void> => {
  const query = ctx.url.searchParams();
  if (query.has("key") || query.has("png")) throw new NotFoundError({ message: "route not found" });
  const method = ctx.req.method ?? "GET";
  const found = matchRoute(method, ctx.url.pathname);
  if (!found || found.route.auth === "tailnet" || !REMOTE_API_ROUTES.has(method + " " + found.route.template))
    throw new NotFoundError({ message: "route not found" });
  const caller = await remoteCaller(ctx, token);
  ctx.agents.add(caller.instance, ctx.res);
  authorizeCaller(found.route.auth, caller);
  const scope = await boardScope(ctx);
  if (found.route.template === "/v1/board")
    return sendJson(ctx.res, 200, await scope.handlers.snapshot({}, caller), NO_STORE_HEADERS);
  return found.route.run({ ...ctx, ...scope, caller, params: found.params });
};

const sendOAuthReply = async (res: ServerResponse, reply: Response) => {
  sendResponseBody(res, reply.status, JSON_CONTENT_TYPE, await reply.text(), {
    ...NO_STORE_HEADERS,
    ...Object.fromEntries(reply.headers),
    "Referrer-Policy": "no-referrer",
  });
};

const oauthEndpoint = async (ctx: BaseCtx) => {
  const config = ctx.opts.oauth;
  if (!config) return false;
  const { req, res } = ctx;
  const url = new URL(req.url ?? "/", config.resource);
  if (!oauthPaths.has(url.pathname) || url.origin !== new URL(config.resource).origin) return false;
  const body = req.method === "POST" ? (await readBodyBytes(req, 16384)).toString("utf8") : "";
  const reply = await publicOAuth(
    config,
    { pollEnrollment: (id) => collectAgentGrant(ctx, id) },
    req.method ?? "GET",
    url,
    mimeEssence(headerValue(req, "content-type") ?? ""),
    body,
  );
  await sendOAuthReply(res, reply);
  return true;
};

const answerRemoteAgent = async (ctx: BaseCtx): Promise<void> => {
  const { req, res } = ctx;
  const origin = headerValue(req, "origin");
  if (origin !== null && origin + "/mcp" !== ctx.opts.mcpUrl)
    throw new ForbiddenError({ message: "Unexpected agent origin" });
  if (await oauthEndpoint(ctx)) return;
  const token = bearerToken(req) ?? "";
  if (req.url?.startsWith("/agent/")) return remoteApi(ctx, token);
  if (req.url !== "/mcp") throw new NotFoundError({ message: "route not found" });
  if (req.method !== "POST") return refuseMcpStream(ctx);
  const caller = await remoteCaller(ctx, token);
  ctx.agents.add(caller.instance, res);
  return answerMcpRequest({ ...ctx, caller, boardId: DEFAULT_BOARD_ID });
};

const MIME_BY_EXT = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".avif", "image/avif"],
  [".svg", "image/svg+xml"],
  [".ico", "image/x-icon"],
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".jsonl", "application/x-ndjson; charset=utf-8"],
  [".map", "application/json; charset=utf-8"],
  [".txt", "text/plain; charset=utf-8"],
  [".csv", "text/csv; charset=utf-8"],
  [".ndjson", "application/x-ndjson"],
  [".woff2", "font/woff2"],
  [".mp4", "video/mp4"],
  [".webm", "video/webm"],
  [".mov", "video/quicktime"],
  [".pdf", "application/pdf"],
]);

const mimeTypeOf = (name: string): string => MIME_BY_EXT.get(extname(name).toLowerCase()) ?? "application/octet-stream";

const MAX_STATIC_CACHE_ENTRIES = 64;

const resolveWithin = (root: string, name: string): string | null => {
  const path = resolve(root, name);
  return path.startsWith(`${root}${sep}`) ? path : null;
};

const putStaticCache = (
  cache: Map<string, StaticCacheEntry>,
  path: string,
  entry: StaticCacheEntry,
): StaticCacheEntry => {
  if (cache.size >= MAX_STATIC_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(path, entry);
  return entry;
};

/** `index.html` learns its public prefix, and that cards share its origin when `sandbox` is mounted there. */
const createIndexRewriter =
  (basePath: string, sharedOrigin: boolean, login: boolean) =>
  (html: string): string => {
    const page = login ? html.replace("</head>", '<meta name="draugh-login" content="required"></head>') : html;
    const based = basePath === "" ? page : withBasePath(page, basePath);
    return sharedOrigin
      ? based.replace("</head>", "<script>window.__DRAUGH_SANDBOX_ORIGIN__=location.origin;</script></head>")
      : based;
  };

const readStaticEntry = async (
  path: string,
  name: string,
  rewriteIndex: ServerCaches["rewriteIndex"],
  immutable: boolean,
  existing: StaticCacheEntry | undefined,
): Promise<StaticCacheEntry | null> => {
  const info = await stat(path).catch(() => null);
  if (info === null || !info.isFile()) return null;
  if (existing !== undefined && existing.mtimeMs === info.mtimeMs && existing.size === info.size) return existing;
  const bytes = await readFile(path).catch(() => null);
  if (bytes === null) return null;
  const served = name === "index.html" ? Buffer.from(rewriteIndex(bytes.toString("utf8")), "utf8") : bytes;
  return {
    bytes: served,
    mtimeMs: info.mtimeMs,
    size: info.size,
    etag: `W/"${served.length}-${Math.trunc(info.mtimeMs)}"`,
    mime: mimeTypeOf(name),
    compressible: isCompressibleExt(extname(name)),
    immutable,
    encoded: {},
  };
};

const loadStaticCached = async (
  root: string,
  name: string,
  rewriteIndex: ServerCaches["rewriteIndex"],
  cache: Map<string, StaticCacheEntry>,
): Promise<StaticCacheEntry | null> => {
  const path = resolveWithin(root, name);
  if (path === null) return null;
  const immutable = name.startsWith("assets/");
  const existing = cache.get(path);
  if (immutable && existing !== undefined) return existing;
  const loaded = await readStaticEntry(path, name, rewriteIndex, immutable, existing);
  if (loaded === null) return null;
  return loaded === existing ? existing : putStaticCache(cache, path, loaded);
};

const BYTE_RANGE_RE = /^bytes=(\d*)-(\d*)$/;

type ByteRange = { readonly start: number; readonly end: number };

const suffixRange = (suffix: number, total: number): ByteRange | null =>
  suffix === 0 ? null : { start: Math.max(0, total - suffix), end: total - 1 };

const parseByteRange = (raw: string, total: number): ByteRange | null => {
  const match = BYTE_RANGE_RE.exec(raw);
  if (match === null || total === 0) return null;
  const [, startText, endText] = match;
  if (startText === "") return suffixRange(Number(endText), total);
  const start = Number(startText);
  const end = endText === "" ? total - 1 : Math.min(Number(endText), total - 1);
  return start <= end ? { start, end } : null;
};

const IMMUTABLE_PRIVATE_CACHE = "private, max-age=31536000, immutable";
const IMMUTABLE_PUBLIC_CACHE = "public, max-age=31536000, immutable";

const sendStreamed = async (
  res: ServerResponse,
  status: number,
  contentType: string,
  contentLength: number,
  headers: ResponseHeaders,
  source: NodeJS.ReadableStream,
): Promise<void> => {
  res.writeHead(status, {
    ...DEFAULT_SECURITY_HEADERS,
    ...headers,
    "Content-Type": contentType,
    "Content-Length": contentLength,
  });
  await pipeline(source, res).catch(() => undefined);
};

/** Raster images and web videos render inline with byte-range scrubbing; everything else downloads as attachment. */
const asset = async (ctx: AuthedCtx): Promise<void> => {
  const name = decodePathParam(ctx.params["id"]);
  const entry = orNotFound(await ctx.opts.workspace.openAsset(name), `asset ${name} not found`);
  const mime = mimeTypeOf(name);
  const baseHeaders = {
    "Accept-Ranges": "bytes",
    "Cache-Control": IMMUTABLE_PRIVATE_CACHE,
    ETag: entry.etag,
    "Content-Disposition": isSafeInlineMime(mime) ? "inline" : `attachment; filename="${name}"`,
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };
  if (etagMatches(headerValue(ctx.req, "if-none-match"), entry.etag)) {
    ctx.res.writeHead(304, { ...DEFAULT_SECURITY_HEADERS, ...baseHeaders });
    ctx.res.end();
    return;
  }
  const rangeHeader = headerValue(ctx.req, "range");
  if (rangeHeader === null) {
    await sendStreamed(ctx.res, 200, mime, entry.size, baseHeaders, entry.stream());
    return;
  }
  const range = parseByteRange(rangeHeader, entry.size);
  if (range === null) {
    sendResponseBody(ctx.res, 416, "text/plain; charset=utf-8", "", {
      ...baseHeaders,
      "Content-Range": `bytes */${entry.size}`,
    });
    return;
  }
  await sendStreamed(
    ctx.res,
    206,
    mime,
    range.end - range.start + 1,
    { ...baseHeaders, "Content-Range": `bytes ${range.start}-${range.end}/${entry.size}` },
    entry.stream(range),
  );
};

const decodeEnvelope = Schema.decodeUnknownOption(Schema.fromJsonString(UploadAssetRequest));

/** A `{ contentType, dataBase64, filename? }` envelope, or `null` when the JSON body is itself the asset. */
const envelopeUpload = (body: Buffer): AssetUpload | null => {
  const envelope = decodeEnvelope(body.toString("utf8"));
  if (Option.isNone(envelope)) return null;
  const upload = uploadFromEnvelope(envelope.value);
  if (upload === null) {
    throw new BadRequestError({
      message: "dataBase64 is not valid base64",
      issues: [{ path: "dataBase64", message: "expected base64" }],
    });
  }
  return upload;
};

/** `GET /p/:id`: standalone, link-preview-ready page around one card's sandboxed render. */
const permalink = async (ctx: AuthedCtx): Promise<void> => {
  const id = cardIdParam(ctx);
  const card = orNotFound(await ctx.handlers.getCard(id, EMPTY_CARD_OPTS, ctx.caller), `card ${id} not found`);
  const sign = activeRenderSigner(ctx.opts);
  const origin = publicOrigin(ctx.req, ctx.opts.trustProxy);
  const sandboxOrigin = ctx.opts.sandbox === undefined ? ctx.opts.sandboxOrigin : origin;
  const html = permalinkHtml({
    id,
    title: card.title,
    kind: card.kind,
    publicBase: `${origin}${ctx.caches.basePath}`,
    sandboxOrigin,
    boardQuery: boardQuery(ctx.boardId),
    renderToken: sign?.({ boardId: ctx.boardId, cardId: id }),
  });
  sendResponseBody(ctx.res, 200, "text/html; charset=utf-8", html, {
    "Content-Security-Policy": permalinkCsp(sandboxOrigin),
    "Referrer-Policy": "no-referrer",
  });
};

/** The trusted web UI never renders inside another origin's frame, so a hostile page cannot clickjack it. */
const UI_FRAME_HEADERS = {
  "Content-Security-Policy": "frame-ancestors 'self'",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "no-referrer",
} as const;

const staticHeaders = (entry: StaticCacheEntry, encoding: ContentEncoding | null) => ({
  ...UI_FRAME_HEADERS,
  ETag: entry.etag,
  ...(entry.immutable ? { "Cache-Control": IMMUTABLE_PUBLIC_CACHE } : {}),
  ...(entry.compressible ? { Vary: "Accept-Encoding" } : {}),
  ...(encoding === null ? {} : { "Content-Encoding": encoding }),
});

const assetUpload = async (req: IncomingMessage): Promise<AssetUpload> => {
  const contentType = mimeEssence(headerValue(req, "content-type") ?? "");
  if (contentType !== "application/json")
    return { contentType, bytes: await readBodyBytes(req, assetBodyLimit(contentType)) };
  const body = await readBodyBytes(req, ASSET_ENVELOPE_BODY_LIMIT);
  return envelopeUpload(body) ?? { contentType, bytes: body };
};

/** Raw bytes (their own `Content-Type`) or a base64 JSON envelope in, content-addressed `/a/<id>.<ext>` out. */
const uploadAsset = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 201, await ctx.opts.workspace.uploadAsset(await assetUpload(ctx.req), ctx.caller));

const serveStaticFile = async (ctx: RequestCtx, method: string): Promise<void> => {
  const root = ctx.caches.webDistRoot;
  const { pathname } = ctx.url;
  const name = /^\/(?:(?:login|approve)\/?)?$/.test(pathname) ? "index.html" : pathname.slice(1);
  const entry =
    root === null || method !== "GET"
      ? null
      : await loadStaticCached(root, name, ctx.caches.rewriteIndex, ctx.caches.staticFiles);
  const found = orNotFound(entry, `route not found: ${method} ${ctx.url.pathname}`);
  if (etagMatches(headerValue(ctx.req, "if-none-match"), found.etag)) {
    ctx.res.writeHead(304, staticHeaders(found, null));
    ctx.res.end();
    return;
  }
  const encoding = found.compressible ? preferredEncoding(headerValue(ctx.req, "accept-encoding")) : null;
  const body = encoding === null ? found.bytes : await compressCached(found.bytes, encoding, found.encoded);
  sendResponseBody(ctx.res, 200, found.mime, body, staticHeaders(found, encoding));
};

const pathPattern = (template: string): RegExp =>
  new RegExp(`^${template.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/:(\w+)/g, "(?<$1>[^/]+)")}$`);

const openServiceInfoRoutes = {
  "GET /health": health,
  "GET /llms.txt": agentDoc("text/plain; charset=utf-8", LLMS_TXT_CONTENT),
  "GET /setup": agentDoc(MARKDOWN_CONTENT_TYPE, AGENT_SETUP_MARKDOWN),
  "GET /guide": guide,
} satisfies OpenRouteHandlers;

const serviceInfoRoutes = {
  "GET /v1/openapi.json": async ({ res }) => sendJsonRaw(res, 200, OPENAPI_JSON_BUF),
  "GET /v1/kits": async ({ res }) => sendJsonRaw(res, 200, KITS_JSON_BUF),
} satisfies AuthedRouteHandlers;

const openMcpRoutes = {
  "GET /mcp": refuseMcpStream,
  "POST /mcp/enroll": mcpEnrollment,
} satisfies OpenRouteHandlers;

const mcpRoutes = {
  "POST /mcp": answerMcpRequest,
} satisfies AuthedRouteHandlers;

const authRoutes = {
  "GET /auth/me": async (ctx) =>
    sendJson(
      ctx.res,
      200,
      {
        ...callerIdentity(ctx.caller),
        provider: loginProvider(ctx),
        mcpUrl: ctx.caller.kind === "human" ? ctx.opts.mcpUrl : undefined,
        ...(ctx.opts.oauth && ctx.caller.kind === "human" && { oauth: true }),
      },
      NO_STORE_HEADERS,
    ),
  "GET /auth/pending": async (ctx) =>
    sendJson(ctx.res, 200, { pending: await ctx.opts.auth.pending() }, NO_STORE_HEADERS),
  "POST /auth/deny": jsonBodyRoute(
    200,
    Schema.Struct({ userCode: Schema.String }),
    async (req, ctx) => ({ denied: await ctx.opts.auth.deny(req.userCode) }),
    NO_STORE_HEADERS,
  ),
  "POST /auth/oauth": async (ctx) => {
    if (!ctx.opts.oauth) throw new NotFoundError({ message: "OAuth disabled" });
    if (mimeEssence(headerValue(ctx.req, "content-type") ?? "") !== "application/json")
      throw new ForbiddenError({ message: "Expected JSON" });
    const response = await reviewOAuth(ctx.opts.oauth, ctx.opts.auth, ctx.caller, await readJsonRecord(ctx.req));
    await sendOAuthReply(ctx.res, response);
  },
  "POST /auth/approve": jsonBodyRoute(
    200,
    ApproveRequest,
    (req, ctx) => ctx.opts.auth.approve(req, ctx.caller),
    NO_STORE_HEADERS,
  ),
  "POST /auth/revoke": jsonBodyRoute(200, RevokeRequest, revokeAgent, NO_STORE_HEADERS),
  "POST /auth/grants": jsonBodyRoute(
    201,
    IssueGrantRequest,
    async (req, ctx) => {
      if (req.remoteMcp && !ctx.opts.mcpUrl) throw new ForbiddenError({ message: "Remote MCP is disabled" });
      const issued = await ctx.opts.auth.issue(req, ctx.caller.instance);
      ctx.agents.close(issued.instance);
      return issued;
    },
    NO_STORE_HEADERS,
  ),
  "GET /auth/grants": grants,
} satisfies AuthedRouteHandlers;

const workspaceRoutes = {
  "GET /v1/workspace": workspace,
  "GET /v1/feed": feed,
  "POST /v1/projects": jsonBodyRoute(201, CreateProjectRequest, (req, ctx) =>
    ctx.opts.workspace.createProject(req, ctx.caller),
  ),
  "PATCH /v1/projects/:id": jsonBodyRoute(200, UpdateProjectRequest, (req, ctx) =>
    ctx.opts.workspace.updateProject(projectIdParam(ctx), req, ctx.caller),
  ),
  "DELETE /v1/projects/:id": deleteProject,
  "POST /v1/boards": jsonBodyRoute(201, CreateBoardRequest, (req, ctx) =>
    ctx.opts.workspace.createBoard(req, ctx.caller),
  ),
  "PATCH /v1/boards/:id": jsonBodyRoute(200, UpdateBoardRequest, (req, ctx) =>
    ctx.opts.workspace.updateBoard(boardIdParam(ctx), req, ctx.caller),
  ),
  "DELETE /v1/boards/:id": deleteBoard,
} satisfies AuthedRouteHandlers;

const boardRoutes = {
  "GET /v1/board": board,
  "PUT /v1/palette": setPalette,
  "PUT /v1/board/palette": setPalette,
  "GET /v1/board/history": boardHistory,
  "POST /v1/board/restore": jsonBodyRoute(200, RestoreBoardRequest, (req, ctx) =>
    ctx.handlers.restoreBoard(req, ctx.caller),
  ),
} satisfies AuthedRouteHandlers;

const canvasRoutes = {
  "PUT /v1/board/canvas": jsonBodyRoute(200, SetCanvasRequest, (req, ctx) => ctx.handlers.setCanvas(req, ctx.caller)),
  "PATCH /v1/board/canvas": jsonBodyRoute(200, MutateCanvasRequest, (req, ctx) =>
    ctx.handlers.mutateCanvas(req, ctx.caller),
  ),
  "POST /v1/canvas/annotate": jsonBodyRoute(200, AnnotateRequest, (req, ctx) => ctx.handlers.annotate(req, ctx.caller)),
  "GET /v1/annotations": annotations,
  "POST /v1/edges": edgeRoute("connect"),
  "DELETE /v1/edges": edgeRoute("disconnect"),
  "POST /v1/canvas/primitives": jsonBodyRoute(200, CanvasDrawRequest, (req, ctx) =>
    ctx.handlers.drawCanvas(req, ctx.caller),
  ),
  "POST /v1/viewport/focus": jsonBodyRoute(200, FocusViewportRequest, (req, ctx) =>
    ctx.handlers.focusViewport(req, ctx.caller),
  ),
} satisfies AuthedRouteHandlers;

const cardRoutes = {
  "POST /v1/test-card": async (ctx) => sendJson(ctx.res, 200, await ctx.handlers.sendTestCard(ctx.caller)),
  "GET /v1/cards": getCards,
  "GET /v1/cards/:id": getCard,
  "PUT /v1/cards/:id": putCard,
  "DELETE /v1/cards/:id": deleteCard,
  "PATCH /v1/cards/:id/frame": patchFrame,
  "GET /v1/cards/:id/history": cardHistory,
  "GET /v1/cards/:id/markdown": getCardMarkdown,
  "POST /v1/cards/revert": revertCard,
  "POST /v1/cards/:id/fork": forkCard,
  "POST /v1/ingest/x": ingestX,
  "GET /p/:id": permalink,
} satisfies AuthedRouteHandlers;

const markRoutes = {
  "GET /v1/marks": listMarks,
  "POST /v1/marks": createMark,
  "PATCH /v1/marks/:id": updateMark,
  "GET /v1/marks/:id/crop.png": markCrop,
  "POST /v1/marks/:id/reply": replyMark,
  "POST /v1/marks/:id/resolve": resolveMark,
} satisfies AuthedRouteHandlers;

const feedbackRoutes = {
  "POST /v1/feedback/submit": jsonBodyRoute(200, SubmitFeedbackRequest, (req, ctx) =>
    ctx.handlers.submitFeedback(
      decodeRequestInput(SubmitFeedbackRequest, { ...req, ...idempotencyFields(ctx.req) }, "submit feedback"),
      ctx.caller,
    ),
  ),
  "GET /v1/feedback/status": feedbackStatus,
} satisfies AuthedRouteHandlers;

const traceRoutes = {
  "GET /v1/trace": readTrace,
  "POST /v1/trace": jsonBodyRoute(200, SyncTraceRequest, (req, ctx) => ctx.handlers.syncTrace(req, ctx.caller)),
} satisfies AuthedRouteHandlers;

const eventRoutes = {
  "GET /v1/stream": stream,
  "POST /v1/webhooks": jsonBodyRoute(201, RegisterWebhookRequest, (req, ctx) =>
    ctx.handlers.registerWebhook(req, ctx.caller),
  ),
  "DELETE /v1/webhooks/:id": deleteWebhook,
} satisfies AuthedRouteHandlers;

const assetRoutes = {
  "POST /v1/assets": uploadAsset,
  "GET /a/:id": asset,
} satisfies AuthedRouteHandlers;

const OPEN_HANDLERS = {
  ...openServiceInfoRoutes,
  ...openMcpRoutes,
} satisfies Required<OpenRouteHandlers>;

const AUTHED_HANDLERS = {
  ...serviceInfoRoutes,
  ...mcpRoutes,
  ...authRoutes,
  ...workspaceRoutes,
  ...boardRoutes,
  ...canvasRoutes,
  ...cardRoutes,
  ...markRoutes,
  ...feedbackRoutes,
  ...traceRoutes,
  ...eventRoutes,
  ...assetRoutes,
} satisfies Required<AuthedRouteHandlers>;

const bindRoute = (spec: ApiRoute): Route =>
  spec.auth === "tailnet"
    ? { ...spec, path: pathPattern(spec.template), run: OPEN_HANDLERS[spec.key] }
    : { ...spec, path: pathPattern(spec.template), run: AUTHED_HANDLERS[spec.key] };

const ROUTES: ReadonlyArray<Route> = API_ROUTES.map(bindRoute);

const EMPTY_ROUTE_PARAMS: Readonly<Record<string, string>> = {};
const STATIC_ROUTES = new Map<string, Map<string, Route>>();
const DYNAMIC_ROUTES = new Map<string, Array<Route>>();

for (const route of ROUTES) {
  if (!route.template.includes(":")) {
    let byPath = STATIC_ROUTES.get(route.method);
    if (byPath === undefined) {
      byPath = new Map();
      STATIC_ROUTES.set(route.method, byPath);
    }
    byPath.set(route.template, route);
  } else {
    let list = DYNAMIC_ROUTES.get(route.method);
    if (list === undefined) {
      list = [];
      DYNAMIC_ROUTES.set(route.method, list);
    }
    list.push(route);
  }
}

const matchRoute = (method: string, pathname: string) => {
  const exact = STATIC_ROUTES.get(method)?.get(pathname);
  if (exact !== undefined) return { route: exact, params: EMPTY_ROUTE_PARAMS };
  const dynamic = DYNAMIC_ROUTES.get(method);
  if (dynamic === undefined) return null;
  for (const route of dynamic) {
    const match = route.path.exec(pathname);
    if (match !== null) return { route, params: match.groups ?? EMPTY_ROUTE_PARAMS };
  }
  return null;
};

/** `?board=<id>` wins over `X-Desk-Board`; neither means board `main`. An unknown board is a 404. */
const boardScope = async (
  ctx: Pick<RequestCtx, "url" | "req" | "opts">,
): Promise<Pick<RequestCtx, "handlers" | "boardId">> => {
  const raw = ctx.url.searchParams().get("board") ?? headerValue(ctx.req, "x-desk-board");
  if (raw === null) return { handlers: ctx.opts.workspace.main, boardId: DEFAULT_BOARD_ID };
  const id = orNotFound(parseBoardId(raw), `board ${raw} not found`);
  return { handlers: await ctx.opts.workspace.board(id), boardId: id };
};

const rejectForeignClient = ({ opts, req }: CallerCtx): void => {
  if (opts.tailnetOnly && !viaServe(req.socket) && !isTailnetOrLoopbackIp(String(req.socket.remoteAddress))) {
    throw new UnauthorizedError({ message: "Draugh accepts only tailnet and loopback clients" });
  }
};

type BaseCtx = Omit<RequestCtx, "params" | "handlers" | "boardId">;

/**
 * `GET ...?key=<token>` trades a valid bearer token for an `HttpOnly; SameSite=Lax` `draugh_key` cookie, then
 * redirects to the same URL without `key` so the token never lingers in history or a `Referer`.
 */
const keyBootstrap = async ({ req, res, url, opts, caches }: BaseCtx, method: string): Promise<boolean> => {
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

const dispatch = async (base: BaseCtx): Promise<void> => {
  rejectForeignClient(base);
  const method = (base.req.method ?? "GET").toUpperCase();
  if (await keyBootstrap(base, method)) return;
  const found = matchRoute(method, base.url.pathname);
  const main = { handlers: base.opts.workspace.main, boardId: DEFAULT_BOARD_ID };
  if (found === null) return serveStaticFile({ ...base, ...main, params: EMPTY_ROUTE_PARAMS }, method);
  const ctx: RequestCtx = { ...base, ...main, params: found.params };
  const { route } = found;
  if (route.auth === "tailnet") return route.run(ctx);
  const caller = await authenticateCaller(ctx, method, route.template);
  if (caller.kind === "agent") ctx.agents.add(caller.instance, ctx.res);
  authorizeCaller(route.auth, caller);
  return route.run({ ...ctx, ...(await boardScope(ctx)), caller });
};

const URL_BASE = "http://desk.invalid";

const trimTrailingSlashes = (pathname: string): string => {
  let end = pathname.length;
  while (end > 1 && pathname.charCodeAt(end - 1) === 47) end -= 1;
  return end === pathname.length ? pathname : pathname.slice(0, end);
};

const makeParsedUrl = (pathname: string, rawQuery: string): ParsedUrl => {
  let cached: URLSearchParams | null = null;
  return {
    pathname: trimTrailingSlashes(pathname || "/"),
    rawQuery,
    searchParams: () => {
      cached ??= new URLSearchParams(rawQuery);
      return cached;
    },
  };
};

const requestUrl = (req: IncomingMessage): ParsedUrl => {
  const raw = req.url ?? "/";
  if (raw.startsWith("/")) {
    const q = raw.indexOf("?");
    return q === -1 ? makeParsedUrl(raw, "") : makeParsedUrl(raw.slice(0, q), raw.slice(q + 1));
  }
  const url = URL.parse(raw, URL_BASE) ?? new URL(URL_BASE);
  return makeParsedUrl(url.pathname, url.search.startsWith("?") ? url.search.slice(1) : "");
};

/** The request URL with the public `basePath` prefix removed, so routes match below a mount point. */
const routedUrl = (req: IncomingMessage, basePath: string): ParsedUrl => {
  const url = requestUrl(req);
  return { ...url, pathname: stripBasePath(url.pathname, basePath) };
};

/**
 * Upgraded sockets leave the HTTP server's connection list, so `closeAllConnections()` (what shutdown calls before
 * `close()`) is extended to end live WebSockets too; a socket error just drops its socket.
 */
const trackLiveSockets = (server: Server): ((socket: Duplex) => void) => {
  const live = new Set<Duplex>();
  const closeHttp = server.closeAllConnections.bind(server);
  server.closeAllConnections = () => {
    closeHttp();
    for (const socket of live) socket.destroy();
  };
  return (socket) => {
    live.add(socket);
    socket.once("close", () => live.delete(socket));
    socket.on("error", () => socket.destroy());
  };
};

/**
 * Pure `node:http` Draugh API: `/health`, `/llms.txt`, `/setup`, `/guide`, `/mcp`, `/auth/*`, `/v1/*`, `/a/:id`,
 * `/p/:id`, the `/v1/ws` WebSocket upgrade, and the web UI.
 */
export const createDeskHttpServer = (opts: DeskHttpServerOptions): DeskHttpServer => {
  const gate = createHoldGate(MAX_HOLD_CONNECTIONS);
  const agents = createAgentConnections();
  const basePath = normalizeBasePath(opts.basePath);
  const caches: ServerCaches = {
    boards: createLruCache(BOARD_CACHE_LIMITS, (entry) => entry.body.byteLength),
    boardHistory: createLruCache(HISTORY_CACHE_LIMITS, (body) => body.byteLength),
    cardHistory: createLruCache(CARD_HISTORY_CACHE_LIMITS, (body) => body.byteLength),
    staticFiles: new Map(),
    webDistRoot: opts.webDistDir === undefined ? null : resolve(opts.webDistDir),
    basePath,
    rewriteIndex: createIndexRewriter(basePath, opts.sandbox !== undefined, Boolean(opts.proxyLogin)),
  };
  const server = createServer((req, res) => {
    const url = routedUrl(req, basePath);
    if (opts.sandbox !== undefined && url.pathname.startsWith("/s/")) {
      opts.sandbox.emit("request", req, res);
      return;
    }
    const noStore = url.pathname.startsWith("/auth/") || url.pathname === "/mcp/enroll";
    dispatch({ req, res, url, opts, gate, agents, caches }).catch((err: unknown) =>
      sendErrorResponse(res, err, noStore),
    );
  });
  const track = trackLiveSockets(server);
  server.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
    track(socket);
    openLiveSocket({ req, socket, url: routedUrl(req, basePath), opts, gate, agents }).catch((err: unknown) =>
      rejectSocket(socket, err),
    );
  });
  const endpoint = opts.mcpUrl
    ? createServer((req, res) => {
        res.setHeader("Cache-Control", "no-store");
        answerRemoteAgent({ req, res, opts, gate, agents, caches, url: routedUrl(req, "/agent") }).catch(
          (err: unknown) => sendErrorResponse(res, err, true, req.url === "/mcp" ? opts.oauth?.resource : undefined),
        );
      })
    : undefined;
  return { server, remoteMcp: endpoint, getHeldConnections: gate.count };
};
