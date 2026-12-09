import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { Option, Predicate, Result, Schema, SchemaIssue } from "effect";
import {
  AGENT_SETUP_MARKDOWN,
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
  EnrollRequest,
  FocusViewportRequest,
  ForkCardRequest,
  IngestXRequest,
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
  openApiDocument,
  withOrigin,
  type Caller,
  type DeskApiHandlers,
  type DeskEvent,
  type ValidationIssue,
} from "../../domain/api.ts";
import { UploadAssetRequest, uploadFromEnvelope, type AssetUpload } from "../../domain/assets.ts";
import { CardId, parseCardId, parseMarkId, type MarkId, type Scope } from "../../domain/board.ts";
import { pointsBounds } from "../../domain/canvas.ts";
import { isTailnetOrLoopbackIp, normalizeBasePath, type PublicReadMode } from "../../domain/env.ts";
import { cardMarkdown } from "../../domain/markdown-export.ts";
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
  type ProjectId,
  type WorkspaceHandlers,
} from "../../domain/workspace.ts";
import {
  MAX_BODY_BYTES,
  MAX_HOLD_CONNECTIONS,
  ASSET_ENVELOPE_BODY_LIMIT,
  assetBodyLimit,
  isSafeInlineMime,
  mimeEssence,
} from "../../domain/limits.ts";
import { ReadTraceQuery, SyncTraceRequest } from "../../domain/trace.ts";
import type { BoardListView, CardDetailView } from "../../domain/views.ts";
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
import { handleMcpLineJson } from "../mcp/server.ts";
import { withCardDiagnostics } from "./rich-card.ts";
import { isDeskError } from "../mcp/tools.ts";
import {
  PUBLIC_READER,
  cookieToken,
  isPublicReadable,
  keyCookieHeader,
  publicOrigin,
  requestScheme,
  stripBasePath,
  withBasePath,
  withoutKeyQuery,
} from "./access.ts";
import { permalinkCsp, permalinkHtml } from "./permalink.ts";
import { kitSummaries } from "./surface-kit.ts";
import {
  compressCached,
  createLruCache,
  etagMatches,
  isCompressibleExt,
  preferredEncoding,
  strongEtag,
  type CacheStatus,
  type ContentEncoding,
  type LruCache,
  type LruLimits,
} from "./http-cache.ts";
import {
  CLOSE_FRAME,
  PING_FRAME,
  handshakeResponse,
  isCloseFrame,
  isWebSocketUpgrade,
  rejectResponse,
  textFrame,
} from "./ws.ts";

export interface DeskHttpServerOptions {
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
}

export interface DeskHttpServer {
  readonly server: Server;
  /** Open SSE streams plus enrollment long-polls, capped at `MAX_HOLD_CONNECTIONS`. */
  readonly getHeldConnections: () => number;
}

const HOLD_RETRY_AFTER_SECONDS = 5;
const DEFAULT_HEARTBEAT_MS = 15_000;
const MAX_ENROLL_WAIT_SECONDS = 60;
const MAX_MARK_WAIT_SECONDS = 60;

interface HoldGate {
  readonly count: () => number;
  /** Takes a slot or throws `UnavailableError`; the returned release is idempotent. */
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
  readonly encoded: Partial<Record<ContentEncoding, Buffer>>;
}

/** One board's serialized `GET /v1/board` body, valid while the store hands back the same `view`. */
interface BoardSnapshotEntry {
  readonly view: BoardListView;
  readonly body: Buffer;
  readonly etag: string;
}

/** Write and read-only variants of up to 32 boards, capped at 32 MiB of JSON. */
const BOARD_CACHE_LIMITS: LruLimits = { maxEntries: 64, maxBytes: 32 * 1024 * 1024 };
/** Up to 64 `(boardId, head, limit)` history JSON bodies, capped at 4 MiB. */
const HISTORY_CACHE_LIMITS: LruLimits = { maxEntries: 64, maxBytes: 4 * 1024 * 1024 };

interface ServerCaches {
  /** Keyed by `boardId`, or `read:<boardId>` for read-only callers, so switching boards evicts nothing. */
  readonly boards: LruCache<string, BoardSnapshotEntry>;
  /** Keyed by `(boardId, head, limit)` so Activity drawer opens avoid repeated `git log` spawns. */
  readonly boardHistory: LruCache<string, Buffer>;
  readonly staticFiles: Map<string, StaticCacheEntry>;
  readonly webDistRoot: string | null;
  /** `normalizeBasePath(opts.basePath)`: `""` at the origin root. */
  readonly basePath: string;
}

interface RequestCtx {
  /** The `?board=` / `X-Desk-Board` board's handlers on authed routes; board `main` on open ones. */
  readonly handlers: DeskApiHandlers;
  readonly boardId: BoardId;
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly url: ParsedUrl;
  readonly params: Readonly<Record<string, string>>;
  readonly opts: DeskHttpServerOptions;
  readonly gate: HoldGate;
  readonly caches: ServerCaches;
}

interface AuthedCtx extends RequestCtx {
  readonly caller: Caller;
}

type RouteAuth = "human" | Scope;

type Route =
  | {
      readonly method: string;
      readonly template: string;
      readonly path: RegExp;
      readonly auth: "tailnet";
      readonly run: (ctx: RequestCtx) => Promise<void>;
    }
  | {
      readonly method: string;
      readonly template: string;
      readonly path: RegExp;
      readonly auth: RouteAuth;
      readonly run: (ctx: AuthedCtx) => Promise<void>;
    };

// ── responses ───────────────────────────────────────────────────────────────

type Headers = Readonly<Record<string, string>>;

const JSON_CONTENT_TYPE = "application/json; charset=utf-8";
const MARKDOWN_CONTENT_TYPE = "text/markdown; charset=utf-8";
const OPENAPI_JSON_BUF = Buffer.from(JSON.stringify(openApiDocument()), "utf8");
const KITS_JSON_BUF = Buffer.from(JSON.stringify(kitSummaries()), "utf8");
const MCP_NO_STREAM_BUF = Buffer.from(
  JSON.stringify({ error: { code: "bad_request", message: "Draugh MCP is stateless; use POST /mcp" } }),
  "utf8",
);

const byteLengthOf = (body: string | Uint8Array): number =>
  body instanceof Uint8Array ? body.byteLength : Buffer.byteLength(body);

const sendBody = (
  res: ServerResponse,
  status: number,
  contentType: string,
  body: string | Uint8Array,
  headers?: Headers,
): void => {
  const length = byteLengthOf(body);
  res.writeHead(
    status,
    headers === undefined
      ? { "Content-Type": contentType, "Content-Length": length, "X-Content-Type-Options": "nosniff" }
      : { ...headers, "Content-Type": contentType, "Content-Length": length, "X-Content-Type-Options": "nosniff" },
  );
  res.end(body);
};

