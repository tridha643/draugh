#!/usr/bin/env node
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Server } from "node:http";
import { homedir, hostname } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import { Context, Effect, Layer, ManagedRuntime, Option, Predicate, Schema } from "effect";
import { AuthStoreLayer } from "./adapters/auth/store.ts";
import { AssetStoreLayer } from "./adapters/fs/assets.ts";
import { CaptureServiceLayer } from "./adapters/chromium/capture.ts";
import {
  daemonStatus,
  installDaemon,
  restartDaemon,
  uninstallDaemon,
  type LaunchdRuntime,
} from "./adapters/daemon/launchd.ts";
import { EventBusLayer } from "./adapters/events/bus.ts";
import { XHydratorLayer } from "./adapters/fxtwitter/client.ts";
import type { Sql } from "postgres";
import { connectDatabase, connectWatchDatabase } from "./adapters/kyber/database.ts";
import { eventLog } from "./adapters/kyber/events.ts";
import { BoardStoreLayer } from "./adapters/kyber/store.ts";
import { WorkspaceStoreLayer } from "./adapters/kyber/workspace.ts";
import { createRenderTokenCodec } from "./adapters/http/render-token.ts";
import { createSandboxServer, type SandboxCard } from "./adapters/http/sandbox.ts";
import {
  ensureRemoteBoard,
  failureMessage,
  forwardMcpLine,
  httpBoardClient,
  type HttpClientOptions,
} from "./adapters/http/client.ts";
import { createDeskHttpServer } from "./adapters/http/server.ts";
import { followReviews, runChannel } from "./adapters/mcp/channel.ts";
import { localMcpHandler, runStdioMcp, withMcpBoard } from "./adapters/mcp/server.ts";
import { isDeskError } from "./adapters/mcp/tools.ts";
import { localBoardClient } from "./control/client.ts";
import { makeAuthHandlers } from "./control/handlers.ts";
import { makeWorkspaceHandlers } from "./control/workspace.ts";
import {
  AGENT_SETUP_MARKDOWN,
  AckMarkRequest,
  IngestXRequest,
  PutCardRequest,
  withOrigin,
  type Caller,
  type DeskApiHandlers,
  type DeskEvent,
} from "./domain/api.ts";
import { InstanceId, SCOPES, Scope, parseCardId, parseMarkId, type CardId, type CardKind } from "./domain/board.ts";
import { assetAddress } from "./domain/assets.ts";
import { decodeDeskEnv, type DeskEnv } from "./domain/env.ts";
import { channelNotice, isChannelEvent, type ChannelNotice } from "./domain/events.ts";
import { installStopHook } from "./domain/hook.ts";
import { assetExtensionForMime, assetMimeForFilename } from "./domain/limits.ts";
import { MAX_TRACE_STEPS } from "./domain/trace.ts";
import { parseClaudeTranscript } from "./domain/transcript.ts";
import {
  DEFAULT_BOARD_ID,
  DEFAULT_PROJECT_ID,
  parseBoardId,
  BoardId,
  type WorkspaceHandlers,
} from "./domain/workspace.ts";
import type { AssetStore } from "./ports/assets.ts";
import type { AuthStore } from "./ports/auth.ts";
import type { CaptureService } from "./ports/capture.ts";
import type { BoardClient, CliBoard, CliMark, CliMarkPage } from "./ports/client.ts";
import {
  BadRequestError,
  ConflictError,
  NotFoundError,
  toApiErrorEnvelope,
  type InternalError,
} from "./ports/errors.ts";
import type { EventBus } from "./ports/events.ts";
import type { BoardStore } from "./ports/board-store.ts";
import type { XHydrator } from "./ports/hydrator.ts";
import type { WorkspaceStore } from "./ports/workspace.ts";

const PROJECT_ROOT = resolve(import.meta.dirname, "..");

const USAGE = `Usage: draugh <command>
  migrate                                 Import and verify all boards in Postgres
  serve [--host <ip>] [--port 4242]       HTTP API + /mcp + web UI, and the /s/:id sandbox
  mcp                                     Stdio MCP: in-process, or forwarded to --url's /mcp
  channel [--url] [--token] [--board id]  Claude Code channel: stdio MCP that pushes each Send to agent review
                                          from every board, or only --board [--since seq]
  version | --version                     CLI version (and the --url server's health)
  daemon install|status|restart|uninstall macOS launchd daemon
  enroll <name@label> --url <draugh-url>  Device-code enrollment against a running Draugh
  setup [--url <draugh-url>]              Print the agent setup snippet for AGENTS.md / CLAUDE.md
  auth list|approve <code>|revoke <inst>  Manage agent grants on the running Draugh [--url] [--scopes a,b]
  test                                    Idempotent welcome card connection check
  guide                                   Print the HTML card design guide
  board | ls [--json]                     Board snapshot without card bodies
  marks [--open] [--json|--tern]          Human red-pen marks, optionally as a native Tern table
  read <card-id> [--raw]                  Card content + base version
  put <card-id> <file|-> [-m msg]         Write a card [--kind] [--title] [--kits a,b] [--base] [--key]
  ingest <x-url-or-id...> [--threads]     Hydrate X posts onto the board
  ack <mark-id> [--commit sha] [msg]      Reply to a mark [--status seen|working|addressed]
  watch [--since seq] [--compact|--marks] Stream board events as NDJSON; --marks prints one line per Send to
                                          agent review (every board over --url unless --board is set)
  wait [--timeout 30] [--json|--tern]     Block until undelivered human marks arrive (delivered once)
  upload <file> [--type mime]             Upload an asset; prints its content-addressed /a/<id> URL
  asset-url <file> [--type mime]          The /a/<id> URL a file will get, without uploading
  trace-sync <transcript.jsonl>           Sync a Claude Code transcript to the running Draugh's Timeline
                                          [--board id] [--url] [--token]; --hook reads Stop-hook JSON on stdin
  install-hook [--user|--shared]          Add the trace-sync Stop hook to Claude Code settings [--dry-run]

Board commands (board, ls, marks, read, put, ack, watch, wait, upload) talk to a running Draugh when
--url or DRAUGH_URL is set (with --token / DRAUGH_TOKEN, plus DRAUGH_EXE_DEV_TOKEN for an exe.dev VM),
else open the board directly; --board / DRAUGH_BOARD picks the board (default main). T3 Code uses a board per thread unless you pick one.`;

