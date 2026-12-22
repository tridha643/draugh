import { Duration, Effect, Stream } from "effect";
import type {
  AckMarkRequest,
  Caller,
  CreateMarkRequest,
  DeskEvent,
  ListMarksQuery,
  SubmitFeedbackRequest,
  UpdateMarkRequest,
} from "../domain/api.ts";
import {
  markAuthorKind,
  markFeedbackSeq,
  parseCardId,
  type BoardSummary,
  type LineRange,
  type MarkId,
  type MarkRecord,
  type MarkTarget,
  type MarkTargetRef,
} from "../domain/board.ts";
import type { Point, Bounds } from "../domain/geo.ts";
import { markDigest } from "../domain/events.ts";
import { MAX_MARK_TEXT } from "../domain/limits.ts";
import { sceneHasTarget } from "../domain/mark-targets.ts";
import { placeBeside, placementObstacles, refBounds } from "../domain/placement.ts";
import { NOTE_BOX } from "../domain/board-values.ts";
import { decodeIndexCursor, encodeIndexCursor } from "../domain/projection.ts";
import { markSummaryView, type MarkSummaryView, type SubmitFeedbackView } from "../domain/views.ts";
import { BadRequestError, ForbiddenError, NotFoundError } from "../ports/errors.ts";
import { CaptureService } from "../ports/capture.ts";
import { EventBus } from "../ports/events.ts";
import { BoardStore, readBoardMeta } from "../ports/board-store.ts";
import {
  commitAndPublish,
  drainUserFeedback,
  nowIso,
  requireHuman,
  requireScope,
  takeUserFeedback,
  undeliveredMarks,
} from "./feedback.ts";

const DEFAULT_MARK_LIMIT = 50;
const MAX_MARK_PAGE_CACHE_KEYS = 32;

type MarkQuery = typeof ListMarksQuery.Type;

interface CachedMarkPage {
  readonly items: ReadonlyArray<MarkSummaryView>;
  readonly nextSeq: number;
  readonly nextCursor?: string | null;
}

const markPageCache = new WeakMap<BoardSummary, Map<string, CachedMarkPage>>();

const markQueryKey = (query: MarkQuery, limit: number): string =>
  JSON.stringify([query.status ?? "open", query.cardId, query.authorKind, query.since ?? 0, limit]);

const matchesStatus = (mark: MarkRecord, query: MarkQuery): boolean => {
  const status = query.status ?? "open";
  return status === "all" || mark.status === status;
};

const matchesQuery = (mark: MarkRecord, query: MarkQuery, since: number): boolean =>
  matchesStatus(mark, query) &&
  (query.cardId === undefined || mark.target.cardId === query.cardId) &&
  (query.authorKind === undefined || markAuthorKind(mark) === query.authorKind) &&
  mark.seq > since;

const resolveMarkSince = (query: MarkQuery): Effect.Effect<number, BadRequestError> => {
  if (query.cursor === undefined || query.cursor === "") return Effect.succeed(query.since ?? 0);
  const decoded = decodeIndexCursor(query.cursor);
  if (decoded === null) {
    return Effect.fail(
      new BadRequestError({
        message: "invalid pagination cursor",
        issues: [{ path: "cursor", message: "invalid cursor token" }],
      }),
    );
  }
  return Effect.succeed(decoded);
};

const computeMarkPage = (board: BoardSummary, query: MarkQuery, since: number, limit: number): CachedMarkPage => {
  const matched = board.marks.filter((mark) => matchesQuery(mark, query, since)).toSorted((a, b) => a.seq - b.seq);
  const page = matched.slice(0, limit);
  const overflow = matched[limit];
  const nextSeq = overflow === undefined ? board.seq : overflow.seq - 1;
  return {
    items: page.map(markSummaryView),
    nextSeq,
    ...(query.cursor === undefined ? {} : { nextCursor: overflow === undefined ? null : encodeIndexCursor(nextSeq) }),
  };
};

const cachedMarkPage = (board: BoardSummary, query: MarkQuery, since: number, limit: number): CachedMarkPage => {
  const key = markQueryKey(query, limit);
  let byQuery = markPageCache.get(board);
  const cached = byQuery?.get(key);
  if (cached !== undefined) return cached;
  const result = computeMarkPage(board, query, since, limit);
  if (byQuery === undefined) {
    byQuery = new Map();
    markPageCache.set(board, byQuery);
  }
  if (byQuery.size !== MAX_MARK_PAGE_CACHE_KEYS) byQuery.set(key, result);
  return result;
};