const sendJson = (res: ServerResponse, status: number, payload: unknown, headers?: Headers): void =>
  sendBody(res, status, JSON_CONTENT_TYPE, JSON.stringify(payload), headers);

const sendJsonRaw = (res: ServerResponse, status: number, body: string | Uint8Array, headers?: Headers): void =>
  sendBody(res, status, JSON_CONTENT_TYPE, body, headers);

const sendPng = (res: ServerResponse, png: Uint8Array): void => sendBody(res, 200, "image/png", png);

const errorHeaders = (err: DeskError): Headers | undefined => {
  switch (err._tag) {
    case "UnavailableError":
      return { "Retry-After": String(err.retryAfterSeconds) };
    case "UnauthorizedError":
      return { "WWW-Authenticate": "Bearer" };
    default:
      return undefined;
  }
};

const sendFailure = (res: ServerResponse, err: unknown): void => {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const deskError = isDeskError(err) ? err : new InternalError({ message: "unhandled route error", cause: err });
  const envelope = toApiErrorEnvelope(deskError);
  sendJson(res, httpStatusForError(envelope.error.code), envelope, errorHeaders(deskError));
};

// ── request parsing ─────────────────────────────────────────────────────────

const tooLarge = (req: IncomingMessage, maxBytes: number): PayloadTooLargeError => {
  req.resume();
  return new PayloadTooLargeError({ message: `request body exceeds ${maxBytes} bytes` });
};

const toBuffer = (chunk: unknown): Buffer => (Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));

const EMPTY_BYTES = Buffer.alloc(0);