// ── argv ─────────────────────────────────────────────────────────────────────

interface ParsedCli {
  readonly values: ReadonlyMap<string, string>;
  readonly booleans: ReadonlySet<string>;
  readonly pos: ReadonlyArray<string>;
}

const BOOLEAN_FLAGS: ReadonlySet<string> = new Set([
  "compact",
  "json",
  "marks",
  "open",
  "raw",
  "tern",
  "threads",
  "hook",
  "user",
  "shared",
  "dry-run",
]);
const SHORT_FLAGS: ReadonlyMap<string, string> = new Map([["-m", "message"]]);

const flagKey = (tok: string): string | null =>
  SHORT_FLAGS.get(tok) ?? (tok.startsWith("--") && tok.length > 2 ? tok.slice(2) : null);

/** Boolean flags never take a value; every other flag consumes the next token. */
export const parseCliArgs = (argv: ReadonlyArray<string>): ParsedCli => {
  const values = new Map<string, string>();
  const booleans = new Set<string>();
  const pos: Array<string> = [];
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i] ?? "";
    const key = flagKey(tok);
    if (key === null) {
      if (tok !== "--") pos.push(tok);
    } else if (BOOLEAN_FLAGS.has(key)) {
      booleans.add(key);
    } else {
      i += 1;
      values.set(key, argv[i] ?? "");
    }
  }
  return { values, booleans, pos };
};

const numFlag = (cli: ParsedCli, key: string): number | undefined => {
  const raw = cli.values.get(key);
  const n = raw === undefined ? Number.NaN : Number(raw);
  return Number.isInteger(n) ? n : undefined;
};

const optional = <V>(key: string, value: V | undefined): Record<string, V> =>
  value === undefined ? {} : { [key]: value };

const usageError = (message: string): BadRequestError => new BadRequestError({ message, issues: [] });

// ── wiring ───────────────────────────────────────────────────────────────────

/** Everything a command touches outside the process; tests swap in temp dirs, streams, and fetch servers. */
interface CliIo {
  readonly env: Record<string, string | undefined>;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
  readonly fetchImpl: typeof fetch;
  readonly launchd: LaunchdRuntime;
  readonly stdin: NodeJS.ReadableStream;
  readonly stdout: NodeJS.WritableStream;
  /** `install-hook` writes project settings under `cwd` and user settings under `home`. */
  readonly cwd: string;
  readonly home: string;
  /** `watch` stops after the event that sees this aborted. */
  readonly signal: AbortSignal;
  /** `serve` keeps both servers up until this settles. */
  readonly untilShutdown: (urls: ServeUrls) => Promise<void>;
}

interface ServeUrls {
  readonly api: string;
  readonly sandbox: string;
}

/** Every board's handlers; runtime disposal closes the non-main boards' stores and event logs. */
class DeskWorkspace extends Context.Service<DeskWorkspace, WorkspaceHandlers>()("draugh/main/DeskWorkspace") {}

type DeskServices =
  | AssetStore
  | BoardStore
  | AuthStore
  | XHydrator
  | EventBus
  | CaptureService
  | WorkspaceStore
  | DeskWorkspace;
type DeskRuntime = ManagedRuntime.ManagedRuntime<DeskServices, InternalError>;

const buildDeskLayer = (sql: Sql, watchSql: Sql, env: DeskEnv, fetchImpl: typeof fetch, held: RuntimeCtx["held"]) =>
  Layer.effect(DeskWorkspace, makeWorkspaceHandlers({ getHeldConnections: () => held.count() })).pipe(
    Layer.provideMerge(buildPortsLayer(sql, watchSql, env, fetchImpl)),
  );

const buildPortsLayer = (sql: Sql, watchSql: Sql, env: DeskEnv, fetchImpl: typeof fetch) => {
  const blockedWebhookPorts = new Set([env.port, env.sandboxPort]);
  const assetsDir = join(env.boardDir, "assets");
  return Layer.mergeAll(
    BoardStoreLayer(sql, env.boardDir),
    AuthStoreLayer({
      tailscaleLogins: env.tailscaleLogins,
      tailscaleServe: env.tailscaleServe,
      exeDevEmails: env.exeDevEmails,
      persistPath: join(env.boardDir, "auth.json"),
      approveBaseUrl: originOf(env.host, env.port),
    }),
    XHydratorLayer({ fetchImpl }),
    EventBusLayer({
      eventLog: eventLog(sql, env.boardDir, watchSql),
      boardDir: env.boardDir,
      fetchImpl,
      allowedWebhookHosts: env.webhookAllowedHosts,
      blockedWebhookPorts,
    }),
    CaptureServiceLayer({
      allowedOrigins: new Set([originOf(env.host, env.port), originOf(env.host, env.sandboxPort)]),
      xProfileDir: env.xProfileDir,
      assetsDir,
    }),
    WorkspaceStoreLayer({
      sql,
      watchSql,
      boardDir: env.boardDir,
      fetchImpl,
      allowedWebhookHosts: env.webhookAllowedHosts,
      blockedWebhookPorts,
    }),
    AssetStoreLayer(assetsDir),
  );
};

const localCaller = (instance: string, kind: Caller["kind"], scopes: ReadonlyArray<Scope>): Caller => ({
  kind,
  instance: Schema.decodeSync(InstanceId)(instance),
  scopes: new Set(scopes),
});

