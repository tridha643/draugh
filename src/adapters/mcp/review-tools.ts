import { Schema } from "effect";
import type { Caller } from "../../domain/api.ts";
import { channelNotice } from "../../domain/channel-notice.ts";
import { eventNameOf } from "../../domain/events.ts";
import { BoardId, type WorkspaceHandlers } from "../../domain/workspace.ts";
import { isDeskError, toApiErrorEnvelope } from "../../ports/errors.ts";
import { pollBoardEvents } from "./events.ts";
import { type Review, ReviewPage } from "./review-page.ts";
import { defineTool, READ_ONLY } from "./tool-definition.ts";
import { jsonResult } from "./tool-output.ts";

const noticeOf = (boardId: BoardId, review: Review): string => {
  const marks = (review.marks ?? []).map((mark) => ({ id: mark.id, cardId: mark.cardId, cardTitle: null, mark }));
  return channelNotice({ event: review, boardId, marks, current: review.markSource === "current" }).content;
};

const pageAfter = async (workspace: WorkspaceHandlers, caller: Caller, boardId: BoardId, seq: string | null) => {
  const params = { name: eventNameOf("review.submitted"), arguments: { boardId }, cursor: seq };
  return Schema.decodeUnknownSync(ReviewPage)(await pollBoardEvents(params, workspace, caller));
};

const reviewsAfter = async (workspace: WorkspaceHandlers, caller: Caller, boardId: BoardId, cursor: string | null) => {
  const [seq = null, generation] = cursor?.split("@") ?? [];
  const page = await pageAfter(workspace, caller, boardId, seq);
  const current = page.boardGeneration ?? "";
  // why: a board that was deleted and made again counts from the start.
  const { events, cursor: next } =
    seq !== null && generation !== current ? await pageAfter(workspace, caller, boardId, "0") : page;
  const reviews = events.filter(({ data }) => data.authorKind !== "agent").map(({ data }) => noticeOf(boardId, data));
  return { reviews, cursors: { [boardId]: `${next}@${current}` } };
};

const isMissing = (err: unknown): boolean => isDeskError(err) && toApiErrorEnvelope(err).error.code === "not_found";

export const pollReviewsTool = defineTool({
  name: "poll_reviews",
  title: "Poll reviews",
  description:
    "For the Draugh plugin, not the model. Returns reviews sent since each board's cursor, and the next cursors. A null cursor starts from now. A deleted board has no next cursor.",
  hints: READ_ONLY,
  scope: "read",
  appOnly: true,
  input: Schema.Struct({
    cursors: Schema.Record(BoardId, Schema.NullOr(Schema.String)).annotate({
      description: "Board ID to the cursor from the last call, or null.",
    }),
  }),
  run: async ({ cursors }, _h, caller, workspace) => {
    const pages = await Promise.all(
      Object.entries(cursors).map(([id, cursor]) =>
        reviewsAfter(workspace, caller, Schema.decodeSync(BoardId)(id), cursor).catch((err: unknown) => {
          if (isMissing(err)) return { reviews: [], cursors: {} };
          throw err;
        }),
      ),
    );
    return jsonResult({
      reviews: pages.flatMap((page) => page.reviews),
      cursors: Object.assign({}, ...pages.map((page) => page.cursors)),
    });
  },
});
