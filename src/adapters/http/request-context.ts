import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Caller, DeskApiHandlers } from "../../domain/api.ts";
import type { PublicReadMode } from "../../domain/env.ts";
import type { BoardId, WorkspaceHandlers } from "../../domain/workspace.ts";
import type { AuthHandlers } from "../../ports/auth.ts";
import type { OAuthConfig } from "../auth/oauth.ts";
import type { AgentConnections, HoldGate } from "./held-connections.ts";
import type { RenderTokenScope } from "./render-token.ts";
import type { ParsedUrl } from "./request-url.ts";
import type { ServerCaches } from "./server-caches.ts";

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

export interface RequestCtx {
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

export interface AuthedCtx extends RequestCtx {
  readonly caller: Caller;
}

/** What caller resolution reads: the request and the server options. */
export type CallerCtx = Pick<RequestCtx, "req" | "opts">;

export type BaseCtx = Omit<RequestCtx, "params" | "handlers" | "boardId">;