/** The human at this machine's terminal. */
const CLI_CALLER = localCaller("local@cli", "human", SCOPES);
/** A local agent attached over stdio; agent kind so human-only tools stay human-only. */
const MCP_CALLER = localCaller("local@mcp", "agent", SCOPES);
/** The sandbox server reads card bytes on behalf of the board UI. */
const SANDBOX_CALLER = localCaller("sandbox@desk", "agent", ["read"]);

const originOf = (host: string, port: number): string => `http://${host.includes(":") ? `[${host}]` : host}:${port}`;

interface RuntimeCtx {
  readonly cli: ParsedCli;
  readonly env: DeskEnv;
  readonly io: CliIo;
  readonly runtime: DeskRuntime;
  readonly workspace: WorkspaceHandlers;
  /** Board `main`, which every CLI board command reads and writes. */
  readonly handlers: DeskApiHandlers;
  /** `serve` points this at the HTTP server's held-connection count. */
  readonly held: { count: () => number };
}

interface LocalCtx {
  readonly cli: ParsedCli;
  readonly env: DeskEnv;
  readonly io: CliIo;
}

interface BoardCtx extends LocalCtx {
  readonly client: BoardClient;
  readonly boardId: BoardId;
}

const printJson = (io: CliIo, value: unknown): number => {
  io.log(JSON.stringify(value, null, 2));
  return 0;
};

// ── serve / mcp ──────────────────────────────────────────────────────────────

const listen = (server: Server, port: number, host: string): Promise<void> =>
  new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(port, host, () => done());
  });

const close = (server: Server): Promise<void> =>
  new Promise((done) => {
    server.closeAllConnections();
    server.close(() => done());
  });

/** The latest bytes + version when `rev` is omitted or current; otherwise the bytes at commit `rev`. */
const contentAtRev = async (
  handlers: DeskApiHandlers,
  card: { readonly id: CardId; readonly rev: number; readonly baseVersion: string; readonly content: string },
  rev: string | null,
): Promise<{ readonly content: string; readonly version: string } | null> => {
  if (rev === null || rev === String(card.rev)) return { content: card.content, version: card.baseVersion };
  const content = await handlers.cardContentAt(card.id, rev);
  return content === null ? null : { content, version: rev };
};

/** A board that is unknown or cannot be opened renders as a missing card. */
const boardHandlers = (workspace: WorkspaceHandlers, board: BoardId): Promise<DeskApiHandlers | null> =>
  workspace.board(board).catch(() => null);

const loadSandboxCard = async (
  workspace: WorkspaceHandlers,
  id: CardId,
  rev: string | null,
  board: BoardId,
): Promise<SandboxCard | null> => {
  const handlers = await boardHandlers(workspace, board);
  if (handlers === null) return null;
  const card = await handlers.getCard(id, { raw: true }, SANDBOX_CALLER);
  if (card === null) return null;
  const loaded = await contentAtRev(handlers, card, rev);
  return loaded === null
    ? null
    : { id: card.id, kind: card.kind, title: card.title, ...loaded, kits: card.kits, meta: card.meta };
};

const serve = async ({ env, io, runtime, workspace, held }: RuntimeCtx): Promise<number> => {
  const urls = { api: originOf(env.host, env.port), sandbox: originOf(env.host, env.sandboxPort) };
  const renderTokens = createRenderTokenCodec();
  const sandbox = createSandboxServer({
    loadCard: (id, rev, board) => loadSandboxCard(workspace, id, rev, board),
    mainOrigin: urls.api,
    assetOrigin: env.exeDevEmails.size ? "" : urls.api,
    tailnetOnly: env.tailnetOnly,
    allowedParentOrigins: env.allowedOrigins,
    trustProxy: env.trustProxy,
    publicRead: env.publicRead,
    verifyRenderToken: renderTokens.verify,
  });
  const desk = createDeskHttpServer({
    workspace,
    relayDir: envValue(io, "DRAUGH_RELAY_DIR"),
    auth: await runtime.runPromise(makeAuthHandlers),
    webDistDir: env.webDistDir,
    tailnetOnly: env.tailnetOnly,
    sandboxOrigin: urls.sandbox,
    publicRead: env.publicRead,
    basePath: env.basePath,
    trustProxy: env.trustProxy,
    ...(env.exeDevEmails.size ? { exeDev: true, sandbox } : {}),
    allowedOrigins: env.allowedOrigins,
    signRenderToken: renderTokens.sign,
    renderTokenTtlMs: renderTokens.ttlMs,
  });
  held.count = desk.getHeldConnections;
  try {
    await listen(desk.server, env.port, env.host);
    await listen(sandbox, env.sandboxPort, env.host);
    await io.untilShutdown(urls);
  } finally {
    await Promise.all([close(desk.server), close(sandbox)]);
  }
  return 0;
};

const serveStdio = async (io: CliIo, handle: Parameters<typeof runStdioMcp>[0]): Promise<number> => {
  const ended = new Promise<void>((done) => io.stdin.once("end", () => done()));
  runStdioMcp(handle, io.stdin, io.stdout);
  await ended;
  return 0;
};

/** The one board a follower is pinned to, or `null` to follow every board. */
const pinnedBoard = (raw: string | null): BoardId | null => {
  if (raw === null) return null;
  const id = parseBoardId(raw);
  if (id === null) throw usageError(`Not a valid board id: ${raw}`);
  return id;
};

/**
 * Claude Code channel bridge to a running Draugh (`--url`, `DRAUGH_URL`, or this machine's daemon): relays MCP calls
 * to its `/mcp` and pushes each Send to agent review from every board (or `--board`) until stdin closes.
 */
const channel = async (ctx: LocalCtx): Promise<number> => {
  const { cli, io, env } = ctx;
  const baseUrl = remoteBase(ctx) ?? originOf(env.host, env.port);
  const target = boardTarget(ctx, baseUrl);
  await target.prepare?.();
  const stop = new AbortController();
  io.stdin.once("end", () => stop.abort());
  await runChannel({
    baseUrl,
    token: setting(ctx, "token", "DRAUGH_TOKEN"),
    boardId: target.pin,
    since: numFlag(cli, "since") ?? null,
    fetchImpl: io.fetchImpl,
    input: io.stdin,
    output: io.stdout,
    signal: stop.signal,
  });
  return 0;
};