/** `nextSeq` sits just below the first mark left off a truncated page (else the board seq), so `since=nextSeq` never skips one. */
export const listMarks = Effect.fn(function* (query: MarkQuery, caller: Caller) {
  yield* requireScope(caller, "read");
  const since = yield* resolveMarkSince(query);
  const store = yield* BoardStore;
  const board = yield* readBoardMeta(store);
  const limit = query.limit ?? DEFAULT_MARK_LIMIT;
  return query.cursor === undefined
    ? cachedMarkPage(board, query, since, limit)
    : computeMarkPage(board, query, since, limit);
});

/**
 * Undelivered human marks (the delivered-once `userFeedback[]` cursor) right away, else the first ones any later
 * board event brings within `waitSeconds`. Times out with `items: []`.
 */
export const waitForFeedback = Effect.fn(function* (waitSeconds: number, caller: Caller) {
  yield* requireScope(caller, "read");
  const store = yield* BoardStore;
  const bus = yield* EventBus;
  const start = yield* readBoardMeta(store);
  if ((yield* undeliveredMarks(start, caller)).length === 0) {
    yield* bus.subscribe(start.seq, null).pipe(
      Stream.mapEffect(() => readBoardMeta(store)),
      Stream.mapEffect((board) => undeliveredMarks(board, caller)),
      Stream.filter((marks) => marks.length !== 0),
      Stream.runHead,
      Effect.timeoutOption(Duration.seconds(waitSeconds)),
    );
  }
  // The timeout only ends the wait. Taking the marks moves the cursor, so it must never be cut short.
  const board = yield* readBoardMeta(store);
  return { items: yield* takeUserFeedback(board, caller), nextSeq: board.seq };
});

const requireMarkText = (text: string): Effect.Effect<void, BadRequestError> =>
  text.length <= MAX_MARK_TEXT
    ? Effect.void
    : Effect.fail(
        new BadRequestError({
          message: `Mark text is ${text.length} chars; the limit is ${MAX_MARK_TEXT}.`,
          issues: [{ path: "text", message: `at most ${MAX_MARK_TEXT} chars` }],
        }),
      );

/** A review `lineRange` runs forward: `end` is at or after `start`. */
const requireLineRange = (range: LineRange | undefined): Effect.Effect<void, BadRequestError> =>
  range === undefined || range.end >= range.start
    ? Effect.void
    : Effect.fail(
        new BadRequestError({
          message: `lineRange ends at line ${range.end}, before it starts at line ${range.start}.`,
          issues: [{ path: "lineRange.end", message: `must be at least ${range.start}` }],
        }),
      );

/** A `ref` must name an object on the board, and `cardId` must be its id for a `card` ref and `null` otherwise. */
const requireTargetRef = Effect.fn(function* ({ ref, cardId }: MarkTarget) {
  if (ref === undefined) return;
  const expected = ref.kind === "card" ? ref.id : null;
  if (cardId !== expected) {
    return yield* new BadRequestError({
      message: `target.cardId must be ${JSON.stringify(expected)} for a ${ref.kind} ref.`,
      issues: [{ path: "target.cardId", message: `expected ${JSON.stringify(expected)}` }],
    });
  }
  const store = yield* BoardStore;
  const board = yield* readBoardMeta(store);
  if (!sceneHasTarget(board, ref)) {
    return yield* new NotFoundError({ message: `${ref.kind} ${ref.id} not found on the board.` });
  }
  return board;
});

type CreateRequest = typeof CreateMarkRequest.Type;
type TargetInput = NonNullable<CreateRequest["target"]>;

/** Mark ink renders in the human's reserved crimson, so agents write notes and draw with `mutate_canvas`. */
const requireNoAgentInk = (req: CreateRequest, caller: Caller): Effect.Effect<void, ForbiddenError> =>
  caller.kind === "agent" && (req.strokes ?? []).length + (req.shapes ?? []).length > 0
    ? Effect.fail(
        new ForbiddenError({
          message: "Only humans draw mark strokes and shapes; agents post notes and draw with mutate_canvas.",
        }),
      )
    : Effect.void;