const readBytes = (req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> => {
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

const readBody = async (req: IncomingMessage): Promise<string> => (await readBytes(req)).toString("utf8");

const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
  Predicate.isObject(value) && !Array.isArray(value) ? value : {};

const readJsonRecord = async (req: IncomingMessage): Promise<Readonly<Record<string, unknown>>> => {
  const text = await readBody(req);
  if (text.trim() === "") return {};
  try {
    return asRecord(JSON.parse(text));
  } catch {
    throw new BadRequestError({ message: "request body is not valid JSON", issues: [] });
  }
};

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

const pathOf = (path: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined): string =>
  (path ?? []).map((seg) => String(Predicate.isObject(seg) ? seg.key : seg)).join(".");

const decodeOrThrow = <A>(schema: Schema.Decoder<A>, input: unknown, what: string): A => {
  const decoded = Schema.decodeUnknownResult(schema)(input, { errors: "all" });
  if (Result.isSuccess(decoded)) return decoded.success;
  const issues: Array<ValidationIssue> = formatIssues(decoded.failure.issue).issues.map((issue) => ({
    path: pathOf(issue.path),
    message: issue.message,
  }));
  throw new BadRequestError({ message: `${what} failed validation`, issues });
};

const readDecoded = async <A>(ctx: RequestCtx, schema: Schema.Decoder<A>): Promise<A> =>
  decodeOrThrow(schema, await readJsonRecord(ctx.req), `${ctx.req.method ?? "GET"} ${ctx.url.pathname} body`);

const headerValue = (req: IncomingMessage, name: string): string | null => {
  const raw = req.headers[name];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === undefined || value.trim() === "" ? null : value.trim();
};

const decodeParam = (raw: string | undefined): string => {
  if (raw === undefined || raw === "") return "";
  if (!raw.includes("%")) return raw;
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new BadRequestError({ message: "malformed path parameter", issues: [] });
  }
};

const cardIdParam = (ctx: RequestCtx): CardId => {
  const id = parseCardId(decodeParam(ctx.params["id"]));
  if (id === null)
    throw new BadRequestError({ message: "invalid card id", issues: [{ path: "id", message: "expected a card id" }] });
  return id;
};

const markIdParam = (ctx: RequestCtx): MarkId => {
  const id = parseMarkId(decodeParam(ctx.params["id"]));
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

const flag = (url: ParsedUrl, key: string): boolean => {
  if (url.rawQuery === "") return false;
  const value = url.searchParams().get(key);
  return value === "1" || value === "true";
};

const nonNegativeInt = (raw: string | null): number => {
  const n = Number(raw ?? 0);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
};

// ── auth ────────────────────────────────────────────────────────────────────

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

/** WhoIs auth rides on the source IP, so a cross-site page in the human's browser must not reuse it to write. */
const rejectCrossSite = (req: IncomingMessage): void => {
  const origin = headerValue(req, "origin");
  if (SAFE_METHODS.has(req.method ?? "GET") || origin === null) return;
  const host = headerValue(req, "host");
  if (URL.canParse(origin) && new URL(origin).host === host) return;
  throw new ForbiddenError({ message: "cross-origin writes are not accepted without a bearer token" });
};

/** What caller resolution reads: the request and the server options. */
type CallerCtx = Pick<RequestCtx, "req" | "opts">;

const bearerCaller = async (ctx: CallerCtx, token: string): Promise<Caller> => {
  const agent = await ctx.opts.auth.verifyBearer(token);
  if (agent === null) throw new UnauthorizedError({ message: "invalid or revoked bearer token; enroll again" });
  return agent;
};

/** WhoIs and the `draugh_key` cookie both ride along on any browser request, so both get the cross-site check. */
const ambientCaller = async (ctx: CallerCtx): Promise<Caller | null> => {
  const human = await ctx.opts.auth.whois(ctx.req.socket.remoteAddress ?? "");
  const cookie = human === null ? cookieToken(ctx.req) : null;
  const caller = cookie === null ? human : await ctx.opts.auth.verifyBearer(cookie);
  if (caller !== null) rejectCrossSite(ctx.req);
  return caller;
};

const hookCaller = (ctx: CallerCtx): Promise<Caller | null> =>
  ctx.opts.authenticate === undefined ? Promise.resolve(null) : ctx.opts.authenticate(ctx.req);

/** Hook, then bearer, then WhoIs / cookie; an anonymous `publicRead` GET falls back to `PUBLIC_READER`. */
const authenticate = async (ctx: CallerCtx, method: string, template: string): Promise<Caller> => {
  const hooked = await hookCaller(ctx);
  if (hooked !== null) return hooked;
  const token = bearerToken(ctx.req);
  if (token !== null) return bearerCaller(ctx, token);
  const ambient = await ambientCaller(ctx);
  if (ambient !== null) return ambient;
  if (isPublicReadable(ctx.opts.publicRead ?? "off", method, template)) return PUBLIC_READER;
  throw new UnauthorizedError({ message: "missing bearer token; enroll with POST /auth/enroll" });
};

const authorize = (auth: RouteAuth, caller: Caller): void => {
  if (auth === "human") {
    if (caller.kind !== "human")
      throw new ForbiddenError({ message: "human-only action; agent tokens cannot do this" });
    return;
  }
  if (!caller.scopes.has(auth)) throw new ForbiddenError({ message: `this token lacks the '${auth}' scope` });
};

// ── route handlers ──────────────────────────────────────────────────────────

const health = async ({ res, handlers, gate }: RequestCtx): Promise<void> =>
  sendJson(res, 200, { ...(await handlers.health()), heldConnections: gate.count() });

/**
 * Origin the client reached Draugh at: `Host` plus `X-Forwarded-Proto` (Tailscale Serve sets `https`).
 * `Host` must survive URL parsing unchanged, so a crafted header cannot put a path, userinfo, or markup into served docs.
 */
const requestOrigin = (req: IncomingMessage): string => {
  const host = headerValue(req, "host")?.toLowerCase() ?? "";
  const scheme = headerValue(req, "x-forwarded-proto")?.toLowerCase() === "https" ? "https" : "http";
  const url = URL.parse(`${scheme}://${host}`);
  return url !== null && url.host === host ? url.origin : DEFAULT_DRAUGH_ORIGIN;
};

/** Agent docs are written against `DEFAULT_DRAUGH_ORIGIN`; serve them with the origin this request used. */
const agentDoc =
  (contentType: string, text: string) =>
  async ({ req, res }: RequestCtx): Promise<void> =>
    sendBody(res, 200, contentType, withOrigin(text, requestOrigin(req)));

const guide = async ({ req, res, handlers }: RequestCtx): Promise<void> => {
  const { markdown } = await handlers.designGuide();
  sendBody(res, 200, MARKDOWN_CONTENT_TYPE, withOrigin(markdown, requestOrigin(req)));
};

const enroll = async (ctx: RequestCtx): Promise<void> =>
  sendJson(ctx.res, 201, await ctx.opts.auth.enroll(await readDecoded(ctx, EnrollRequest)));

/** Long-poll holds a slot until the poll settles or the client disconnects, whichever comes first. */
const pollEnrollment = async (ctx: RequestCtx): Promise<void> => {
  const enrollmentId = decodeParam(ctx.params["id"]);
  const waitParam = ctx.url.rawQuery === "" ? null : ctx.url.searchParams().get("wait");
  const waitSeconds = Math.min(nonNegativeInt(waitParam), MAX_ENROLL_WAIT_SECONDS);
  const release = waitSeconds > 0 ? ctx.gate.acquire() : () => undefined;
  ctx.res.on("close", release);
  try {
    const status = await ctx.opts.auth.pollEnrollment(enrollmentId, waitSeconds);
    if (!ctx.res.destroyed) sendJson(ctx.res, 200, status);
  } finally {
    release();
  }
};

/** `?board=<id>` for every board but `main`, so existing URLs stay unchanged. */
const boardQuery = (boardId: BoardId): string => (boardId === DEFAULT_BOARD_ID ? "" : `?board=${boardId}`);

/** Web UI shape: cards point at their `/s/:id` render URL (`apiUrl` keeps the API path) and `marks` mirrors `openMarks`. */
const boardForWeb = (view: BoardListView, sandboxOrigin: string, boardId: BoardId) => ({
  ...view,
  cards: view.cards.map((card) => ({
    ...card,
    url: `${sandboxOrigin}/s/${card.id}${boardQuery(boardId)}`,
    apiUrl: card.url,
  })),
  marks: view.openMarks,
});

const EMPTY_BOARD_QUERY: typeof BoardSnapshotQuery.Type = {};
const EMPTY_CARD_OPTS = {};
const RAW_CARD_OPTS = { raw: true };

const webBoard = (view: BoardListView, sandboxOrigin: string, boardId: BoardId, readonly: boolean) =>
  readonly
    ? { ...boardForWeb(view, sandboxOrigin, boardId), readonly: true }
    : boardForWeb(view, sandboxOrigin, boardId);

/** The store memoizes `view` per board state, so reference equality is exact invalidation. */
const boardSnapshot = (
  { caches, opts, boardId }: AuthedCtx,
  view: BoardListView,
  readonly: boolean,
): readonly [BoardSnapshotEntry, CacheStatus] => {
  const key = readonly ? `read:${boardId}` : boardId;
  const cached = caches.boards.get(key);
  if (cached?.view === view) return [cached, "hit"];
  const body = Buffer.from(JSON.stringify(webBoard(view, opts.sandboxOrigin, boardId, readonly)), "utf8");
  const entry: BoardSnapshotEntry = { view, body, etag: strongEtag(body) };
  caches.boards.set(key, entry);
  return [entry, "miss"];
};

/** `private`: the body depends on the caller's scopes; `no-cache`: revalidate with `If-None-Match` every load. */
const BOARD_CACHE_CONTROL = "private, no-cache";

const board = async (ctx: AuthedCtx): Promise<void> => {
  const { url, req, res, opts, caller, handlers, boardId } = ctx;
  const query =
    url.rawQuery === ""
      ? EMPTY_BOARD_QUERY
      : decodeOrThrow(BoardSnapshotQuery, queryRecord(url, ["since"]), "board query");
  const view = await handlers.snapshot(query, caller);
  const readonly = !caller.scopes.has("write");
  if (query.since !== undefined) return sendJson(res, 200, webBoard(view, opts.sandboxOrigin, boardId, readonly));
  const [snapshot, status] = boardSnapshot(ctx, view, readonly);
  const headers = { ETag: snapshot.etag, "Cache-Control": BOARD_CACHE_CONTROL, "X-Desk-Cache": status };
  if (etagMatches(headerValue(req, "if-none-match"), snapshot.etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  sendJsonRaw(res, 200, snapshot.body, headers);
};

const cardDetailJsonCache = new WeakMap<CardDetailView, Buffer>();

const cardDetailBuf = (detail: CardDetailView): Buffer => {
  const cached = cardDetailJsonCache.get(detail);
  if (cached !== undefined) return cached;
  const buf = Buffer.from(JSON.stringify(detail), "utf8");
  cardDetailJsonCache.set(detail, buf);
  return buf;
};

const getCard = async (ctx: AuthedCtx): Promise<void> => {
  const id = cardIdParam(ctx);
  if (ctx.url.rawQuery !== "" && flag(ctx.url, "png"))
    return sendPng(ctx.res, orNotFound(await ctx.handlers.getCardPng(id), `card ${id} has no PNG`));
  const opts = ctx.url.rawQuery !== "" && flag(ctx.url, "raw") ? RAW_CARD_OPTS : EMPTY_CARD_OPTS;
  const detail = orNotFound(await ctx.handlers.getCard(id, opts, ctx.caller), `card ${id} not found`);
  sendJsonRaw(ctx.res, 200, cardDetailBuf(detail), { "X-Desk-Base-Version": detail.baseVersion });
};

/** Portable Markdown of the full card body; an `html` card links back to its live `/s/:id` render. */
const getCardMarkdown = async (ctx: AuthedCtx): Promise<void> => {
  const id = cardIdParam(ctx);
  const detail = orNotFound(await ctx.handlers.getCard(id, RAW_CARD_OPTS, ctx.caller), `card ${id} not found`);
  const liveUrl = `${ctx.opts.sandboxOrigin}/s/${id}${boardQuery(ctx.boardId)}`;
  sendBody(ctx.res, 200, "text/markdown; charset=utf-8", cardMarkdown(detail, { liveUrl }));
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
    ...asRecord(await readJsonRecord(ctx.req)),
    ...preconditionFields(ctx.req),
    ...idempotencyFields(ctx.req),
  };
  if (!("baseVersion" in merged)) {
    throw new BadRequestError({
      message: "send If-Match: <baseVersion> to update, or If-None-Match: * to create",
      issues: [{ path: "baseVersion", message: "missing precondition" }],
    });
  }
  const req = decodeOrThrow(PutCardRequest, merged, "card write");
  sendJson(ctx.res, 200, await withCardDiagnostics(await ctx.handlers.putCard(id, req, ctx.caller), req));
};

/** Older web builds sent a fractional-index string `zIndex`; the API's integer `zIndex` ignores it. */
const frameFields = (body: Readonly<Record<string, unknown>>) => {
  const { zIndex, ...rest } = body;
  return Predicate.isNumber(zIndex) ? { ...rest, zIndex } : rest;
};

const patchFrame = async (ctx: AuthedCtx): Promise<void> => {
  const id = cardIdParam(ctx);
  const req = decodeOrThrow(PatchFrameRequest, frameFields(await readJsonRecord(ctx.req)), "frame patch");
  sendJson(ctx.res, 200, orNotFound(await ctx.handlers.patchCardFrame(id, req, ctx.caller), `card ${id} not found`));
};

const deleteCard = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.handlers.deleteCard(cardIdParam(ctx), ctx.caller));

const cardHistory = async (ctx: AuthedCtx): Promise<void> => {
  const id = cardIdParam(ctx);
  const query = decodeOrThrow(CardHistoryQuery, queryRecord(ctx.url, ["limit"]), "history query");
  const revisions = orNotFound(await ctx.handlers.cardHistory(id, query), `card ${id} not found`);
  sendJson(ctx.res, 200, { id, revisions });
};

const withIdempotencyHeader = async (ctx: AuthedCtx): Promise<Readonly<Record<string, unknown>>> => ({
  ...asRecord(await readJsonRecord(ctx.req)),
  ...idempotencyFields(ctx.req),
});

const revertCard = async (ctx: AuthedCtx): Promise<void> => {
  const req = decodeOrThrow(RevertCardRequest, await withIdempotencyHeader(ctx), "revert");
  sendJson(ctx.res, 200, await ctx.handlers.revertCard(req, ctx.caller));
};

const forkCard = async (ctx: AuthedCtx): Promise<void> => {
  const body = { ...(await withIdempotencyHeader(ctx)), sourceId: cardIdParam(ctx) };
  sendJson(ctx.res, 200, await ctx.handlers.forkCard(decodeOrThrow(ForkCardRequest, body, "fork"), ctx.caller));
};

const edgeRoute =
  (action: "connect" | "disconnect") =>
  async (ctx: AuthedCtx): Promise<void> => {
    const req = decodeOrThrow(ConnectCardsRequest, { ...(await readJsonRecord(ctx.req)), action }, "edge");
    sendJson(ctx.res, 200, await ctx.handlers.connectCards(req, ctx.caller));
  };

const drawCanvas = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.handlers.drawCanvas(await readDecoded(ctx, CanvasDrawRequest), ctx.caller));

const focusViewport = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.handlers.focusViewport(await readDecoded(ctx, FocusViewportRequest), ctx.caller));

