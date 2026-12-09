#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { Server } from "node:http";
import { hostname } from "node:os";
import { extname, join, resolve } from "node:path";
import { Context, Effect, Layer, ManagedRuntime, Option, Schema } from "effect";
import { AuthStoreLayer } from "./adapters/auth/store.ts";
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
import { GitBoardStoreLayer } from "./adapters/git/store.ts";
import { WorkspaceStoreLayer } from "./adapters/git/workspace.ts";
import { createSandboxServer, type SandboxCard } from "./adapters/http/sandbox.ts";
import { createDeskHttpServer } from "./adapters/http/server.ts";
import { runStdioMcp } from "./adapters/mcp/server.ts";
import { isDeskError } from "./adapters/mcp/tools.ts";
import { makeAuthHandlers } from "./control/handlers.ts";
import { makeWorkspaceHandlers } from "./control/workspace.ts";
import {
  AGENT_SETUP_MARKDOWN,
  AckMarkRequest,
  DeskEvent,
  IngestXRequest,
  PutCardRequest,
  withOrigin,
  type Caller,
  type DeskApiHandlers,
} from "./domain/api.ts";
import { InstanceId, SCOPES, Scope, parseCardId, parseMarkId, type CardId, type CardKind } from "./domain/board.ts";
import { decodeDeskEnv, type DeskEnv } from "./domain/env.ts";
import type { BoardListView, MarkSummaryView } from "./domain/views.ts";
import { DEFAULT_BOARD_ID, type BoardId, type WorkspaceHandlers } from "./domain/workspace.ts";
import type { AuthStore } from "./ports/auth.ts";
import type { CaptureService } from "./ports/capture.ts";
import { BadRequestError, NotFoundError, toApiErrorEnvelope, type InternalError } from "./ports/errors.ts";
import type { EventBus } from "./ports/events.ts";
import type { GitBoardStore } from "./ports/git-store.ts";
import type { XHydrator } from "./ports/hydrator.ts";
import type { WorkspaceStore } from "./ports/workspace.ts";

const PROJECT_ROOT = resolve(import.meta.dirname, "..");

const USAGE = `Usage: draugh <command>
  serve [--host <ip>] [--port 4242]       HTTP API + /mcp + web UI, and the /s/:id sandbox
  mcp                                     Local stdio MCP bridge
  daemon install|status|restart|uninstall macOS launchd daemon
  enroll <name@label> --url <draugh-url>  Device-code enrollment against a running Draugh
  setup [--url <draugh-url>]              Print the agent setup snippet for AGENTS.md / CLAUDE.md
  auth list|approve <code>|revoke <inst>  Manage agent grants on the running Draugh [--url] [--scopes a,b]
  test                                    Idempotent welcome card connection check
  guide                                   Print the HTML card design guide
  board [--json]                          Board snapshot without card bodies
  marks [--open] [--json]                 Human red-pen marks
  read <card-id> [--raw]                  Card content + base version
  put <card-id> <file> [-m msg]           Write a card [--kind] [--base] [--key]
  ingest <x-url-or-id...> [--threads]     Hydrate X posts onto the board
  ack <mark-id> [--commit sha] [msg]      Reply to a mark [--status seen|working|addressed]
  watch [--since seq] [--marks]           Stream board events as NDJSON; --marks prints one line per new mark
                                          --url / DRAUGH_URL follows a running Draugh (DRAUGH_TOKEN, DRAUGH_BOARD)`;

// ── argv ─────────────────────────────────────────────────────────────────────

interface ParsedCli {
  readonly values: ReadonlyMap<string, string>;
  readonly booleans: ReadonlySet<string>;
  readonly pos: ReadonlyArray<string>;
}

const BOOLEAN_FLAGS: ReadonlySet<string> = new Set(["json", "marks", "open", "raw", "threads"]);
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

type DeskServices = GitBoardStore | AuthStore | XHydrator | EventBus | CaptureService | WorkspaceStore | DeskWorkspace;
type DeskRuntime = ManagedRuntime.ManagedRuntime<DeskServices, InternalError>;

const buildDeskLayer = (env: DeskEnv, fetchImpl: typeof fetch, held: RuntimeCtx["held"]) =>
  Layer.effect(DeskWorkspace, makeWorkspaceHandlers({ getHeldConnections: () => held.count() })).pipe(
    Layer.provideMerge(buildPortsLayer(env, fetchImpl)),
  );

