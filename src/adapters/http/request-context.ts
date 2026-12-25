import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Caller, DeskApiHandlers } from "../../domain/api.ts";
import type { Palette } from "../../domain/board.ts";
import type { PublicReadMode } from "../../domain/env.ts";
import type { CardDetailView } from "../../domain/views.ts";
import type { BoardId, WorkspaceHandlers } from "../../domain/workspace.ts";
import type { AuthHandlers } from "../../ports/auth.ts";
import type { OAuthConfig } from "../auth/oauth-client.ts";
import type { AgentConnections, HoldGate } from "./held-connections.ts";
import type { RenderTokenScope } from "./render-token.ts";
import type { ParsedUrl } from "./request-url.ts";
import type { ServerCaches } from "./server-caches.ts";

export interface DeskHttpServerOptions {
  readonly renderPdf?: (cards: ReadonlyArray<CardDetailView>, palette: Palette) => Promise<Uint8Array>;
  readonly relayDir?: string | undefined;
  readonly workspace: WorkspaceHandlers;
  readonly auth: AuthHandlers;
  readonly webDistDir?: string;
  readonly tailnetOnly: boolean;
  readonly sandboxOrigin: string;
  readonly heartbeatMs?: number;
  readonly publicRead?: PublicReadMode;
  // why: this hook must do its own cross-site checks for the credentials it accepts.
  readonly authenticate?: (req: IncomingMessage) => Promise<Caller | null>;
  readonly basePath?: string;
  readonly trustProxy?: boolean;
  readonly exeDev?: boolean;
  readonly proxyLogin?: boolean;
  readonly mcpUrl?: string | undefined;
  readonly oauth?: OAuthConfig | undefined;
  readonly sandbox?: Server;
  readonly allowedOrigins?: ReadonlyArray<string>;
  readonly signRenderToken?: (scope: RenderTokenScope) => string;
  readonly renderTokenTtlMs?: number;
  readonly now?: () => number;
}

export interface RequestCtx {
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

export interface AuthedCtx extends RequestCtx {
  readonly caller: Caller;
}

export type CallerCtx = Pick<RequestCtx, "req" | "opts">;

export type BaseCtx = Omit<RequestCtx, "params" | "handlers" | "boardId">;