const localMcp = async (ctx: RuntimeCtx): Promise<number> => {
  const target = boardTarget(ctx, ctx.workspace);
  return serveStdio(ctx.io, withMcpBoard(localMcpHandler(ctx.workspace, MCP_CALLER), target.pin, target.prepare));
};

// ── board commands ───────────────────────────────────────────────────────────

const markLine = (mark: typeof CliMark.Type): string =>
  `${mark.id}  ${mark.status}  ${mark.target.cardId ?? "-"}  ${mark.text.replace(/\s+/g, " ")}`;

const boardSummary = (view: typeof CliBoard.Type): ReadonlyArray<string> => [
  `head ${view.head ?? "(none)"} · seq ${view.seq} · palette ${view.palette}`,
  `cards (${view.cards.length})`,
  ...view.cards.map((card) => `  ${card.id}  ${card.kind}  v${card.rev}  ${card.title}`),
  `open marks (${view.openMarks.length})`,
  ...view.openMarks.map((mark) => `  ${markLine(mark)}`),
];

const board = async ({ cli, io, client }: BoardCtx): Promise<number> => {
  const view = await client.snapshot();
  if (cli.booleans.has("json")) return printJson(io, view);
  io.log(boardSummary(view).join("\n"));
  return 0;
};

const printMarks = async ({ cli, io }: LocalCtx, page: typeof CliMarkPage.Type): Promise<number> => {
  if (cli.booleans.has("json")) return printJson(io, page);
  const fallback = [...page.items.map(markLine), `nextSeq ${page.nextSeq}`].join("\n");
  if (!cli.booleans.has("tern")) {
    io.log(fallback);
    return 0;
  }
  const { print, ui } = await import("@stencil-hq/tern");
  const table = ui.table({
    cols: [
      { id: "mark", head: "Mark", mono: true },
      { id: "status", head: "Status" },
      { id: "card", head: "Card" },
      { id: "text", head: "Feedback", grow: 1 },
    ],
    rows: page.items.map(({ id, status, target, text }) => ({
      id,
      cells: { mark: id, status, card: target.cardId ?? "Board", text },
    })),
  });
  await print(ui.card({ head: "Draugh marks", meta: `nextSeq ${page.nextSeq}` }, table), {
    app: "draugh",
    input: io.stdin,
    output: io.stdout,
    env: io.env,
    fallback,
  });
  return 0;
};

const marks = async (ctx: BoardCtx): Promise<number> =>
  printMarks(ctx, await ctx.client.listMarks({ status: ctx.cli.booleans.has("open") ? "open" : "all" }));

const DEFAULT_WAIT_SECONDS = 30;

const wait = async (ctx: BoardCtx): Promise<number> =>
  printMarks(ctx, await ctx.client.waitForFeedback(numFlag(ctx.cli, "timeout") ?? DEFAULT_WAIT_SECONDS));

const requireCardId = (raw: string | undefined): CardId => {
  const id = raw === undefined ? null : parseCardId(raw);
  if (id === null) throw usageError(`Not a valid card id: ${raw ?? "(missing)"}`);
  return id;
};

const read = async ({ cli, io, client }: BoardCtx): Promise<number> => {
  const id = requireCardId(cli.pos[0]);
  const card = await client.getCard(id, cli.booleans.has("raw"));
  if (card === null) throw new NotFoundError({ message: `Card ${id} not found. Run draugh board to list card ids.` });
  io.log(`X-Desk-Base-Version: ${card.baseVersion}`);
  io.log(card.content);
  if (card.truncated) io.log(`(truncated at ${card.content.length} of ${card.totalBytes} bytes; pass --raw)`);
  return 0;
};

const KIND_BY_EXT: ReadonlyMap<string, CardKind> = new Map([
  [".html", "html"],
  [".htm", "html"],
  [".md", "md"],
  [".diff", "diff"],
  [".patch", "diff"],
  [".glsl", "shader"],
  [".frag", "shader"],
]);

/** Without `--base`, writes over the card's current version, or creates it when absent. */
const currentBase = async (client: BoardClient, id: CardId): Promise<string | null> =>
  (await client.getCard(id))?.baseVersion ?? null;

/** `-` reads the card body from stdin. */
const cardContent = (io: CliIo, file: string): Promise<string> =>
  file === "-" ? text(io.stdin) : Promise.resolve(readFileSync(file, "utf8"));

const put = async ({ cli, io, client }: BoardCtx): Promise<number> => {
  const id = requireCardId(cli.pos[0]);
  const file = cli.pos[1];
  if (file === undefined) throw usageError("Usage: draugh put <card-id> <file|-> [-m msg]");
  const req = Schema.decodeUnknownSync(PutCardRequest)({
    kind: cli.values.get("kind") ?? KIND_BY_EXT.get(extname(file).toLowerCase()) ?? "md",
    content: await cardContent(io, file),
    baseVersion: cli.values.get("base") ?? (await currentBase(client, id)),
    idempotencyKey: cli.values.get("key") ?? randomUUID(),
    ...optional("commitMessage", cli.values.get("message")),
    ...optional("title", cli.values.get("title")),
    ...optional("kits", cli.values.get("kits")?.split(",")),
  });
  return printJson(io, await client.putCard(id, req));
};

const ingest = async ({ cli, io, handlers }: RuntimeCtx): Promise<number> => {
  const req = Schema.decodeUnknownSync(IngestXRequest)({
    refs: cli.pos,
    includeThreads: cli.booleans.has("threads"),
    idempotencyKey: cli.values.get("key") ?? randomUUID(),
  });
  return printJson(io, await handlers.ingestX(req, CLI_CALLER));
};

