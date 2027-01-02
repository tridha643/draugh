import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SubmitFeedbackRequest } from "../../../domain/api.ts";
import { HexRequest } from "../../../domain/hex.ts";
import { DEFAULT_BOARD_ID } from "../../../domain/workspace.ts";
import { BadRequestError, NotFoundError } from "../../../ports/errors.ts";
import { decodeRequestInput } from "../request-body.ts";
import type { AuthedCtx } from "../request-context.ts";
import { idempotencyFields, nonNegativeInt } from "../request-params.ts";
import { NO_STORE_HEADERS, sendJson } from "../responses.ts";
import { type AuthedRouteHandlers, jsonBodyRoute } from "../route-handlers.ts";

const relayStatus = ({ opts, boardId, handlers }: AuthedCtx, seq: number) => {
  if (opts.relayDir === undefined) return "saved";
  const generation = boardId === DEFAULT_BOARD_ID ? DEFAULT_BOARD_ID : (handlers.boardGeneration ?? null);
  try {
    using db = new DatabaseSync(resolve(opts.relayDir, "routes.sqlite"), { readOnly: true });
    const row = db
      .prepare(`SELECT coalesce(d.status, CASE WHEN r.cursor>=? THEN 'blocked' ELSE 'saved' END) AS status
      FROM routes r LEFT JOIN deliveries d ON r.binding=d.binding AND d.seq=?
      WHERE r.board=? AND r.generation=?`)
      .get(seq, seq, boardId, generation);
    return row === undefined ? "blocked" : row["status"];
  } catch {
    return "blocked";
  }
};

const feedbackStatus = async (ctx: AuthedCtx): Promise<void> => {
  const seq = nonNegativeInt(ctx.url.searchParams().get("seq"));
  if (!seq) throw new BadRequestError({ message: "expected positive review seq", issues: [] });
  const page = await ctx.handlers.replayEvents(seq - 1, ctx.caller, "reviews");
  const event = page.events[0];
  if (event?.seq !== seq || event.type !== "review.submitted") throw new NotFoundError({ message: "review not found" });
  sendJson(ctx.res, 200, { status: relayStatus(ctx, seq) }, NO_STORE_HEADERS);
};

export const feedbackRoutes = {
  "POST /v1/feedback/hex": jsonBodyRoute(200, HexRequest, (req, ctx) => {
    if (ctx.url.searchParams().get("board") !== ctx.boardId)
      throw new BadRequestError({ message: "expected an explicit Hex Board", issues: [] });
    return ctx.opts.workspace.submitHex(ctx.boardId, req, ctx.caller);
  }),
  "POST /v1/feedback/submit": jsonBodyRoute(200, SubmitFeedbackRequest, (req, ctx) =>
    ctx.handlers.submitFeedback(
      decodeRequestInput(SubmitFeedbackRequest, { ...req, ...idempotencyFields(ctx.req) }, "submit feedback"),
      ctx.caller,
    ),
  ),
  "GET /v1/feedback/status": feedbackStatus,
} satisfies AuthedRouteHandlers;