const boardHistory = async (ctx: AuthedCtx): Promise<void> => {
  const query = decodeOrThrow(BoardHistoryQuery, queryRecord(ctx.url, ["limit"]), "board history query");
  const { head } = await ctx.handlers.snapshot(EMPTY_BOARD_QUERY, ctx.caller);
  const key = `${ctx.boardId}:${String(head)}:${String(query.limit)}`;
  const cached = ctx.caches.boardHistory.get(key);
  if (cached !== undefined) return sendJsonRaw(ctx.res, 200, cached, { "X-Desk-Cache": "hit" });
  const body = Buffer.from(JSON.stringify({ snapshots: await ctx.handlers.boardHistory(query, ctx.caller) }), "utf8");
  ctx.caches.boardHistory.set(key, body);
  sendJsonRaw(ctx.res, 200, body, { "X-Desk-Cache": "miss" });
};

const restoreBoard = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.handlers.restoreBoard(await readDecoded(ctx, RestoreBoardRequest), ctx.caller));

const readTrace = async (ctx: AuthedCtx): Promise<void> => {
  const query = decodeOrThrow(ReadTraceQuery, queryRecord(ctx.url, ["limit"]), "trace query");
  sendJson(ctx.res, 200, await ctx.handlers.readTrace(query, ctx.caller));
};

const syncTrace = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.handlers.syncTrace(await readDecoded(ctx, SyncTraceRequest), ctx.caller));

const ingestX = async (ctx: AuthedCtx): Promise<void> => {
  const req = decodeOrThrow(IngestXRequest, await withIdempotencyHeader(ctx), "ingest");
  sendJson(ctx.res, 200, await ctx.handlers.ingestX(req, ctx.caller));
};

/** Fractional seconds clamped to `0..max`; anything unparseable means no wait. */
const waitSecondsOf = (raw: string, max: number): number => Math.min(Math.max(Number(raw) || 0, 0), max);

/** `?wait=N` long-polls for undelivered marks, holding a connection slot until it settles or the client leaves. */
const waitForFeedback = async ({ res, handlers, caller, gate }: AuthedCtx, raw: string): Promise<void> => {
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
  const wait = url.searchParams().get("wait");
  if (wait !== null) return waitForFeedback(ctx, wait);
  const query = decodeOrThrow(
    ListMarksQuery,
    queryRecord(url, ["status", "cardId", "since", "limit", "authorKind"]),
    "marks query",
  );
  sendJson(res, 200, await handlers.listMarks(query, caller));
};