const ack = async ({ cli, io, client }: BoardCtx): Promise<number> => {
  const [rawId = "", ...words] = cli.pos;
  const id = parseMarkId(rawId);
  if (id === null) throw usageError(`Not a valid mark id: ${rawId || "(missing)"}`);
  const commitSha = cli.values.get("commit");
  const body = words.join(" ");
  const req = Schema.decodeUnknownSync(AckMarkRequest)({
    status: cli.values.get("status") ?? (commitSha === undefined ? "seen" : "addressed"),
    ...optional("commitSha", commitSha),
    ...optional("body", body === "" ? undefined : body),
  });
  const res = await client.ackMark(id, req);
  if (res === null) throw new NotFoundError({ message: `Mark ${id} not found. Run draugh marks to list mark ids.` });
  return printJson(io, res);
};

/** A review notice on one line, since each line a background monitor prints becomes one notification. */
const reviewLine = (notice: ChannelNotice): string => notice.content.replaceAll("\n", " ");

/** `#m3 mark.created "Hero" tri@mac: tighten this` for a still-open mark; `null` for every non-mark event. */
const compactLine = async (client: BoardClient, event: DeskEvent): Promise<string | null> => {
  if (event.markId === null) return null;
  const view = await client.snapshot();
  const mark = view.openMarks.find((open) => open.id === event.markId);
  if (mark === undefined) return `#${event.markId} ${event.type} by ${event.instance}`;
  const title = view.cards.find((card) => card.id === mark.target.cardId)?.title ?? "-";
  return `#${mark.id} ${event.type} ${JSON.stringify(title)} ${mark.author}: ${mark.text.replace(/\s+/g, " ")}`;
};

const formatWatchLine = (
  cli: ParsedCli,
  client: BoardClient,
  event: DeskEvent,
  board: string,
): Promise<string | null> => {
  if (cli.booleans.has("marks")) {
    const marks = (event.marks ?? []).map((mark) => ({ id: mark.id, cardId: mark.cardId, cardTitle: null, mark }));
    return Promise.resolve(isChannelEvent(event) ? reviewLine(channelNotice({ event, boardId: board, marks })) : null);
  }
  if (cli.booleans.has("compact")) return compactLine(client, event);
  return Promise.resolve(JSON.stringify(event));
};

const watch = async (ctx: BoardCtx): Promise<number> => {
  const { cli, io, client } = ctx;
  const board = ctx.boardId;
  const since = numFlag(cli, "since") ?? 0;
  for await (const event of client.events(since, io.signal)) {
    const line = await formatWatchLine(cli, client, event, board);
    if (line !== null) io.log(line);
    if (io.signal.aborted) break;
  }
  return 0;
};

/** `watch --marks` over HTTP: one line per submitted review on every board, or only the pinned one. */
const watchReviews = async (ctx: LocalCtx, url: string): Promise<number> => {
  const target = boardTarget(ctx, url);
  await target.prepare?.();
  await followReviews(
    {
      baseUrl: url.replace(/\/+$/, ""),
      token: setting(ctx, "token", "DRAUGH_TOKEN"),
      boardId: target.pin,
      since: numFlag(ctx.cli, "since") ?? null,
      fetchImpl: ctx.io.fetchImpl,
      signal: ctx.io.signal,
    },
    (notice) => ctx.io.log(reviewLine(notice)),
  );
  return 0;
};

const watchCommand = (ctx: LocalCtx): Promise<number> => {
  const url = remoteUrl(ctx);
  return url !== null && ctx.cli.booleans.has("marks") ? watchReviews(ctx, url) : withBoard(watch)(ctx);
};

/** `--type`, else the file extension's MIME type; `""` lets the server name what it cannot accept. */
const assetTypeOf = (cli: ParsedCli, file: string): string =>
  cli.values.get("type") ?? assetMimeForFilename(file) ?? "";

const requireFile = (cli: ParsedCli, usage: string): string => {
  const file = cli.pos[0];
  if (file === undefined) throw usageError(usage);
  return file;
};

const upload = async ({ cli, io, client }: BoardCtx): Promise<number> => {
  const file = requireFile(cli, "Usage: draugh upload <file> [--type mime]");
  return printJson(io, await client.uploadAsset({ contentType: assetTypeOf(cli, file), bytes: readFileSync(file) }));
};

/** Asset ids hash the bytes, so the URL is known before (or without) uploading. */
const assetUrl = async (ctx: LocalCtx): Promise<number> => {
  const file = requireFile(ctx.cli, "Usage: draugh asset-url <file> [--type mime]");
  const contentType = assetTypeOf(ctx.cli, file);
  const ext = assetExtensionForMime(contentType);
  if (ext === null) throw usageError(`unsupported asset type '${contentType}'; pass --type <mime>`);
  const { id, name, sha256 } = assetAddress(readFileSync(file), ext);
  return printJson(ctx.io, { id, url: `${remoteUrl(ctx) ?? ""}/a/${name}`, sha256 });
};

const guide = async ({ io, handlers }: RuntimeCtx): Promise<number> => {
  io.log((await handlers.designGuide()).markdown);
  return 0;
};

const migrate = async ({ io, workspace }: RuntimeCtx): Promise<number> => {
  const { boards } = await workspace.view(CLI_CALLER);
  return printJson(io, { boards: boards.map(({ id, cardCount }) => ({ id, cardCount })) });
};

const sendTestCard = async ({ io, handlers }: RuntimeCtx): Promise<number> =>
  printJson(io, await handlers.sendTestCard(CLI_CALLER));

// ── remote: enroll + auth talk to a running Draugh over HTTP ──────────────────

const requestJson = async <S extends Schema.Decoder<unknown>>(
  io: CliIo,
  schema: S,
  url: string,
  body?: unknown,
  token?: string,
): Promise<S["Type"]> => {
  const res = await io.fetchImpl(url, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: body === undefined ? null : JSON.stringify(body),
  });
  const payload: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new Error(failureMessage(res.status, payload));
  return Schema.decodeUnknownSync(schema)(payload);
};

