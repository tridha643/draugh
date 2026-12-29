import { type JsonSchema, Result, Schema } from "effect";
import { hasScope } from "../auth/grant.ts";
import type { ApiErrorCode, Caller, DeskApiHandlers } from "../../domain/api.ts";
import { GUIDE_REQUIRED } from "../../domain/house-style.ts";
import type { Scope } from "../../domain/board.ts";
import { BoardId, DEFAULT_BOARD_ID, type WorkspaceHandlers } from "../../domain/workspace.ts";
import { isDeskError, toApiErrorEnvelope, type DeskError } from "../../ports/errors.ts";
import { type ToolOutput, ToolError } from "./tool-output.ts";

interface ToolAnnotations {
  readonly title: string;
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly idempotentHint: boolean;
  readonly openWorldHint: boolean;
}

type ToolHints = Omit<ToolAnnotations, "title">;

export const READ_ONLY: ToolHints = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
export const LOCAL_UPDATE: ToolHints = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
export const LOCAL_CREATE: ToolHints = { ...LOCAL_UPDATE, idempotentHint: false };
export const OPEN_WORLD: ToolHints = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};
export const DESTRUCTIVE: ToolHints = { ...LOCAL_UPDATE, destructiveHint: true };

export interface McpCallContext {
  readonly acquireHold?: () => () => void;
  readonly signal?: AbortSignal;
}

export interface McpTool {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: JsonSchema.JsonSchema;
  readonly annotations: ToolAnnotations;
  readonly appOnly: boolean;
  readonly call: (
    rawArgs: unknown,
    workspace: WorkspaceHandlers,
    caller: Caller,
    callCtx?: McpCallContext,
  ) => Promise<ToolOutput>;
}

interface ToolSpec<A, R = A> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly hints: ToolHints;
  readonly scope: Scope | "write-or-edit";
  readonly input: Schema.Decoder<A>;
  readonly appOnly?: true;
  readonly recover?: Partial<Record<ApiErrorCode, string>>;
  readonly guard?: (rawArgs: unknown) => void;
  readonly run: (
    args: R,
    handlers: DeskApiHandlers,
    caller: Caller,
    workspace: WorkspaceHandlers,
    boardId: BoardId,
    callCtx?: McpCallContext,
  ) => Promise<ToolOutput>;
}

const DEFAULT_RECOVERY = {
  bad_request: "Fix the arguments named in issues[] and retry.",
  unauthorized: "The bearer token is missing or revoked; request access via /mcp/enroll.",
  forbidden: "This needs a scope you were not granted, or it is human-only. Ask the human.",
  not_found: "Call board_snapshot or list_marks to find valid ids.",
  conflict: "Call read_card for the current baseVersion, re-apply your change, and retry with a new idempotencyKey.",
  payload_too_large: "Card content is capped at 2 MiB; split it across several cards.",
  unavailable: "Draugh is busy; retry in a few seconds.",
  internal: "Retry once; if it fails again, tell the human.",
} satisfies Record<ApiErrorCode, string>;

export const describeDeskError = (err: DeskError, recover: Partial<Record<ApiErrorCode, string>>): string => {
  const { code, message, ...details } = toApiErrorEnvelope(err).error;
  if (message === GUIDE_REQUIRED) return message;
  const advice = recover[code] ?? DEFAULT_RECOVERY[code];
  const extra = Object.keys(details).length === 0 ? "" : ` ${JSON.stringify(details)}`;
  return `${code}: ${message}. ${advice}${extra}`;
};

const requireScope = (name: string, scope: ToolSpec<unknown>["scope"], caller: Caller): void => {
  if (hasScope(caller.scopes, scope)) return;
  throw new ToolError(
    `${name} needs the '${scope}' scope, which ${caller.instance} was not granted. Ask the human to approve a grant that includes '${scope}'.`,
  );
};

interface RoutedArgs<R> {
  readonly boardId: BoardId;
  readonly args: R;
}

const buildTool = <A, R>(spec: ToolSpec<A, R>, route: (decoded: A) => RoutedArgs<R>): McpTool => {
  const decode = Schema.decodeUnknownResult(spec.input);
  const recover = spec.recover ?? {};
  return {
    name: spec.name,
    title: spec.title,
    description: spec.description,
    inputSchema: Schema.toJsonSchemaDocument(spec.input, { onExcessProperty: "error" }).schema,
    annotations: { title: spec.title, ...spec.hints },
    appOnly: spec.appOnly ?? false,
    call: async (rawArgs, workspace, caller, callCtx) => {
      requireScope(spec.name, spec.scope, caller);
      spec.guard?.(rawArgs);
      const decoded = decode(rawArgs, { errors: "all", onExcessProperty: "error" });
      if (Result.isFailure(decoded)) {
        throw new ToolError(`Invalid arguments for ${spec.name}: ${decoded.failure.message}`);
      }
      const { boardId, args } = route(decoded.success);
      try {
        return await spec.run(args, await workspace.board(boardId), caller, workspace, boardId, callCtx);
      } catch (err) {
        throw isDeskError(err) ? new ToolError(describeDeskError(err, recover)) : err;
      }
    },
  };
};

export const defineTool = <A>(spec: ToolSpec<A>): McpTool =>
  buildTool(spec, (args) => ({ boardId: DEFAULT_BOARD_ID, args }));

export const defineBoardTool = <A extends { readonly boardId?: BoardId }>(
  spec: ToolSpec<A, Omit<A, "boardId">>,
): McpTool => buildTool(spec, ({ boardId = DEFAULT_BOARD_ID, ...args }) => ({ boardId, args }));

export const HUMAN_ONLY = { forbidden: "Agent tokens cannot do this; ask the human to do it in the Draugh UI." };
