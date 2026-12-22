import { forwardMcpLine } from "../adapters/http/client.ts";
import { runChannel } from "../adapters/mcp/channel.ts";
import { localMcpHandler, runStdioMcp } from "../adapters/mcp/server.ts";
import { withMcpBoard } from "../adapters/mcp/board-calls.ts";
import {
  type CliIo,
  type LocalCtx,
  remoteBase,
  originOf,
  cliSetting,
  type RuntimeCtx,
  MCP_CALLER,
  remoteUrl,
  type CliCommands,
} from "./cli-context.ts";
import { boardTarget, httpOptions } from "./board-target.ts";
import { numFlag } from "./cli-args.ts";
import { withRuntime } from "./desk-runtime.ts";

const serveStdio = async (io: CliIo, handle: Parameters<typeof runStdioMcp>[0]): Promise<number> => {
  const ended = new Promise<void>((done) => io.stdin.once("end", () => done()));
  runStdioMcp(handle, io.stdin, io.stdout);
  await ended;
  return 0;
};

const channel = async (ctx: LocalCtx): Promise<number> => {
  const { cli, io, env } = ctx;
  const baseUrl = remoteBase(ctx) ?? originOf(env.host, env.port);
  const target = boardTarget(ctx, baseUrl);
  await target.prepare?.();
  const stop = new AbortController();
  io.stdin.once("end", () => stop.abort());
  await runChannel({
    baseUrl,
    token: cliSetting(ctx, "token", "DRAUGH_TOKEN"),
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

const mcp = async (ctx: LocalCtx): Promise<number> => {
  const url = remoteUrl(ctx);
  if (url === null) return withRuntime(localMcp)(ctx);
  const target = boardTarget(ctx, url);
  return serveStdio(ctx.io, withMcpBoard(forwardMcpLine(httpOptions(ctx, url, null)), target.pin, target.prepare));
};

export const MCP_COMMANDS: CliCommands = [
  ["mcp", mcp],
  ["channel", channel],
];