const Ticket = Schema.Struct({ enrollmentId: Schema.String, userCode: Schema.String, approveUrl: Schema.String });
const PollStatus = Schema.Struct({ status: Schema.String, token: Schema.optionalKey(Schema.String) });

const decodeScopes = (raw: string | undefined, fallback: ReadonlyArray<Scope>): ReadonlyArray<Scope> =>
  raw === undefined ? fallback : Schema.decodeUnknownSync(Schema.Array(Scope))(raw.split(","));

const DEFAULT_AGENT_SCOPES: ReadonlyArray<Scope> = ["read", "write"];

const pollUntilSettled = async (io: CliIo, url: string): Promise<typeof PollStatus.Type> => {
  const status = await requestJson(io, PollStatus, url);
  return status.status === "pending" ? pollUntilSettled(io, url) : status;
};

/** Plugin and shell configs export unset options as empty strings, so blank means unset. */
const envValue = (io: CliIo, key: string): string | undefined => {
  const value = io.env[key]?.trim() ?? "";
  return value === "" ? undefined : value;
};

/** `--url`, else `DRAUGH_URL`: the running Draugh a remote command talks to. */
const remoteBase = ({ cli, io }: Pick<LocalCtx, "cli" | "io">): string | undefined =>
  (cli.values.get("url") ?? envValue(io, "DRAUGH_URL"))?.replace(/\/+$/, "");

const enroll = async (ctx: LocalCtx): Promise<number> => {
  const { cli, io } = ctx;
  const [name, label] = (cli.pos[0] ?? "").split("@");
  const base = remoteBase(ctx);
  if (name === undefined || label === undefined || base === undefined) {
    throw usageError("Usage: draugh enroll <name@label> --url <draugh-url>");
  }
  const requestedScopes = decodeScopes(cli.values.get("scopes"), DEFAULT_AGENT_SCOPES);
  const ticket = await requestJson(io, Ticket, `${base}/auth/enroll`, {
    name,
    label,
    host: hostname(),
    requestedScopes,
  });
  io.error(`Ask the human to approve code ${ticket.userCode}: ${ticket.approveUrl}`);
  const status = await pollUntilSettled(io, `${base}/auth/enroll/${ticket.enrollmentId}?wait=60`);
  if (status.token === undefined) throw new Error(`Enrollment ${status.status}; run draugh enroll again.`);
  io.log(status.token);
  return 0;
};

const Grant = Schema.Struct({
  instance: Schema.String,
  scopes: Schema.Array(Schema.String),
  approvedBy: Schema.String,
  approvedAt: Schema.String,
});

const GrantList = Schema.Struct({ grants: Schema.Array(Grant) });
const Revoked = Schema.Struct({ revoked: Schema.Boolean });

const AUTH_SUBCOMMANDS: ReadonlyMap<string, (ctx: LocalCtx, base: string) => Promise<number>> = new Map([
  [
    "list",
    async ({ io }: LocalCtx, base: string) => printJson(io, await requestJson(io, GrantList, `${base}/auth/grants`)),
  ],
  [
    "approve",
    async ({ cli, io }: LocalCtx, base: string) => {
      const scopes = decodeScopes(cli.values.get("scopes"), DEFAULT_AGENT_SCOPES);
      return printJson(
        io,
        await requestJson(io, Grant, `${base}/auth/approve`, { userCode: cli.pos[1] ?? "", scopes }),
      );
    },
  ],
  [
    "revoke",
    async ({ cli, io }: LocalCtx, base: string) =>
      printJson(io, await requestJson(io, Revoked, `${base}/auth/revoke`, { instance: cli.pos[1] ?? "" })),
  ],
]);

const setup = async (ctx: LocalCtx): Promise<number> => {
  ctx.io.log(withOrigin(AGENT_SETUP_MARKDOWN, remoteBase(ctx) ?? originOf(ctx.env.host, ctx.env.port)));
  return 0;
};

/** Grants live in the daemon's memory, so `auth` goes through its `/auth/*` routes as the loopback human. */
const auth = async (ctx: LocalCtx): Promise<number> => {
  const run = AUTH_SUBCOMMANDS.get(ctx.cli.pos[0] ?? "");
  if (run === undefined) throw usageError("Usage: draugh auth list|approve <code>|revoke <instance>");
  return run(ctx, ctx.cli.values.get("url") ?? originOf(ctx.env.host, ctx.env.port));
};

// ── trace ────────────────────────────────────────────────────────────────────

const TraceSynced = Schema.Struct({ added: Schema.Number, count: Schema.Number });

/** The trace lives in the daemon's memory, so a sync goes through `POST /v1/trace`; re-syncs replace by file name. */
const syncTranscript = ({ cli, io, env }: LocalCtx, path: string): Promise<typeof TraceSynced.Type> => {
  const steps = parseClaudeTranscript(readFileSync(path, "utf8")).slice(-MAX_TRACE_STEPS);
  const base = (cli.values.get("url") ?? originOf(env.host, env.port)).replace(/\/+$/, "");
  const board = cli.values.get("board");
  const url = `${base}/v1/trace${board === undefined ? "" : `?board=${encodeURIComponent(board)}`}`;
  return requestJson(io, TraceSynced, url, { steps, source: basename(path) }, cli.values.get("token"));
};

const StopHookInput = Schema.fromJsonString(Schema.Struct({ transcript_path: Schema.String }));

const syncFromHook = async (ctx: LocalCtx): Promise<void> => {
  const input = Schema.decodeUnknownSync(StopHookInput)(await text(ctx.io.stdin));
  await syncTranscript(ctx, input.transcript_path);
};