const ROUGH_KINDS = ["rect", "ellipse", "line", "arrow"] as const;

/** `web/src/engine/boardSync.ts` `MarkDraft`: canvas ink shapes for one card plus an optional margin note. */
const DraftStroke = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literal("stroke"),
  points: Schema.Array(Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite])),
  size: Schema.Finite,
});
const DraftRough = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(ROUGH_KINDS),
  x1: Schema.Finite,
  y1: Schema.Finite,
  x2: Schema.Finite,
  y2: Schema.Finite,
  seed: Schema.Finite,
  fill: Schema.optionalKey(Schema.Boolean),
});
const DraftText = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literal("text"),
  x: Schema.Finite,
  y: Schema.Finite,
  text: Schema.String,
});
const MarkDraft = Schema.Struct({
  cardId: CardId,
  shapes: Schema.Array(Schema.Union([DraftStroke, DraftRough, DraftText])),
  note: Schema.optionalKey(Schema.Struct({ text: Schema.String })),
});
type MarkDraft = typeof MarkDraft.Type;
type DraftShape = MarkDraft["shapes"][number];

const shapePoints = (shape: DraftShape): ReadonlyArray<readonly [number, number]> => {
  switch (shape.kind) {
    case "stroke":
      return shape.points.map(([x, y]) => [x, y]);
    case "text":
      return [[shape.x, shape.y]];
    default:
      return [
        [shape.x1, shape.y1],
        [shape.x2, shape.y2],
      ];
  }
};

const boundsOf = (shapes: ReadonlyArray<DraftShape>) => pointsBounds(shapes.flatMap(shapePoints));

const clampPressure = (pressure: number): number => Math.min(1, Math.max(0, pressure));

const draftStrokes = (shapes: ReadonlyArray<DraftShape>) =>
  shapes.flatMap((shape) =>
    shape.kind === "stroke"
      ? [
          {
            id: shape.id,
            size: shape.size,
            points: shape.points.map(([x, y, p]) => ({ x, y, pressure: clampPressure(p) })),
          },
        ]
      : [],
  );

const draftRoughShapes = (shapes: ReadonlyArray<DraftShape>) =>
  shapes.flatMap((shape) =>
    shape.kind === "stroke" || shape.kind === "text"
      ? []
      : [
          {
            id: shape.id,
            shape: shape.kind,
            x: shape.x1,
            y: shape.y1,
            w: shape.x2 - shape.x1,
            h: shape.y2 - shape.y1,
            seed: Math.round(shape.seed),
            hachure: shape.fill === true,
          },
        ],
  );

const draftNoteText = (draft: MarkDraft): string =>
  [draft.note?.text ?? "", ...draft.shapes.flatMap((shape) => (shape.kind === "text" ? [shape.text] : []))]
    .filter((text) => text.trim() !== "")
    .join("\n");

/** Maps a canvas `MarkDraft` onto `CreateMarkRequest`: target box = ink bounds, anchor = its top-right corner. */
const markDraftToRequest = (draft: MarkDraft) => {
  const target = { cardId: draft.cardId, ...boundsOf(draft.shapes) };
  return {
    text: draftNoteText(draft),
    target,
    anchor: { x: target.x + target.w, y: target.y },
    strokes: draftStrokes(draft.shapes),
    shapes: draftRoughShapes(draft.shapes),
  };
};

/** The web pen's legacy `MarkDraft` carries a top-level `cardId`; everything else is a `CreateMarkRequest`. */
const createMarkInput = (record: Readonly<Record<string, unknown>>) =>
  "cardId" in record && !("target" in record)
    ? markDraftToRequest(decodeOrThrow(MarkDraft, record, "mark draft"))
    : record;

const createMark = async (ctx: AuthedCtx): Promise<void> => {
  const req = decodeOrThrow(CreateMarkRequest, createMarkInput(await readJsonRecord(ctx.req)), "mark");
  sendJson(ctx.res, 201, await ctx.handlers.createMark(req, ctx.caller));
};

const markCrop = async (ctx: AuthedCtx): Promise<void> => {
  const id = markIdParam(ctx);
  sendPng(ctx.res, orNotFound(await ctx.handlers.getMarkCropPng(id), `mark ${id} not found`));
};

const replyMark = async (ctx: AuthedCtx): Promise<void> => {
  const id = markIdParam(ctx);
  const req = await readDecoded(ctx, AckMarkRequest);
  sendJson(ctx.res, 200, orNotFound(await ctx.handlers.ackMark(id, req, ctx.caller), `mark ${id} not found`));
};

const updateMark = async (ctx: AuthedCtx): Promise<void> => {
  const id = markIdParam(ctx);
  const req = await readDecoded(ctx, UpdateMarkRequest);
  sendJson(ctx.res, 200, orNotFound(await ctx.handlers.updateMark(id, req, ctx.caller), `mark ${id} not found`));
};

const resolveMark = async (ctx: AuthedCtx): Promise<void> => {
  const id = markIdParam(ctx);
  sendJson(ctx.res, 200, orNotFound(await ctx.handlers.resolveMark(id, ctx.caller), `mark ${id} not found`));
};

const submitFeedback = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.handlers.submitFeedback(await readDecoded(ctx, SubmitFeedbackRequest), ctx.caller));

const setPalette = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.handlers.setPalette(await readDecoded(ctx, SetPaletteRequest), ctx.caller));

const setCanvas = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.handlers.setCanvas(await readDecoded(ctx, SetCanvasRequest), ctx.caller));

const mutateCanvas = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.handlers.mutateCanvas(await readDecoded(ctx, MutateCanvasRequest), ctx.caller));

const annotate = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.handlers.annotate(await readDecoded(ctx, AnnotateRequest), ctx.caller));

const annotations = async ({ url, res, handlers, caller }: AuthedCtx): Promise<void> => {
  const record = {
    ...queryRecord(url, ["cardId"]),
    ...(flag(url, "includeResolved") ? { includeResolved: true } : {}),
  };
  sendJson(
    res,
    200,
    await handlers.readAnnotations(decodeOrThrow(ReadAnnotationsQuery, record, "annotations query"), caller),
  );
};

const registerWebhook = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(
    ctx.res,
    201,
    await ctx.handlers.registerWebhook(await readDecoded(ctx, RegisterWebhookRequest), ctx.caller),
  );

const deleteWebhook = async (ctx: AuthedCtx): Promise<void> => {
  const id = decodeParam(ctx.params["id"]);
  const out = await ctx.handlers.deleteWebhook(id, ctx.caller);
  if (!out.deleted) throw new NotFoundError({ message: `webhook ${id} not found` });
  sendJson(ctx.res, 200, out);
};

