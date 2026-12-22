import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { Option, Schema } from "effect";
import { installStopHook } from "../domain/hook.ts";
import { MAX_TRACE_STEPS } from "../domain/trace-format.ts";
import { parseClaudeTranscript } from "../domain/transcript.ts";
import { type LocalCtx, remoteBase, originOf, cliSetting, printJson, type CliCommands } from "./cli-context.ts";
import { requestJson } from "./request-json.ts";
import { usageError } from "./cli-args.ts";
import { PROJECT_ROOT } from "./project-root.ts";

const TraceSynced = Schema.Struct({ added: Schema.Number, count: Schema.Number });

const syncTranscript = ({ cli, io, env }: LocalCtx, path: string): Promise<typeof TraceSynced.Type> => {
  const steps = parseClaudeTranscript(readFileSync(path, "utf8")).slice(-MAX_TRACE_STEPS);
  const base = remoteBase({ cli, io }) ?? originOf(env.host, env.port);
  const board = cli.values.get("board");
  const url = `${base}/v1/trace${board === undefined ? "" : `?board=${encodeURIComponent(board)}`}`;
  return requestJson(
    io,
    TraceSynced,
    url,
    { steps, source: basename(path) },
    cliSetting({ cli, io }, "token", "DRAUGH_TOKEN") ?? undefined,
  );
};

const StopHookInput = Schema.fromJsonString(Schema.Struct({ transcript_path: Schema.String }));

const syncFromHook = async (ctx: LocalCtx): Promise<void> => {
  const input = Schema.decodeUnknownSync(StopHookInput)(await text(ctx.io.stdin));
  await syncTranscript(ctx, input.transcript_path);
};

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

const hookSettingsPath = ({ cli, io }: LocalCtx): string => {
  if (cli.booleans.has("user")) return join(io.home, ".claude", "settings.json");
  return join(io.cwd, ".claude", cli.booleans.has("shared") ? "settings.json" : "settings.local.json");
};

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

export const TRACE_COMMANDS: CliCommands = [
  ["trace-sync", traceSync],
  ["install-hook", installHook],
];
