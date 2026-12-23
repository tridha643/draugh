import { Predicate, Schema } from "effect";
import { AckMarkRequest, ListMarksQuery } from "../../domain/api.ts";
import { defineBoardTool, READ_ONLY, LOCAL_UPDATE } from "./tool-definition.ts";
import { OptionalBoardId, MarkIdArg } from "./tool-schemas.ts";
import { jsonResult, ToolError, requireFound, markNotFound } from "./tool-output.ts";

export const listMarksTool = defineBoardTool({
  name: "list_marks",
  title: "List marks",
  description:
    "List current marks and sticky notes, including drafts. Defaults to open marks by both humans and agents. Use authorKind='human' for human feedback and status='all' to include resolved marks. Start with cursor='' and pass nextCursor as cursor with the same board and filters until null. Use the final nextSeq as since for later changes.",
  hints: READ_ONLY,
  scope: "read",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    status: ListMarksQuery.fields.status.annotate({ description: "Which marks to return.", default: "open" }),
    cardId: ListMarksQuery.fields.cardId.annotate({ description: "Only marks targeting this card." }),
    since: ListMarksQuery.fields.since.annotate({ description: "Only marks changed after this board sequence." }),
    cursor: ListMarksQuery.fields.cursor.annotate({ description: "Empty string for page one, then nextCursor." }),
    limit: ListMarksQuery.fields.limit.annotate({
      description: "1 to 50. Without cursor, pages include all ties at the limit.",
      default: 50,
    }),
    authorKind: ListMarksQuery.fields.authorKind.annotate({
      description: "'human' for the human's red-pen marks only, 'agent' for agent sticky notes only; omit for both.",
    }),
  }),
  run: async (a, h, caller) => jsonResult(await h.listMarks(a, caller)),
});

const MAX_WAIT_SECONDS = 60;
const DEFAULT_WAIT_SECONDS = 30;

export const waitForFeedbackTool = defineBoardTool({
  name: "wait_for_feedback",
  title: "Wait for feedback",
  description:
    "Wait for unacknowledged open human marks, including drafts. This advances the same per-board, per-agent cursor as userFeedback[]. Set timeoutSec=0 to check immediately. For explicit Send to agent batches, use review.submitted events.",
  hints: { ...READ_ONLY, idempotentHint: false },
  scope: "read",
  input: Schema.Struct({
    boardId: OptionalBoardId,
    timeoutSec: Schema.optionalKey(
      Schema.Finite.pipe(Schema.check(Schema.isBetween({ minimum: 0, maximum: MAX_WAIT_SECONDS }))).annotate({
        description: "Wait up to 60 seconds. Use 0 for an immediate check.",
        default: DEFAULT_WAIT_SECONDS,
      }),
    ),
  }),
  run: async (a, h, caller, _workspace, _boardId, callCtx) => {
    const timeout = a.timeoutSec ?? DEFAULT_WAIT_SECONDS;
    const release = timeout !== 0 && callCtx?.acquireHold !== undefined ? callCtx.acquireHold() : () => undefined;
    try {
      return jsonResult(await h.waitForFeedback(timeout, caller, callCtx?.signal));
    } finally {
      release();
    }
  },
});

const RESOLVE_ATTEMPTS: ReadonlySet<string> = new Set(["resolve", "resolved"]);

const rejectResolve = (rawArgs: unknown): void => {
  const status = Predicate.hasProperty(rawArgs, "status") ? rawArgs.status : null;
  if (Predicate.isString(status) && RESOLVE_ATTEMPTS.has(status.toLowerCase())) {
    throw new ToolError("Only humans resolve marks; use status='addressed'.");
  }
};

export const ackMarkTool = defineBoardTool({
  name: "ack_mark",
  title: "Acknowledge mark",
  description:
    "Record seen, working or addressed on a human mark. Include an optional reply or commit SHA. Acknowledging leaves the mark open for the human to resolve. Returns the updated mark and userFeedback[].",
  hints: LOCAL_UPDATE,
  scope: "write",
  guard: rejectResolve,
  input: Schema.Struct({
    boardId: OptionalBoardId,
    id: MarkIdArg,
    status: AckMarkRequest.fields.status.annotate({
      description: "'seen' when read, 'working' during work, 'addressed' with the answer or verified change.",
    }),
    body: AckMarkRequest.fields.body.annotate({ description: "Short reply shown next to the mark." }),
    commitSha: AckMarkRequest.fields.commitSha.annotate({
      description: "Commit sha of the card revision that addresses the mark.",
    }),
  }),
  run: async (a, h, caller) => {
    const { id, ...req } = a;
    return jsonResult(requireFound(await h.ackMark(id, req, caller), markNotFound(id)));
  },
});