/** A `{ ref }` pin filled in with its object's `cardId` and current world bounds. */
const pinnedTarget = Effect.fn(function* (ref: MarkTargetRef, element: MarkTarget["element"]) {
  const store = yield* BoardStore;
  const board = yield* readBoardMeta(store);
  const box = refBounds(board, ref);
  if (box === null) return yield* new NotFoundError({ message: `${ref.kind} ${ref.id} not found on the board.` });
  const target: MarkTarget = {
    cardId: ref.kind === "card" ? parseCardId(ref.id) : null,
    ...box,
    ...(element === undefined ? {} : { element }),
    ref,
  };
  return { target, board };
});

/** The stored target: a full box as sent, a `{ ref }` pin filled in from the board, or the floor at `anchor`. */
const resolveTarget = Effect.fn(function* (target: TargetInput | undefined, anchor: Point | undefined) {
  if (target !== undefined && "cardId" in target) {
    return { target, board: yield* requireTargetRef(target) };
  }
  if (target !== undefined) return yield* pinnedTarget(target.ref, target.element);
  if (anchor === undefined) {
    return yield* new BadRequestError({
      message: "pass target (a {ref} pin or a full box) or anchor (a floor position)",
      issues: [{ path: "target", message: "target or anchor is required" }],
    });
  }
  const floor: MarkTarget = { cardId: null, ...anchor, w: 0, h: 0 };
  return { target: floor, board: undefined };
});

/** The note's world top-left: as sent, or beside its target clear of cards, shapes, and open notes. */
const resolveAnchor = Effect.fn(function* (target: MarkTarget, req: CreateRequest, board: BoardSummary | undefined) {
  if (req.anchor !== undefined) return req.anchor;
  const store = yield* BoardStore;
  const { box } = placeBeside(
    target,
    req.noteSize ?? NOTE_BOX,
    placementObstacles(board ?? (yield* readBoardMeta(store))),
  );
  const anchor: Point = { x: box.x, y: box.y };
  return anchor;
});

/** The target card's version: the one an element was picked at, else the current one. */
const cardRevOf = Effect.fn(function* ({ cardId, element }: MarkTarget, board?: BoardSummary) {
  if (cardId === null) return undefined;
  if (element?.view !== undefined) return element.view.rev;
  const { cards } = board ?? (yield* readBoardMeta(yield* BoardStore));
  return cards.find((card) => card.id === cardId)?.rev;
});

const markEvent = (saved: MarkRecord) => ({ seq: saved.seq, cardId: saved.target.cardId, markId: saved.id });

/** Applies `change` to the latest mark and publishes `type` when it changed something; `null` when the mark is unknown. */
const changeMark = Effect.fn(function* (
  id: MarkId,
  change: (latest: MarkRecord) => MarkRecord,
  type: DeskEvent["type"],
  caller: Caller,
) {
  const store = yield* BoardStore;
  const update = yield* commitAndPublish(store.updateMark, [id, change], type, caller, (result) =>
    result?.changed ? markEvent(result.mark) : null,
  );
  return update && markSummaryView(update.mark);
});

/** Humans post red-pen marks; `write` agents post cobalt sticky notes that never come back as `userFeedback[]`. */
export const createMark = Effect.fn(function* (req: CreateRequest, caller: Caller) {
  yield* requireScope(caller, "write");
  yield* requireNoAgentInk(req, caller);
  yield* requireMarkText(req.text);
  yield* requireLineRange(req.lineRange);
  const { target, board } = yield* resolveTarget(req.target, req.anchor);
  const anchor = yield* resolveAnchor(target, req, board);
  const store = yield* BoardStore;
  const createdAt = yield* nowIso;
  const cardRev = yield* cardRevOf(target, board);
  const saved = yield* commitAndPublish(
    store.createMark,
    [
      {
        ...req,
        author: caller.instance,
        authorKind: caller.kind,
        status: "open",
        target,
        ...(cardRev === undefined ? {} : { cardRev }),
        anchor,
        strokes: req.strokes ?? [],
        shapes: req.shapes ?? [],
        replies: [],
        createdAt,
        resolvedAt: null,
      },
    ],
    "mark.created",
    caller,
    ({ mark, replayed }) => (replayed ? null : markEvent(mark)),
  );
  return markSummaryView(saved.mark);
});