const approve = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.opts.auth.approve(await readDecoded(ctx, ApproveRequest), ctx.caller));

const revoke = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.opts.auth.revoke(await readDecoded(ctx, RevokeRequest), ctx.caller));

const grants = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, { grants: await ctx.opts.auth.listGrants(ctx.caller) });

// ── workspace ───────────────────────────────────────────────────────────────

const projectIdParam = (ctx: RequestCtx): ProjectId => {
  const raw = decodeParam(ctx.params["id"]);
  return orNotFound(parseProjectId(raw), `project ${raw} not found`);
};

const boardIdParam = (ctx: RequestCtx): BoardId => {
  const raw = decodeParam(ctx.params["id"]);
  return orNotFound(parseBoardId(raw), `board ${raw} not found`);
};

const workspace = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.opts.workspace.view(ctx.caller));

const feed = async (ctx: AuthedCtx): Promise<void> => {
  const query = decodeOrThrow(FeedQuery, queryRecord(ctx.url, ["limit"]), "feed query");
  sendJson(ctx.res, 200, await ctx.opts.workspace.feed(query, ctx.caller));
};

const createProject = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(
    ctx.res,
    201,
    await ctx.opts.workspace.createProject(await readDecoded(ctx, CreateProjectRequest), ctx.caller),
  );

const updateProject = async (ctx: AuthedCtx): Promise<void> => {
  const req = await readDecoded(ctx, UpdateProjectRequest);
  sendJson(ctx.res, 200, await ctx.opts.workspace.updateProject(projectIdParam(ctx), req, ctx.caller));
};

const deleteProject = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.opts.workspace.deleteProject(projectIdParam(ctx), ctx.caller));

const createBoard = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 201, await ctx.opts.workspace.createBoard(await readDecoded(ctx, CreateBoardRequest), ctx.caller));

const updateBoard = async (ctx: AuthedCtx): Promise<void> => {
  const req = await readDecoded(ctx, UpdateBoardRequest);
  sendJson(ctx.res, 200, await ctx.opts.workspace.updateBoard(boardIdParam(ctx), req, ctx.caller));
};

const deleteBoard = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 200, await ctx.opts.workspace.deleteBoard(boardIdParam(ctx), ctx.caller));

// ── SSE ─────────────────────────────────────────────────────────────────────

