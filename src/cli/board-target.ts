import { createHash } from "node:crypto";
import { Predicate, Schema } from "effect";
import { ensureRemoteBoard, httpBoardClient, type HttpClientOptions } from "../adapters/http/client.ts";
import { localBoardClient } from "../control/client.ts";
import { DEFAULT_BOARD_ID, DEFAULT_PROJECT_ID, BoardId, type WorkspaceHandlers } from "../domain/workspace.ts";
import { parseSavedBoardId } from "../domain/saved-events.ts";
import { ConflictError } from "../ports/errors.ts";
import { usageError } from "./cli-args.ts";
import {
  type LocalCtx,
  cliSetting,
  envValue,
  MCP_CALLER,
  type BoardCtx,
  remoteUrl,
  CLI_CALLER,
} from "./cli-context.ts";
import { withRuntime } from "./desk-runtime.ts";

const pinnedBoard = (raw: string | null): BoardId | null => {
  if (raw === null) return null;
  const id = parseSavedBoardId(raw);
  if (id === null) throw usageError(`Not a valid board id: ${raw}`);
  return id;
};

export const httpOptions = (ctx: LocalCtx, url: string, board: BoardId | null): HttpClientOptions => ({
  url,
  token: cliSetting(ctx, "token", "DRAUGH_TOKEN"),
  board,
  fetchImpl: ctx.io.fetchImpl,
});

// why: only a stdio child knows its thread. The shared daemon process serves many.
export const boardTarget = (ctx: LocalCtx, backend: string | WorkspaceHandlers) => {
  const pinned = pinnedBoard(cliSetting(ctx, "board", "DRAUGH_BOARD"));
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

export const withBoard =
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
