#!/usr/bin/env node
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { decodeDeskEnv } from "./domain/env.ts";
import { isDeskError, toApiErrorEnvelope } from "./ports/errors.ts";
import { type ParsedCli, optionalField, parseCliArgs } from "./cli/cli-args.ts";
import { type CliIo, type CliCommand, envValue, remoteBase, type ServeUrls } from "./cli/cli-context.ts";
import { SETUP_COMMANDS } from "./cli/setup-commands.ts";
import { CARD_COMMANDS } from "./cli/card-commands.ts";
import { MARK_COMMANDS } from "./cli/mark-commands.ts";
import { ASSET_COMMANDS } from "./cli/asset-commands.ts";
import { TRACE_COMMANDS } from "./cli/trace-commands.ts";
import { MCP_COMMANDS } from "./cli/mcp-commands.ts";
import { manageDaemon } from "./cli/daemon-command.ts";
import { withRuntime } from "./cli/desk-runtime.ts";
import { serveBoards } from "./cli/serve-command.ts";
import { watchCommand } from "./cli/watch-command.ts";
import { PROJECT_ROOT } from "./cli/project-root.ts";

const USAGE = `Usage: draugh <command>
  migrate                                 Import and verify all boards in Postgres
  serve [--host <ip>] [--port 4242]       HTTP API + /mcp + web UI, and the /s/:id sandbox
  mcp                                     Stdio MCP: in-process, or forwarded to --url's /mcp
  channel [--url] [--token] [--board id]  Claude Code channel: stdio MCP that pushes each Send to agent review
                                          from every board, or only --board [--since seq]
  version | --version                     CLI version (and the --url server's health)
  daemon install|status|restart|uninstall macOS launchd daemon
  setup [--url <draugh-url>]              Print the agent setup snippet for AGENTS.md / CLAUDE.md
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

const envWithFlags = (cli: ParsedCli, raw: CliIo["env"]): CliIo["env"] => ({
  ...raw,
  ...optionalField("DESK_HOST", cli.values.get("host")),
  ...optionalField("DESK_PORT", cli.values.get("port")),
});

const COMMANDS: ReadonlyMap<string, CliCommand> = new Map([
  ...SETUP_COMMANDS,
  ...CARD_COMMANDS,
  ...MARK_COMMANDS,
  ...ASSET_COMMANDS,
  ...TRACE_COMMANDS,
  ...MCP_COMMANDS,
  ["daemon", manageDaemon],
  ["serve", withRuntime(serveBoards)],
  ["watch", watchCommand],
]);

// why: exe.dev's proxy reads a header of its own, so `Authorization` still carries the Draugh token.
const withExeDevToken = (cli: ParsedCli, io: CliIo): CliIo => {
  const token = envValue(io, "DRAUGH_EXE_DEV_TOKEN");
  const base = remoteBase({ cli, io });
  if (token === undefined || base === undefined || !URL.parse(base)?.hostname.endsWith(".exe.xyz")) return io;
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

export const startCli = async (argv: ReadonlyArray<string>, overrides: Partial<CliIo> = {}): Promise<number> => {
  const io: CliIo = { ...processIo(), ...overrides };
  const [cmd = "help", ...rest] = argv;
  try {
    return await dispatch(cmd, parseCliArgs(rest), io);
  } catch (err) {
    io.error(describeError(err));
    return 1;
  }
};

if (import.meta.main) process.exit(await startCli(process.argv.slice(2)));