/** `seq: 0` events (`workspace.updated`) carry no `id:` so they never rewind the board's `Last-Event-ID`. */
const formatSse = (event: DeskEvent): string =>
  `${event.seq === 0 ? "" : `id: ${event.seq}\n`}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

/** `Last-Event-ID` (set by EventSource on reconnect) wins over a stale `?since=` when it is newer. */
const streamSince = (ctx: Pick<RequestCtx, "url" | "req">): number => {
  const querySince = ctx.url.rawQuery === "" ? null : ctx.url.searchParams().get("since");
  return Math.max(nonNegativeInt(querySince), nonNegativeInt(headerValue(ctx.req, "last-event-id")));
};

const STREAM_DONE: IteratorReturnResult<undefined> = { done: true, value: undefined };

/** One live feed (SSE or WebSocket): what it subscribes to and how it writes each event. */
interface LiveFeed {
  readonly handlers: DeskApiHandlers;
  readonly caller: Caller;
  readonly since: number;
  readonly write: (event: DeskEvent) => void;
  readonly closed: Promise<IteratorReturnResult<undefined>>;
}

const pumpEvents = async (feed: LiveFeed): Promise<void> => {
  const events = feed.handlers
    .subscribeEvents(feed.since, feed.caller, { includeSelf: feed.caller.kind === "human" })
    [Symbol.asyncIterator]();
  try {
    for (;;) {
      const next = await Promise.race([events.next().catch(() => STREAM_DONE), feed.closed]);
      if (next.done === true) return;
      feed.write(next.value);
    }
  } finally {
    Promise.resolve(events.return?.()).catch(() => undefined);
  }
};

const stream = async (ctx: AuthedCtx): Promise<void> => {
  const release = ctx.gate.acquire();
  const closed = new Promise<IteratorReturnResult<undefined>>((done) => ctx.res.on("close", () => done(STREAM_DONE)));
  ctx.res.writeHead(200, {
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
      write: (event) => ctx.res.write(formatSse(event)),
      closed,
    });
  } finally {
    clearInterval(heartbeat);
    release();
    ctx.res.end();
  }
};

// ── WebSocket ───────────────────────────────────────────────────────────────

const WS_TEMPLATE = "/v1/ws";

/** Everything an upgrade needs: the raw socket replaces `ServerResponse`. */
interface UpgradeCtx extends Pick<RequestCtx, "req" | "url" | "opts" | "gate"> {
  readonly socket: Duplex;
}

/** Same JSON events as `/v1/stream`, one text frame each, with ping frames as the heartbeat. */
const pumpSocket = async (ctx: UpgradeCtx, handlers: DeskApiHandlers, caller: Caller): Promise<void> => {
  const { socket } = ctx;
  const closed = new Promise<IteratorReturnResult<undefined>>((done) => socket.once("close", () => done(STREAM_DONE)));
  socket.on("data", (chunk: Buffer) => {
    if (isCloseFrame(chunk)) socket.end(CLOSE_FRAME);
  });
  const heartbeat = setInterval(() => socket.write(PING_FRAME), ctx.opts.heartbeatMs ?? DEFAULT_HEARTBEAT_MS);
  try {
    await pumpEvents({
      handlers,
      caller,
      since: streamSince(ctx),
      write: (event) => socket.write(textFrame(JSON.stringify(event))),
      closed,
    });
  } finally {
    clearInterval(heartbeat);
    socket.end();
  }
};

/** `GET /v1/ws` upgrade: the `/v1/stream` auth, board scope, and hold-slot rules over RFC 6455 frames. */
const openLiveSocket = async (ctx: UpgradeCtx): Promise<void> => {
  rejectForeignClient(ctx);
  if (ctx.url.pathname !== WS_TEMPLATE || !isWebSocketUpgrade(ctx.req))
    throw new NotFoundError({ message: `route not found: upgrade ${ctx.url.pathname}` });
  const key = headerValue(ctx.req, "sec-websocket-key");
  if (key === null) throw new BadRequestError({ message: "missing Sec-WebSocket-Key", issues: [] });
  const caller = await authenticate(ctx, "GET", WS_TEMPLATE);
  authorize("read", caller);
  const { handlers } = await boardScope(ctx);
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
  socket.end(rejectResponse(status, JSON.stringify(envelope), errorHeaders(deskError)));
};

// ── MCP, assets, static UI ──────────────────────────────────────────────────

const mcp = async (ctx: AuthedCtx): Promise<void> => {
  const response = await handleMcpLineJson(await readBody(ctx.req), ctx.opts.workspace, ctx.caller);
  if (response !== null) return sendJsonRaw(ctx.res, 200, response);
  ctx.res.writeHead(202);
  ctx.res.end();
};

const mcpNoStream = async ({ res }: RequestCtx): Promise<void> =>
  sendJsonRaw(res, 405, MCP_NO_STREAM_BUF, { Allow: "POST" });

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

const mimeOf = (name: string): string => MIME_BY_EXT.get(extname(name).toLowerCase()) ?? "application/octet-stream";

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

/** `index.html` learns its public prefix when Draugh is mounted below the origin root. */
const staticFileBytes = (raw: Buffer, name: string, basePath: string): Buffer =>
  name === "index.html" && basePath !== "" ? Buffer.from(withBasePath(raw.toString("utf8"), basePath), "utf8") : raw;

const loadStaticCached = async (
  root: string,
  name: string,
  basePath: string,
  cache: Map<string, StaticCacheEntry>,
): Promise<StaticCacheEntry | null> => {
  const path = resolveWithin(root, name);
  if (path === null) return null;
  const info = await stat(path).catch(() => null);
  if (info === null || !info.isFile()) return null;
  const existing = cache.get(path);
  if (existing !== undefined && existing.mtimeMs === info.mtimeMs && existing.size === info.size) return existing;
  const bytes = await readFile(path).catch(() => null);
  if (bytes === null) return null;
  return putStaticCache(cache, path, {
    bytes: staticFileBytes(bytes, name, basePath),
    mtimeMs: info.mtimeMs,
    size: info.size,
    etag: `W/"${info.size}-${Math.trunc(info.mtimeMs)}"`,
    mime: mimeOf(name),
    compressible: isCompressibleExt(extname(name)),
    encoded: {},
  });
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

/** Raster images and web videos render inline with byte-range scrubbing; everything else downloads as attachment. */
const asset = async (ctx: AuthedCtx): Promise<void> => {
  const name = decodeParam(ctx.params["id"]);
  const body = orNotFound(await ctx.opts.workspace.readAsset(name), `asset ${name} not found`);
  const mime = mimeOf(name);
  const baseHeaders = {
    "Accept-Ranges": "bytes",
    "Content-Disposition": isSafeInlineMime(mime) ? "inline" : `attachment; filename="${name}"`,
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };
  const rangeHeader = headerValue(ctx.req, "range");
  if (rangeHeader === null) {
    sendBody(ctx.res, 200, mime, body, baseHeaders);
    return;
  }
  const range = parseByteRange(rangeHeader, body.byteLength);
  if (range === null) {
    sendBody(ctx.res, 416, "text/plain; charset=utf-8", "", {
      ...baseHeaders,
      "Content-Range": `bytes */${body.byteLength}`,
    });
    return;
  }
  sendBody(ctx.res, 206, mime, body.subarray(range.start, range.end + 1), {
    ...baseHeaders,
    "Content-Range": `bytes ${range.start}-${range.end}/${body.byteLength}`,
  });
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
  const html = permalinkHtml({
    id,
    title: card.title,
    kind: card.kind,
    publicBase: `${publicOrigin(ctx.req)}${ctx.caches.basePath}`,
    sandboxOrigin: ctx.opts.sandboxOrigin,
    boardQuery: boardQuery(ctx.boardId),
  });
  sendBody(ctx.res, 200, "text/html; charset=utf-8", html, {
    "Content-Security-Policy": permalinkCsp(ctx.opts.sandboxOrigin),
    "Referrer-Policy": "no-referrer",
  });
};

/** The trusted web UI never renders inside another origin's frame, so a hostile page cannot clickjack it. */
const UI_FRAME_HEADERS = {
  "Content-Security-Policy": "frame-ancestors 'self'",
  "X-Frame-Options": "SAMEORIGIN",
} as const;

const staticHeaders = (entry: StaticCacheEntry, encoding: ContentEncoding | null) => ({
  ...UI_FRAME_HEADERS,
  ETag: entry.etag,
  ...(entry.compressible ? { Vary: "Accept-Encoding" } : {}),
  ...(encoding === null ? {} : { "Content-Encoding": encoding }),
});

const assetUpload = async (req: IncomingMessage): Promise<AssetUpload> => {
  const contentType = mimeEssence(headerValue(req, "content-type") ?? "");
  if (contentType !== "application/json")
    return { contentType, bytes: await readBytes(req, assetBodyLimit(contentType)) };
  const body = await readBytes(req, ASSET_ENVELOPE_BODY_LIMIT);
  return envelopeUpload(body) ?? { contentType, bytes: body };
};

/** Raw bytes (their own `Content-Type`) or a base64 JSON envelope in, content-addressed `/a/<id>.<ext>` out. */
const uploadAsset = async (ctx: AuthedCtx): Promise<void> =>
  sendJson(ctx.res, 201, await ctx.opts.workspace.uploadAsset(await assetUpload(ctx.req), ctx.caller));

const serveStatic = async (ctx: RequestCtx, method: string): Promise<void> => {
  const root = ctx.caches.webDistRoot;
  const name = ctx.url.pathname === "/" ? "index.html" : ctx.url.pathname.slice(1);
  const entry =
    root === null || method !== "GET"
      ? null
      : await loadStaticCached(root, name, ctx.caches.basePath, ctx.caches.staticFiles);
  const found = orNotFound(entry, `route not found: ${method} ${ctx.url.pathname}`);
  if (headerValue(ctx.req, "if-none-match") === found.etag) {
    ctx.res.writeHead(304, staticHeaders(found, null));
    ctx.res.end();
    return;
  }
  const encoding = found.compressible ? preferredEncoding(headerValue(ctx.req, "accept-encoding")) : null;
  const body = encoding === null ? found.bytes : compressCached(found.bytes, encoding, found.encoded);
  sendBody(ctx.res, 200, found.mime, body, staticHeaders(found, encoding));
};

// ── routing ─────────────────────────────────────────────────────────────────

const pathPattern = (template: string): RegExp =>
  new RegExp(`^${template.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/:(\w+)/g, "(?<$1>[^/]+)")}$`);

const open = (method: string, template: string, run: (ctx: RequestCtx) => Promise<void>): Route => ({
  method,
  template,
  path: pathPattern(template),
  auth: "tailnet",
  run,
});

const authed = (method: string, template: string, auth: RouteAuth, run: (ctx: AuthedCtx) => Promise<void>): Route => ({
  method,
  template,
  path: pathPattern(template),
  auth,
  run,
});

const ROUTES: ReadonlyArray<Route> = [
  open("GET", "/health", health),
  open("GET", "/llms.txt", agentDoc("text/plain; charset=utf-8", LLMS_TXT_CONTENT)),
  open("GET", "/setup", agentDoc(MARKDOWN_CONTENT_TYPE, AGENT_SETUP_MARKDOWN)),
  open("GET", "/guide", guide),
  open("POST", "/auth/enroll", enroll),
  open("GET", "/auth/enroll/:id", pollEnrollment),
  open("GET", "/mcp", mcpNoStream),
  authed("POST", "/auth/approve", "human", approve),
  authed("POST", "/auth/revoke", "human", revoke),
  authed("GET", "/auth/grants", "human", grants),
  authed("PUT", "/v1/palette", "human", setPalette),
  authed("PUT", "/v1/board/palette", "human", setPalette),
  authed("PUT", "/v1/board/canvas", "human", setCanvas),
  authed("POST", "/v1/board/restore", "human", restoreBoard),
  authed("DELETE", "/v1/cards/:id", "human", deleteCard),
  authed("DELETE", "/v1/projects/:id", "human", deleteProject),
  authed("DELETE", "/v1/boards/:id", "human", deleteBoard),
  authed("GET", "/v1/openapi.json", "read", async ({ res }) => sendJsonRaw(res, 200, OPENAPI_JSON_BUF)),
  authed("GET", "/v1/kits", "read", async ({ res }) => sendJsonRaw(res, 200, KITS_JSON_BUF)),
  authed("POST", "/mcp", "read", mcp),
  authed("GET", "/v1/board", "read", board),
  authed("GET", "/v1/board/history", "read", boardHistory),
  authed("GET", "/v1/trace", "read", readTrace),
  authed("POST", "/v1/trace", "write", syncTrace),
  authed("GET", "/v1/annotations", "read", annotations),
  authed("GET", "/v1/workspace", "read", workspace),
  authed("GET", "/v1/feed", "read", feed),
  authed("GET", "/v1/cards/:id", "read", getCard),
  authed("GET", "/v1/cards/:id/history", "read", cardHistory),
  authed("GET", "/v1/cards/:id/markdown", "read", getCardMarkdown),
  authed("GET", "/v1/marks", "read", listMarks),
  authed("GET", "/v1/marks/:id/crop.png", "read", markCrop),
  authed("GET", "/v1/stream", "read", stream),
  authed("GET", "/p/:id", "read", permalink),
  authed("GET", "/a/:id", "read", asset),
  authed("POST", "/v1/viewport/focus", "read", focusViewport),
  authed("POST", "/v1/test-card", "write", async (ctx) =>
    sendJson(ctx.res, 200, await ctx.handlers.sendTestCard(ctx.caller)),
  ),
  authed("POST", "/v1/assets", "write", uploadAsset),
  authed("POST", "/v1/projects", "write", createProject),
  authed("PATCH", "/v1/projects/:id", "write", updateProject),
  authed("POST", "/v1/boards", "write", createBoard),
  authed("PATCH", "/v1/boards/:id", "write", updateBoard),
  authed("PUT", "/v1/cards/:id", "write", putCard),
  authed("PATCH", "/v1/cards/:id/frame", "write", patchFrame),
  authed("POST", "/v1/cards/revert", "write", revertCard),
  authed("POST", "/v1/cards/:id/fork", "write", forkCard),
  authed("POST", "/v1/edges", "write", edgeRoute("connect")),
  authed("DELETE", "/v1/edges", "write", edgeRoute("disconnect")),
  authed("POST", "/v1/canvas/primitives", "write", drawCanvas),
  authed("PATCH", "/v1/board/canvas", "write", mutateCanvas),
  authed("POST", "/v1/canvas/annotate", "write", annotate),
  authed("POST", "/v1/marks", "write", createMark),
  authed("PATCH", "/v1/marks/:id", "write", updateMark),
  authed("POST", "/v1/marks/:id/resolve", "write", resolveMark),
  authed("POST", "/v1/marks/:id/reply", "write", replyMark),
  authed("POST", "/v1/feedback/submit", "human", submitFeedback),
  authed("POST", "/v1/ingest/x", "ingest", ingestX),
  authed("POST", "/v1/webhooks", "webhooks", registerWebhook),
  authed("DELETE", "/v1/webhooks/:id", "webhooks", deleteWebhook),
];

const EMPTY_PARAMS: Readonly<Record<string, string>> = {};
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
  if (exact !== undefined) return { route: exact, params: EMPTY_PARAMS };
  const dynamic = DYNAMIC_ROUTES.get(method);
  if (dynamic === undefined) return null;
  for (const route of dynamic) {
    const match = route.path.exec(pathname);
    if (match !== null) return { route, params: match.groups ?? EMPTY_PARAMS };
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
  if (opts.tailnetOnly && !isTailnetOrLoopbackIp(String(req.socket.remoteAddress))) {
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
    Location: `${caches.basePath}${url.pathname}${withoutKeyQuery(url.rawQuery)}`,
    "Set-Cookie": keyCookieHeader(key, requestScheme(req) === "https", caches.basePath),
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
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
  if (found === null) return serveStatic({ ...base, ...main, params: EMPTY_PARAMS }, method);
  const ctx: RequestCtx = { ...base, ...main, params: found.params };
  const { route } = found;
  if (route.auth === "tailnet") return route.run(ctx);
  const caller = await authenticate(ctx, method, route.template);
  authorize(route.auth, caller);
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
  const basePath = normalizeBasePath(opts.basePath);
  const caches: ServerCaches = {
    boards: createLruCache(BOARD_CACHE_LIMITS, (entry) => entry.body.byteLength),
    boardHistory: createLruCache(HISTORY_CACHE_LIMITS, (body) => body.byteLength),
    staticFiles: new Map(),
    webDistRoot: opts.webDistDir === undefined ? null : resolve(opts.webDistDir),
    basePath,
  };
  const server = createServer((req, res) => {
    dispatch({ req, res, url: routedUrl(req, basePath), opts, gate, caches }).catch((err: unknown) =>
      sendFailure(res, err),
    );
  });
  const track = trackLiveSockets(server);
  server.on("upgrade", (req: IncomingMessage, socket: Duplex) => {
    track(socket);
    openLiveSocket({ req, socket, url: routedUrl(req, basePath), opts, gate }).catch((err: unknown) =>
      rejectSocket(socket, err),
    );
  });
  return { server, getHeldConnections: gate.count };
};
