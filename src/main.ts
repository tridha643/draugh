#!/usr/bin/env node
import { setTimeout as wait } from "node:timers/promises";
import { homedir } from "node:os";
import { decodeDeskEnv } from "./domain/env.ts";
import { type ParsedCli, optionalField, parseCliArgs } from "./cli/cli-args.ts";
import { type CliIo, type CliCommand, envValue, remoteBase, type ServeUrls } from "./cli/cli-context.ts";
import { describeError } from "./cli/describe-error.ts";
import { DESIGN_COMMANDS } from "./cli/design-sync-command.ts";
import { SETUP_COMMANDS } from "./cli/setup-commands.ts";
import { CARD_COMMANDS } from "./cli/card-commands.ts";
import { MARK_COMMANDS } from "./cli/mark-commands.ts";
import { ASSET_COMMANDS } from "./cli/asset-commands.ts";
import { TRACE_COMMANDS } from "./cli/trace-commands.ts";
import { MCP_COMMANDS } from "./cli/mcp-commands.ts";
import { manageDaemon } from "./cli/daemon-command.ts";
import { withRuntime } from "./cli/desk-runtime.ts";
import { serveBoards } from "./cli/serve-command.ts";
import { installedRelay } from "./cli/relay-service.ts";
import { relayCommand } from "./cli/relay-command.ts";
import { watchCommand } from "./cli/watch-command.ts";
import { PROJECT_ROOT } from "./cli/project-root.ts";

const USAGE = `Usage: draugh <command>
  migrate                                 Import and verify all boards in Postgres
  serve [--host <ip>] [--port 4242]       HTTP API + /mcp + web UI, and the /s/:id sandbox
  mcp                                     Stdio MCP: in-process, or forwarded to --url's /mcp
  version | --version                     CLI version (and the --url server's health)
  daemon install|status|restart|uninstall macOS launchd daemon
  setup [--url <draugh-url>]              Print the agent setup snippet for AGENTS.md / CLAUDE.md
  test                                    Idempotent welcome card connection check
  guide [--url <draugh-url>]              Read the current design guide
  board | ls [--json]                     Board snapshot without card bodies
  marks [--open] [--json|--tern]          Human red-pen marks, optionally as a native Tern table
  read <card-id> [--raw]                  Card content + base version
  put <card-id> <file|-> [-m msg]         Write a card [--kind] [--title] [--kits a,b] [--base] [--key]
  ack <mark-id> [--commit sha] [msg]      Reply to a mark [--status seen|working|addressed]
  relay connect|install --url https://host [--board <id>] --folder <Hex capture.folder>
  relay status|held|stop|uninstall       Manage the Hex login service
  watch [--since seq] [--compact|--marks] Stream board events as NDJSON; --marks prints one line per Send to
                                          agent review (every board over --url unless --board is set)
  wait [--timeout 30] [--json|--tern]     Block until undelivered human marks arrive (delivered once)
  upload <file> [--type mime]             Upload an asset; prints its content-addressed /a/<id> URL
  asset-url <file> [--type mime]          The /a/<id> URL a file will get, without uploading
  design-sync <folder> [--once]           Keep one Card per HTML file in a folder up to date as files change
  trace-sync <transcript.jsonl>           Sync a Claude Code transcript to the running Draugh's Timeline
                                          [--board id] [--url] [--token]; --hook reads Stop-hook JSON on stdin
  install-hook [--user|--shared]          Add the trace-sync Stop hook to Claude Code settings [--dry-run]

Board commands (guide, board, ls, marks, read, put, ack, watch, wait, upload, design-sync) talk to a running Draugh when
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
  ...DESIGN_COMMANDS,
  ...MCP_COMMANDS,
  ["daemon", manageDaemon],
  ["serve", withRuntime(serveBoards)],
  ["relay", relayCommand],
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
  if (cmd === "relay" && cli.pos.join(" ") === "run") {
    const worker = installedRelay(io);
    return dispatch(cmd, worker.cli, worker.io);
  }
  const command = COMMANDS.get(cmd);
  if (command === undefined) {
    io.log(USAGE);
    return cmd === "help" || cmd === "--help" || cmd === "-h" ? 0 : 1;
  }
  return command({
    cli,
    io: withExeDevToken(cli, io),
    env: decodeDeskEnv(envWithFlags(cli, io.env), PROJECT_ROOT),
  });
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
  wait,
  launchd: {},
  stdin: process.stdin,
  stdout: process.stdout,
  cwd: process.cwd(),
  home: homedir(),
  signal: new AbortController().signal,
  untilShutdown: waitForSignal,
  reviewDeliveryMs: 2_000,
  designPollMs: 300,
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