type MarkEdit = typeof UpdateMarkRequest.Type;

/**
 * `req` merged onto `mark`: omitted keys keep their value and `noteSize: null` drops a manual resize. Dropping
 * `feedbackSeq` delivers the edited mark again.
 */
const mergeMarkUpdate = (mark: MarkRecord, { noteSize, ...rest }: MarkEdit): MarkRecord => {
  const { noteSize: current, feedbackSeq: _feedbackSeq, ...base } = { ...mark, ...rest };
  const size = noteSize === undefined ? current : noteSize;
  return size == null ? base : { ...base, noteSize: size };
};

/** Note edits resend the target with a fresh box, so only another card or element counts as a new pin. */
const isRepin = (from: MarkTarget, to: MarkTarget): boolean =>
  from.cardId !== to.cardId ||
  from.element?.selector !== to.element?.selector ||
  from.element?.view?.rev !== to.element?.view?.rev;

/** `mark` stamped with its target card's version, or with none off a card. */
const withCardRev = ({ cardRev: _cardRev, ...mark }: MarkRecord, cardRev: number | undefined): MarkRecord =>
  cardRev === undefined ? mark : { ...mark, cardRev };

/** Humans edit and resolve any mark; an agent only the sticky notes it wrote itself. */
const requireEditor = (mark: MarkRecord, caller: Caller, action: string): Effect.Effect<void, ForbiddenError> =>
  caller.kind === "human" || (markAuthorKind(mark) === "agent" && mark.author === caller.instance)
    ? Effect.void
    : Effect.fail(
        new ForbiddenError({
          message: `Only humans may ${action} mark ${mark.id}; agents may ${action} only their own notes.`,
        }),
      );

/** Merges a sticky-note edit onto the stored mark; omitted keys keep their current value. */
export const updateMark = Effect.fn(function* (id: MarkId, req: MarkEdit, caller: Caller) {
  yield* requireScope(caller, "edit");
  if (req.text !== undefined) yield* requireMarkText(req.text);
  const store = yield* BoardStore;
  const mark = yield* store.getMark(id);
  if (mark === null) return null;
  yield* requireEditor(mark, caller, "edit");
  if (req.target !== undefined) yield* requireTargetRef(req.target);
  if (req.target === undefined || !isRepin(mark.target, req.target)) {
    return yield* changeMark(id, (latest) => mergeMarkUpdate(latest, req), "mark.updated", caller);
  }
  const cardRev = yield* cardRevOf(req.target);
  return yield* changeMark(id, (latest) => withCardRev(mergeMarkUpdate(latest, req), cardRev), "mark.updated", caller);
});

type AckRequest = typeof AckMarkRequest.Type;

/** A bare status ack that repeats the caller's latest status changes nothing; replies with a body or SHA always land. */
const isRepeatAck = (mark: MarkRecord, req: AckRequest, caller: Caller): boolean =>
  req.body === undefined &&
  req.commitSha === undefined &&
  mark.replies.findLast((reply) => reply.instance === caller.instance)?.status === req.status;

/** Records `seen_by` for the caller; agents never resolve, so the mark's own status is untouched. */
export const ackMark = Effect.fn(function* (id: MarkId, req: AckRequest, caller: Caller) {
  yield* requireScope(caller, "write");
  const reply = {
    instance: caller.instance,
    status: req.status,
    body: req.body ?? null,
    commitSha: req.commitSha ?? null,
    at: yield* nowIso,
  };
  const mark = yield* changeMark(
    id,
    (latest) =>
      isRepeatAck(latest, req, caller)
        ? latest
        : { ...latest, feedbackSeq: markFeedbackSeq(latest), replies: [...latest.replies, reply] },
    "mark.acked",
    caller,
  );
  return mark && { mark, userFeedback: yield* drainUserFeedback(caller) };
});

