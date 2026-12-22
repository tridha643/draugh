import { type BoardId, DEFAULT_BOARD_ID, parseBoardId } from "../../domain/workspace.ts";
import type { DeskHttpServerOptions, RequestCtx } from "./request-context.ts";
import { headerValue, orNotFound } from "./request-params.ts";

/** `?board=<id>` for every board but `main`, so existing URLs stay unchanged. */
export const boardQuery = (boardId: BoardId): string => (boardId === DEFAULT_BOARD_ID ? "" : `?board=${boardId}`);

export const activeRenderSigner = (opts: DeskHttpServerOptions): DeskHttpServerOptions["signRenderToken"] =>
  (opts.publicRead ?? "off") === "off" ? opts.signRenderToken : undefined;

/** `?board=<id>` wins over `X-Desk-Board`; neither means board `main`. An unknown board is a 404. */
export const boardScope = async (
  ctx: Pick<RequestCtx, "url" | "req" | "opts">,
): Promise<Pick<RequestCtx, "handlers" | "boardId">> => {
  const raw = ctx.url.searchParams().get("board") ?? headerValue(ctx.req, "x-desk-board");
  if (raw === null) return { handlers: ctx.opts.workspace.main, boardId: DEFAULT_BOARD_ID };
  const id = orNotFound(parseBoardId(raw), `board ${raw} not found`);
  return { handlers: await ctx.opts.workspace.board(id), boardId: id };
};
