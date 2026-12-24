import { Schema } from "effect";
import type { Caller } from "../../domain/api.ts";
import { reviewNotice } from "../../domain/channel-notice.ts";
import { eventNameOf } from "../../domain/events.ts";
import { BoardId, type WorkspaceHandlers } from "../../domain/workspace.ts";
import { isDeskError, toApiErrorEnvelope } from "../../ports/errors.ts";
import { pollBoardEvents } from "./events.ts";
import { Review, ReviewPage } from "./review-page.ts";
import { defineBoardTool, defineTool, OPEN_WORLD, READ_ONLY } from "./tool-definition.ts";
import { jsonResult } from "./tool-output.ts";
import { OptionalBoardId } from "./tool-schemas.ts";

const NumberedReviewPage = Schema.Struct({
  ...ReviewPage.fields,
  events: Schema.Array(Schema.Struct({ data: Schema.Struct({ ...Review.fields, seq: Schema.Number }) })),
});

const pageAfter = async (workspace: WorkspaceHandlers, caller: Caller, boardId: BoardId, seq: string | null) => {
  const params = { name: eventNameOf("review.submitted"), arguments: { boardId }, cursor: seq };
  return Schema.decodeUnknownSync(NumberedReviewPage)(await pollBoardEvents(params, workspace, caller));
};

const reviewsAfter = async (workspace: WorkspaceHandlers, caller: Caller, boardId: BoardId, cursor: string | null) => {
  const [seq = null, generation] = cursor?.split("@") ?? [];
  // why: read before the page, so a thread that connects in between cannot hide a review it will not be sent.
  const deliveredSeq = await workspace.threadDeliveredSeq(boardId);
  const page = await pageAfter(workspace, caller, boardId, seq);
  const current = page.boardGeneration ?? "";
  // why: a board that was deleted and made again counts from the start.
  const { events, cursor: next } =
    seq !== null && generation !== current ? await pageAfter(workspace, caller, boardId, "0") : page;
  if (deliveredSeq !== null) {
    // why: the cursor waits before a review the thread has not received, so it is heard here if the thread is lost.
    const waiting = events.find(({ data }) => data.seq > deliveredSeq);
    return { reviews: [], cursors: { [boardId]: `${waiting ? waiting.data.seq - 1 : next}@${current}` } };
  }
  const reviews = events
    .filter(({ data }) => data.authorKind !== "agent")
    .map(({ data }) => reviewNotice(data, boardId, data.markSource === "current"));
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

const T3_HOOK_URL = /^https:\/\/relay\.t3\.codes\/v1\/hooks(\/[\w%-]+){3}$/;

export const connectThreadTool = defineBoardTool({
  name: "connect_thread",
  title: "Connect T3 Code thread",
  description:
    "In T3 Code, send this board's reviews to your thread, even while it sleeps. First call T3's schedule_task with bindToCurrentThread: true, prompt: '{{body.review}}' and schedule: {type: 'webhook', dedupe: {replayKey: '{{body.id}}'}}. Then pass its webhookUrl here. One T3 task can serve several boards. A board sends to one thread, so connecting takes over from the last one.",
  hints: OPEN_WORLD,
  scope: "write",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    webhookUrl: Schema.String.pipe(Schema.check(Schema.isPattern(T3_HOOK_URL))).annotate({
      description: "The webhookUrl from schedule_task, on relay.t3.codes. Keep it private.",
    }),
    disconnect: Schema.optionalKey(Schema.Boolean).annotate({ description: "True stops sending reviews there." }),
  }),
  run: async ({ webhookUrl, disconnect = false }, _h, caller, workspace, boardId, callCtx) => {
    // why: revoking an agent ends its calls, and a call still waiting for its Board must not connect afterwards.
    callCtx?.signal?.throwIfAborted();
    if (disconnect) await workspace.disconnectThread(boardId, webhookUrl, caller);
    else await workspace.connectThread(boardId, webhookUrl, caller);
    return jsonResult({ boardId, connected: !disconnect });
  },
});