const buildPortsLayer = (env: DeskEnv, fetchImpl: typeof fetch) =>
  Layer.mergeAll(
    GitBoardStoreLayer(env.boardDir),
    AuthStoreLayer({ persistPath: join(env.boardDir, "auth.json"), approveBaseUrl: originOf(env.host, env.port) }),
    XHydratorLayer({ fetchImpl }),
    EventBusLayer({ boardDir: env.boardDir, fetchImpl }),
    CaptureServiceLayer({ xProfileDir: env.xProfileDir, assetsDir: join(env.boardDir, "assets") }),
    WorkspaceStoreLayer({ boardDir: env.boardDir, fetchImpl }),
  );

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

/** Serves the latest bytes when `rev` is omitted or matches the current revision number or head commit SHA. */
const matchesCurrentRev = async (
  handlers: DeskApiHandlers,
  id: CardId,
  cardRev: number,
  rev: string | null,
): Promise<boolean> => {
  if (rev === null || rev === String(cardRev)) return true;
  const history = await handlers.cardHistory(id, { limit: 1 });
  return history !== null && history[0]?.sha === rev;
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
  if (card === null || !(await matchesCurrentRev(handlers, id, card.rev, rev))) return null;
  return { id: card.id, kind: card.kind, content: card.content, kits: card.kits };
};

const serve = async ({ env, io, runtime, workspace, held }: RuntimeCtx): Promise<number> => {
  const urls = { api: originOf(env.host, env.port), sandbox: originOf(env.host, env.sandboxPort) };
  const desk = createDeskHttpServer({
    workspace,
    auth: await runtime.runPromise(makeAuthHandlers),
    assetsDir: join(env.boardDir, "assets"),
    webDistDir: env.webDistDir,
    tailnetOnly: env.tailnetOnly,
    sandboxOrigin: urls.sandbox,
  });
  held.count = desk.getHeldConnections;
  const sandbox = createSandboxServer({
    loadCard: (id, rev, board) => loadSandboxCard(workspace, id, rev, board),
    mainOrigin: urls.api,
    tailnetOnly: env.tailnetOnly,
  });
  try {
    await listen(desk.server, env.port, env.host);
    await listen(sandbox, env.sandboxPort, env.host);
    await io.untilShutdown(urls);
  } finally {
    await Promise.all([close(desk.server), close(sandbox)]);
  }
  return 0;
};

const mcp = async ({ io, workspace }: RuntimeCtx): Promise<number> => {
  const ended = new Promise<void>((done) => io.stdin.once("end", () => done()));
  runStdioMcp(workspace, MCP_CALLER, io.stdin, io.stdout);
  await ended;
  return 0;
};

// ── board commands ───────────────────────────────────────────────────────────

const markLine = (mark: MarkSummaryView): string =>
  `${mark.id}  ${mark.status}  ${mark.target.cardId ?? "-"}  ${mark.text.replace(/\s+/g, " ")}`;

const boardSummary = (view: BoardListView): ReadonlyArray<string> => [
  `head ${view.head ?? "(none)"} · seq ${view.seq} · palette ${view.palette}`,
  `cards (${view.cards.length})`,
  ...view.cards.map((card) => `  ${card.id}  ${card.kind}  v${card.rev}  ${card.title}`),
  `open marks (${view.openMarks.length})`,
  ...view.openMarks.map((mark) => `  ${markLine(mark)}`),
];

const board = async ({ cli, io, handlers }: RuntimeCtx): Promise<number> => {
  const view = await handlers.snapshot({}, CLI_CALLER);
  if (cli.booleans.has("json")) return printJson(io, view);
  io.log(boardSummary(view).join("\n"));
  return 0;
};

const marks = async ({ cli, io, handlers }: RuntimeCtx): Promise<number> => {
  const page = await handlers.listMarks({ status: cli.booleans.has("open") ? "open" : "all" }, CLI_CALLER);
  if (cli.booleans.has("json")) return printJson(io, page);
  io.log([...page.items.map(markLine), `nextSeq ${page.nextSeq}`].join("\n"));
  return 0;
};

const requireCardId = (raw: string | undefined): CardId => {
  const id = raw === undefined ? null : parseCardId(raw);
  if (id === null) throw usageError(`Not a valid card id: ${raw ?? "(missing)"}`);
  return id;
};