/** Humans resolve any mark; agents resolve only their own notes and ack human marks with `addressed`. */
export const resolveMark = Effect.fn(function* (id: MarkId, caller: Caller) {
  yield* requireScope(caller, "edit");
  const store = yield* BoardStore;
  const mark = yield* store.getMark(id);
  if (mark === null) return null;
  yield* requireEditor(mark, caller, "resolve");
  const resolvedAt = yield* nowIso;
  return yield* changeMark(
    id,
    (latest) => (latest.status === "resolved" ? latest : { ...latest, status: "resolved", resolvedAt }),
    "mark.resolved",
    caller,
  );
});

export const getCanvasShot = Effect.fn(function* (bounds: Bounds, caller: Caller) {
  yield* requireScope(caller, "read");
  const board = yield* (yield* BoardStore).snapshot();
  return yield* (yield* CaptureService).renderCanvas(board, bounds);
});

export const getMarkCropPng = Effect.fn(function* (id: MarkId) {
  const board = yield* (yield* BoardStore).snapshot();
  const mark = board.marks.find((item) => item.id === id);
  if (mark === undefined) return null;
  const capture = yield* CaptureService;
  return yield* capture.renderMarkCrop(mark, board);
});

const isSubmittableHumanMark = (mark: MarkRecord): boolean =>
  markAuthorKind(mark) === "human" && mark.status === "open";

const resolveSubmittedMarks = (
  marks: ReadonlyArray<MarkRecord>,
  ids: ReadonlyArray<MarkId> | undefined,
): Effect.Effect<ReadonlyArray<MarkRecord>, BadRequestError | NotFoundError> => {
  if (ids === undefined) {
    return Effect.succeed(
      marks
        .filter((m) => isSubmittableHumanMark(m) && (m.submittedAt ?? null) === null)
        .toSorted((a, b) => a.seq - b.seq),
    );
  }
  const byId = new Map(marks.map((mark) => [mark.id, mark]));
  const picked: MarkRecord[] = [];
  for (const id of new Set(ids)) {
    const mark = byId.get(id);
    if (mark === undefined) return Effect.fail(new NotFoundError({ message: `Mark ${id} not found.` }));
    if (!isSubmittableHumanMark(mark)) {
      return Effect.fail(
        new BadRequestError({
          message: `Mark ${id} cannot be submitted; only open human marks can be sent to an agent.`,
          issues: [{ path: "markIds", message: `mark ${id} is not an open human mark` }],
        }),
      );
    }
    picked.push(mark);
  }
  return Effect.succeed(picked);
};

const commonCardId = (marks: ReadonlyArray<MarkRecord>) => {
  const cards = new Set(marks.map((mark) => mark.target.cardId));
  return cards.size === 1 ? (marks[0]?.target.cardId ?? null) : null;
};

/**
 * Human-only explicit handoff: batches unsubmitted open human marks (or explicit `markIds`) and an optional cover
 * message into one `review.submitted` event so channels, SEP-3415, and routine webhooks fire once per review pass.
 */
export const submitFeedback = Effect.fn(function* (req: SubmitFeedbackRequest, caller: Caller) {
  yield* requireHuman(caller, "submit feedback");
  const store = yield* BoardStore;
  const board = yield* readBoardMeta(store);
  const selected = yield* resolveSubmittedMarks(board.marks, req.markIds);
  const trimmed = req.message?.trim();
  const message = trimmed === "" ? undefined : trimmed;
  const submittedAt = yield* nowIso;
  if (selected.length === 0 && message === undefined && req.idempotencyKey === undefined) {
    return { seq: board.seq, submittedAt, markIds: [], count: 0 } satisfies SubmitFeedbackView;
  }
  const receipt = yield* commitAndPublish(
    store.submitMarks,
    [selected.map((mark) => mark.id), submittedAt, caller.instance, req],
    "review.submitted",
    caller,
    ({ seq, markIds, replayed }) => {
      if (replayed) return null;
      const sent = selected.filter((mark) => markIds.includes(mark.id));
      return {
        seq,
        cardId: commonCardId(sent),
        markId: markIds[0] ?? null,
        markIds,
        marks: sent.map((mark) => ({
          ...markDigest(mark),
          id: mark.id,
          cardId: mark.target.cardId,
          author: mark.author,
        })),
        ...(message === undefined ? {} : { message }),
      };
    },
  );
  return {
    seq: receipt.seq,
    submittedAt: receipt.submittedAt,
    markIds: receipt.markIds,
    count: receipt.markIds.length,
  } satisfies SubmitFeedbackView;
});
