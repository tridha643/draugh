import type { setTimeout as wait } from "node:timers/promises";
import { Context, ManagedRuntime, Schema } from "effect";
import type { LaunchdRuntime } from "../adapters/daemon/launchd.ts";
import type { Caller, DeskApiHandlers } from "../domain/api.ts";
import { InstanceId } from "../domain/board-ids.ts";
import { SCOPES, Scope } from "../domain/board.ts";
import type { DeskEnv } from "../domain/env.ts";
import { BoardId, type WorkspaceHandlers } from "../domain/workspace.ts";
import type { AssetStore } from "../ports/assets.ts";
import type { AuthStore } from "../ports/auth.ts";
import type { CaptureService } from "../ports/capture.ts";
import type { BoardClient } from "../ports/client.ts";
import type { InternalError } from "../ports/errors.ts";
import type { EventBus } from "../ports/events.ts";
import type { BoardStore } from "../ports/board-store.ts";
import type { WorkspaceStore } from "../ports/workspace.ts";
import type { ParsedCli } from "./cli-args.ts";

export interface CliIo {
  readonly env: Record<string, string | undefined>;
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
  readonly fetchImpl: typeof fetch;
  readonly launchd: LaunchdRuntime;
  readonly stdin: NodeJS.ReadableStream;
  readonly stdout: NodeJS.WritableStream;
  readonly cwd: string;
  readonly home: string;
  readonly signal: AbortSignal;
  readonly wait: typeof wait<void>;
  readonly untilShutdown: (urls: ServeUrls) => Promise<void>;
  readonly reviewDeliveryMs: number;
  readonly designPollMs: number;
}

export interface ServeUrls {
  readonly api: string;
  readonly sandbox: string;
}

export class DeskWorkspace extends Context.Service<DeskWorkspace, WorkspaceHandlers>()(
  "draugh/cli/cli-context/DeskWorkspace",
) {}

type DeskServices = AssetStore | BoardStore | AuthStore | EventBus | CaptureService | WorkspaceStore | DeskWorkspace;
type DeskRuntime = ManagedRuntime.ManagedRuntime<DeskServices, InternalError>;

export const localCaller = (instance: string, kind: Caller["kind"], scopes: ReadonlyArray<Scope>): Caller => ({
  kind,
  instance: Schema.decodeSync(InstanceId)(instance),
  scopes: new Set(scopes),
});

export const CLI_CALLER = localCaller("local@cli", "human", SCOPES);
export const MCP_CALLER = localCaller("local@mcp", "agent", SCOPES);

export const originOf = (host: string, port: number): string =>
  `http://${host.includes(":") ? `[${host}]` : host}:${port}`;

export interface RuntimeCtx {
  readonly cli: ParsedCli;
  readonly env: DeskEnv;
  readonly io: CliIo;
  readonly runtime: DeskRuntime;
  readonly workspace: WorkspaceHandlers;
  readonly handlers: DeskApiHandlers;
  readonly held: { count: () => number };
}

export interface LocalCtx {
  readonly cli: ParsedCli;
  readonly env: DeskEnv;
  readonly io: CliIo;
}

export interface BoardCtx extends LocalCtx {
  readonly client: BoardClient;
  readonly boardId: BoardId;
}

export const printJson = (io: CliIo, value: unknown): number => {
  io.log(JSON.stringify(value, null, 2));
  return 0;
};

export const envValue = (io: CliIo, key: string): string | undefined => {
  const value = io.env[key]?.trim() ?? "";
  return value === "" ? undefined : value;
};

export const remoteBase = ({ cli, io }: Pick<LocalCtx, "cli" | "io">): string | undefined =>
  (cli.values.get("url") ?? envValue(io, "DRAUGH_URL"))?.replace(/\/+$/, "");

export const cliSetting = ({ cli, io }: Pick<LocalCtx, "cli" | "io">, flag: string, envKey: string): string | null =>
  cli.values.get(flag) ?? envValue(io, envKey) ?? null;

export const remoteUrl = (ctx: LocalCtx): string | null => cliSetting(ctx, "url", "DRAUGH_URL");

export type CliCommand = (ctx: LocalCtx) => Promise<number>;
export type CliCommands = ReadonlyArray<readonly [string, CliCommand]>;