/** As a Claude Code Stop hook (`--hook`) a failed sync must never surface: no output, exit 0. */
const traceSync = async (ctx: LocalCtx): Promise<number> => {
  if (ctx.cli.booleans.has("hook")) {
    await syncFromHook(ctx).catch(() => null);
    return 0;
  }
  const path = ctx.cli.pos[0];
  if (path === undefined) {
    throw usageError("Usage: draugh trace-sync <transcript.jsonl> [--board id] [--url draugh-url] [--token token]");
  }
  return printJson(ctx.io, await syncTranscript(ctx, path));
};

/** Project-local by default; `--shared` is the committed project file and `--user` every project's. */
const hookSettingsPath = ({ cli, io }: LocalCtx): string => {
  if (cli.booleans.has("user")) return join(io.home, ".claude", "settings.json");
  return join(io.cwd, ".claude", cli.booleans.has("shared") ? "settings.json" : "settings.local.json");
};

/** Wraps one shell argument in POSIX single quotes so `$`, `` ` ``, `\`, and `"` are never expanded. */
export const shellQuote = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;

const installHook = async (ctx: LocalCtx): Promise<number> => {
  const path = hookSettingsPath(ctx);
  const current = existsSync(path)
    ? Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))(readFileSync(path, "utf8"))
    : {};
  const command = `${shellQuote(process.execPath)} ${shellQuote(join(PROJECT_ROOT, "src", "main.ts"))} trace-sync --hook`;
  const { settings, status } = Option.getOrThrowWith(installStopHook(current, command), () =>
    usageError(`${path} is not a Claude Code settings object; fix it, then run install-hook again.`),
  );
  const dryRun = ctx.cli.booleans.has("dry-run");
  if (status === "installed" && !dryRun) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`);
  }
  return printJson(ctx.io, { path, status, dryRun, settings });
};

// ── daemon ───────────────────────────────────────────────────────────────────

const DAEMON_SUBCOMMANDS: ReadonlyMap<string, (ctx: LocalCtx) => string> = new Map([
  [
    "install",
    ({ env, io }: LocalCtx) =>
      installDaemon({
        projectRoot: PROJECT_ROOT,
        host: env.host,
        port: env.port,
        sandboxPort: env.sandboxPort,
        tailscaleLogins: env.tailscaleLogins,
        tailscaleServe: env.tailscaleServe,
        runtime: io.launchd,
        relayDir: envValue(io, "DRAUGH_RELAY_DIR"),
      }),
  ],
  ["status", ({ io }: LocalCtx) => daemonStatus(io.launchd)],
  ["restart", ({ io }: LocalCtx) => restartDaemon(io.launchd)],
  ["uninstall", ({ io }: LocalCtx) => uninstallDaemon(io.launchd)],
]);

const daemon = async (ctx: LocalCtx): Promise<number> => {
  const run = DAEMON_SUBCOMMANDS.get(ctx.cli.pos[0] ?? "");
  if (run === undefined) throw usageError("Usage: draugh daemon install|status|restart|uninstall");
  ctx.io.log(run(ctx));
  return 0;
};

// ── entry ────────────────────────────────────────────────────────────────────

/** `--host` / `--port` override `DESK_HOST` / `DESK_PORT` for `serve`, `daemon install`, and `auth`. */
const envWithFlags = (cli: ParsedCli, raw: CliIo["env"]): CliIo["env"] => ({
  ...raw,
  ...optional("DESK_HOST", cli.values.get("host")),
  ...optional("DESK_PORT", cli.values.get("port")),
});

/** Builds the layer stack for one command and disposes it (closing Chromium and flushing state) afterwards. */
const withRuntime =
  (command: (ctx: RuntimeCtx) => Promise<number>) =>
  async (ctx: LocalCtx): Promise<number> => {
    const held = { count: () => 0 };
    const url = ctx.io.env["DESK_DATABASE_URL"];
    const sql = await connectDatabase(url);
    const watchSql = connectWatchDatabase(url);
    const runtime = ManagedRuntime.make(buildDeskLayer(sql, watchSql, ctx.env, ctx.io.fetchImpl, held));
    try {
      const workspace = await runtime.runPromise(Effect.service(DeskWorkspace));
      return await command({ ...ctx, runtime, workspace, handlers: workspace.main, held });
    } finally {
      await runtime.dispose().finally(() => sql.end().finally(() => watchSql.end()));
    }
  };

// ── remote: board commands, mcp, and version against a running Draugh ───────

/** `--<flag>` wins over its `DRAUGH_*` variable; blank env strings count as unset. */
const setting = ({ cli, io }: Pick<LocalCtx, "cli" | "io">, flag: string, envKey: string): string | null =>
  cli.values.get(flag) ?? envValue(io, envKey) ?? null;

const remoteUrl = (ctx: LocalCtx): string | null => setting(ctx, "url", "DRAUGH_URL");

const httpOptions = (ctx: LocalCtx, url: string, board: BoardId | null): HttpClientOptions => ({
  url,
  token: setting(ctx, "token", "DRAUGH_TOKEN"),
  board,
  fetchImpl: ctx.io.fetchImpl,
});

/** T3 supplies an opaque thread id to stdio children. Never infer it from the shared daemon process. */
const boardTarget = (ctx: LocalCtx, backend: string | WorkspaceHandlers) => {
  const pinned = pinnedBoard(setting(ctx, "board", "DRAUGH_BOARD"));
  const thread = envValue(ctx.io, "T3CODE_THREAD_ID");
  if (pinned !== null || thread === undefined) return { pin: pinned, boardId: pinned ?? DEFAULT_BOARD_ID };
  const digest = createHash("sha256").update(thread).digest("hex").slice(0, 24);
  const id = Schema.decodeSync(BoardId)(`t3-${digest}`);
  const board = { id, projectId: DEFAULT_PROJECT_ID, name: `T3 · ${digest}` };
  const prepare = async () => {
    if (Predicate.isString(backend)) return ensureRemoteBoard(httpOptions(ctx, backend, null), board);
    try {
      await backend.createBoard(board, MCP_CALLER);
    } catch (err) {
      if (!(err instanceof ConflictError)) throw err;
    }
  };
  return { pin: id, boardId: id, prepare };
};

/** Over HTTP when a Draugh URL is configured, so writes reach its live event bus; else straight to the board. */
const withBoard =
  (command: (ctx: BoardCtx) => Promise<number>) =>
  async (ctx: LocalCtx): Promise<number> => {
    const url = remoteUrl(ctx);
    if (url !== null) {
      const target = boardTarget(ctx, url);
      await target.prepare?.();
      return command({
        ...ctx,
        boardId: target.boardId,
        client: httpBoardClient(httpOptions(ctx, url, target.pin)),
      });
    }
    return withRuntime(async (rt) => {
      const target = boardTarget(ctx, rt.workspace);
      await target.prepare?.();
      const { boardId } = target;
      return command({
        ...rt,
        boardId,
        client: localBoardClient(rt.workspace, await rt.workspace.board(boardId), CLI_CALLER),
      });
    })(ctx);
  };

/** Forwarded to `<url>/mcp` so stdio clients share the daemon's SSE stream and `focus_viewport`. */
const mcp = async (ctx: LocalCtx): Promise<number> => {
  const url = remoteUrl(ctx);
  if (url === null) return withRuntime(localMcp)(ctx);
  const target = boardTarget(ctx, url);
  return serveStdio(ctx.io, withMcpBoard(forwardMcpLine(httpOptions(ctx, url, null)), target.pin, target.prepare));
};

const PackageJson = Schema.fromJsonString(Schema.Struct({ version: Schema.String }));
const Health = Schema.Struct({ status: Schema.String, seq: Schema.Number });

const version = async (ctx: LocalCtx): Promise<number> => {
  const pkg = Schema.decodeUnknownSync(PackageJson)(readFileSync(join(PROJECT_ROOT, "package.json"), "utf8"));
  ctx.io.log(`draugh ${pkg.version}`);
  const url = remoteUrl(ctx);
  if (url === null) return 0;
  const health = await requestJson(ctx.io, Health, `${url.replace(/\/+$/, "")}/health`);
  ctx.io.log(`server ${url} ${health.status} · seq ${health.seq}`);
  return 0;
};

const COMMANDS: ReadonlyMap<string, (ctx: LocalCtx) => Promise<number>> = new Map([
  ["daemon", daemon],
  ["enroll", enroll],
  ["setup", setup],
  ["auth", auth],
  ["trace-sync", traceSync],
  ["install-hook", installHook],
  ["version", version],
  ["--version", version],
  ["asset-url", assetUrl],
  ["migrate", withRuntime(migrate)],
  ["serve", withRuntime(serve)],
  ["mcp", mcp],
  ["channel", channel],
  ["test", withRuntime(sendTestCard)],
  ["guide", withRuntime(guide)],
  ["ingest", withRuntime(ingest)],
  ["board", withBoard(board)],
  ["ls", withBoard(board)],
  ["marks", withBoard(marks)],
  ["read", withBoard(read)],
  ["put", withBoard(put)],
  ["ack", withBoard(ack)],
  ["watch", watchCommand],
  ["wait", withBoard(wait)],
  ["upload", withBoard(upload)],
]);

/**
 * exe.dev's proxy wants its own token on every request to a private VM. It gets a separate header, so `Authorization`
 * still carries the Draugh token. Only the remote Draugh receives it, and a redirect can't carry it elsewhere.
 */
const withExeDevToken = (cli: ParsedCli, io: CliIo): CliIo => {
  const token = envValue(io, "DRAUGH_EXE_DEV_TOKEN");
  const base = remoteBase({ cli, io });
  if (token === undefined || base === undefined) return io;
  const fetchImpl: typeof fetch = (input, init) => {
    if (!String(input).startsWith(`${base}/`)) return io.fetchImpl(input, init);
    const headers = new Headers(init?.headers);
    headers.set("X-Exedev-Authorization", `Bearer ${token}`);
    return io.fetchImpl(input, { ...init, headers, redirect: "error" });
  };
  return { ...io, fetchImpl };
};

const dispatch = async (cmd: string, cli: ParsedCli, io: CliIo): Promise<number> => {
  const command = COMMANDS.get(cmd);
  if (command === undefined) {
    io.log(USAGE);
    return cmd === "help" || cmd === "--help" || cmd === "-h" ? 0 : 1;
  }
  return command({
    cli,
    io: withExeDevToken(cli, io),
    env: decodeDeskEnv(envWithFlags(cli, io.env), PROJECT_ROOT, existsSync),
  });
};

const describeError = (err: unknown): string => {
  if (isDeskError(err)) return JSON.stringify(toApiErrorEnvelope(err));
  return err instanceof Error ? err.message : String(err);
};

const waitForSignal = (urls: ServeUrls): Promise<void> => {
  console.error(`Draugh listening on ${urls.api} (sandbox ${urls.sandbox})`);
  return new Promise((done) => {
    for (const sig of ["SIGINT", "SIGTERM"] as const) process.once(sig, () => done());
  });
};

const processIo = (): CliIo => ({
  env: process.env,
  log: (line) => console.log(line),
  error: (line) => console.error(line),
  fetchImpl: fetch,
  launchd: {},
  stdin: process.stdin,
  stdout: process.stdout,
  cwd: process.cwd(),
  home: homedir(),
  signal: new AbortController().signal,
  untilShutdown: waitForSignal,
});

export const start = async (argv: ReadonlyArray<string>, overrides: Partial<CliIo> = {}): Promise<number> => {
  const io: CliIo = { ...processIo(), ...overrides };
  const [cmd = "help", ...rest] = argv;
  try {
    return await dispatch(cmd, parseCliArgs(rest), io);
  } catch (err) {
    io.error(describeError(err));
    return 1;
  }
};

if (import.meta.main) process.exit(await start(process.argv.slice(2)));