const read = async ({ cli, io, handlers }: RuntimeCtx): Promise<number> => {
  const id = requireCardId(cli.pos[0]);
  const card = await handlers.getCard(id, { raw: cli.booleans.has("raw") }, CLI_CALLER);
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
const currentBase = async (handlers: DeskApiHandlers, id: CardId): Promise<string | null> =>
  (await handlers.getCard(id, {}, CLI_CALLER))?.baseVersion ?? null;

const put = async ({ cli, io, handlers }: RuntimeCtx): Promise<number> => {
  const id = requireCardId(cli.pos[0]);
  const file = cli.pos[1];
  if (file === undefined) throw usageError("Usage: draugh put <card-id> <file> [-m msg]");
  const req = Schema.decodeUnknownSync(PutCardRequest)({
    kind: cli.values.get("kind") ?? KIND_BY_EXT.get(extname(file).toLowerCase()) ?? "md",
    content: readFileSync(file, "utf8"),
    baseVersion: cli.values.get("base") ?? (await currentBase(handlers, id)),
    idempotencyKey: cli.values.get("key") ?? randomUUID(),
    ...optional("commitMessage", cli.values.get("message")),
  });
  return printJson(io, await handlers.putCard(id, req, CLI_CALLER));
};

const ingest = async ({ cli, io, handlers }: RuntimeCtx): Promise<number> => {
  const req = Schema.decodeUnknownSync(IngestXRequest)({
    refs: cli.pos,
    includeThreads: cli.booleans.has("threads"),
    idempotencyKey: cli.values.get("key") ?? randomUUID(),
  });
  return printJson(io, await handlers.ingestX(req, CLI_CALLER));
};

const ack = async ({ cli, io, handlers }: RuntimeCtx): Promise<number> => {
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
  const res = await handlers.ackMark(id, req, CLI_CALLER);
  if (res === null) throw new NotFoundError({ message: `Mark ${id} not found. Run draugh marks to list mark ids.` });
  return printJson(io, res);
};

const MARK_NEXT_STEPS = "inspect it with list_marks and get_mark_crop, revise the card, then ack_mark";

/** NDJSON by default; `--marks` keeps one plain line per new human mark, sized for a background monitor notification. */
const watchLine = (cli: ParsedCli, event: DeskEvent, board: string): string | null => {
  if (!cli.booleans.has("marks")) return JSON.stringify(event);
  if (event.type !== "mark.created") return null;
  const target = event.cardId === null ? "the canvas" : `card ${event.cardId}`;
  return `Draugh mark ${event.markId} on ${target} (board ${board}) by ${event.instance}: ${MARK_NEXT_STEPS}`;
};

const logWatched = ({ cli, io }: LocalCtx, event: DeskEvent, board: string): void => {
  const line = watchLine(cli, event, board);
  if (line !== null) io.log(line);
};

const watchLocal = async (ctx: RuntimeCtx): Promise<number> => {
  for await (const event of ctx.handlers.subscribeEvents(numFlag(ctx.cli, "since") ?? 0, CLI_CALLER)) {
    logWatched(ctx, event, DEFAULT_BOARD_ID);
    if (ctx.io.signal.aborted) break;
  }
  return 0;
};

const guide = async ({ io, handlers }: RuntimeCtx): Promise<number> => {
  io.log((await handlers.designGuide()).markdown);
  return 0;
};

const sendTestCard = async ({ io, handlers }: RuntimeCtx): Promise<number> =>
  printJson(io, await handlers.sendTestCard(CLI_CALLER));

// ── remote: enroll + auth talk to a running Draugh over HTTP ──────────────────

const ErrorEnvelope = Schema.Struct({ error: Schema.Struct({ code: Schema.String, message: Schema.String }) });

const failureMessage = (status: number, payload: unknown): string => {
  const envelope = Schema.decodeUnknownOption(ErrorEnvelope)(payload);
  return Option.match(envelope, {
    onNone: () => `HTTP ${status}`,
    onSome: ({ error }) => `${error.code}: ${error.message}`,
  });
};

const requestJson = async <S extends Schema.Decoder<unknown>>(
  io: CliIo,
  schema: S,
  url: string,
  body?: unknown,
): Promise<S["Type"]> => {
  const res = await io.fetchImpl(url, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "content-type": "application/json" },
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
const remoteBase = ({ cli, io }: LocalCtx): string | undefined =>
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

// ── remote watch: follows a running Draugh's SSE stream ───────────────────────

const decodeStreamEvent = Schema.decodeUnknownOption(Schema.fromJsonString(DeskEvent));
const SSE_DATA_PREFIX = "data: ";
const BoardSeq = Schema.Struct({ seq: Schema.Int });

const remoteGet = async (io: CliIo, url: string): Promise<Response> => {
  const token = envValue(io, "DRAUGH_TOKEN");
  const res = await io.fetchImpl(url, {
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
    signal: io.signal,
  });
  if (!res.ok) throw new Error(failureMessage(res.status, await res.json().catch(() => null)));
  return res;
};

/** `--marks` without `--since` starts at the board's current seq, so a fresh monitor never replays old marks. */
const remoteSince = async ({ cli, io }: LocalCtx, boardUrl: string): Promise<number> => {
  const since = numFlag(cli, "since");
  if (since !== undefined || !cli.booleans.has("marks")) return since ?? 0;
  return Schema.decodeUnknownSync(BoardSeq)(await (await remoteGet(io, boardUrl)).json()).seq;
};

/** Complete lines of a text stream whose chunks split anywhere, as SSE frames do. */
const streamLines = async function* (body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let tail = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    const text = tail + decoder.decode(value, { stream: true });
    const complete = text.lastIndexOf("\n") + 1;
    yield* text.slice(0, complete).split("\n");
    tail = text.slice(complete);
  }
};

/** Returns when the server ends the stream; a monitor re-runs the command to reconnect. */
const watchRemote = async (ctx: LocalCtx, base: string): Promise<number> => {
  const board = ctx.cli.values.get("board") ?? envValue(ctx.io, "DRAUGH_BOARD") ?? DEFAULT_BOARD_ID;
  const scope = `board=${encodeURIComponent(board)}`;
  const since = await remoteSince(ctx, `${base}/v1/board?${scope}`);
  const res = await remoteGet(ctx.io, `${base}/v1/stream?${scope}&since=${since}`);
  if (res.body === null) return 0;
  for await (const line of streamLines(res.body)) {
    const event = line.startsWith(SSE_DATA_PREFIX) ? decodeStreamEvent(line.slice(SSE_DATA_PREFIX.length)) : null;
    if (event !== null && Option.isSome(event)) logWatched(ctx, event.value, board);
  }
  return 0;
};

/** Grants live in the daemon's memory, so `auth` goes through its `/auth/*` routes as the loopback human. */
const auth = async (ctx: LocalCtx): Promise<number> => {
  const run = AUTH_SUBCOMMANDS.get(ctx.cli.pos[0] ?? "");
  if (run === undefined) throw usageError("Usage: draugh auth list|approve <code>|revoke <instance>");
  return run(ctx, ctx.cli.values.get("url") ?? originOf(ctx.env.host, ctx.env.port));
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
        runtime: io.launchd,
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
    const runtime = ManagedRuntime.make(buildDeskLayer(ctx.env, ctx.io.fetchImpl, held));
    try {
      const workspace = await runtime.runPromise(Effect.service(DeskWorkspace));
      return await command({ ...ctx, runtime, workspace, handlers: workspace.main, held });
    } finally {
      await runtime.dispose();
    }
  };

/** A separate process only sees a running Draugh's live events over HTTP, so a URL switches `watch` to its stream. */
const watch = async (ctx: LocalCtx): Promise<number> => {
  const base = remoteBase(ctx);
  return base === undefined ? withRuntime(watchLocal)(ctx) : watchRemote(ctx, base);
};

const COMMANDS: ReadonlyMap<string, (ctx: LocalCtx) => Promise<number>> = new Map([
  ["daemon", daemon],
  ["enroll", enroll],
  ["setup", setup],
  ["auth", auth],
  ["serve", withRuntime(serve)],
  ["mcp", withRuntime(mcp)],
  ["test", withRuntime(sendTestCard)],
  ["guide", withRuntime(guide)],
  ["board", withRuntime(board)],
  ["marks", withRuntime(marks)],
  ["read", withRuntime(read)],
  ["put", withRuntime(put)],
  ["ingest", withRuntime(ingest)],
  ["ack", withRuntime(ack)],
  ["watch", watch],
]);

const dispatch = async (cmd: string, cli: ParsedCli, io: CliIo): Promise<number> => {
  const command = COMMANDS.get(cmd);
  if (command === undefined) {
    io.log(USAGE);
    return cmd === "help" ? 0 : 1;
  }
  return command({ cli, io, env: decodeDeskEnv(envWithFlags(cli, io.env), PROJECT_ROOT, existsSync) });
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
