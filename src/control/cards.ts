import { Effect, Schema } from "effect";
import type {
  BoardSnapshotQuery,
  Caller,
  CardHistoryQuery,
  ForkCardRequest,
  PatchFrameRequest,
  PutCardRequest,
  ReadCardOpts,
  RevertCardRequest,
  SetPaletteRequest,
} from "../domain/api.ts";
import { isCommitSha } from "../domain/api.ts";
import {
  CardId,
  forkCardId,
  validateTreeEdgeAdditions,
  type CardRecord,
  type Edge,
  type Frame,
} from "../domain/board.ts";
import { MAX_CARD_BYTES } from "../domain/limits.ts";
import { autoCardOrigin, cardObstacles } from "../domain/placement.ts";
import { resolveFrame } from "../domain/sizing.ts";
import { boardListView, cardWriteView, mcpCardDetailView, type BoardListView } from "../domain/views.ts";
import { CaptureService } from "../ports/capture.ts";
import { BadRequestError, NotFoundError, PayloadTooLargeError } from "../ports/errors.ts";
import { GitBoardStore, type CommitCardInput } from "../ports/git-store.ts";
import { drainUserFeedback, publishEvent, requireHuman, requireScope } from "./feedback.ts";

const DEFAULT_HISTORY_LIMIT = 20;

const WELCOME_CARD_ID = Schema.decodeSync(CardId)("welcome");

/** Connection smoke card using the shared Sideshow semantic theme tokens. */
export const WELCOME_CARD_HTML = `<style>
  main { display: grid; gap: 12px; padding: 24px; margin: 0; max-width: 1120px; color: var(--color-text-primary); background: var(--color-background-secondary); border: 1px solid var(--color-border-tertiary); border-radius: var(--border-radius-md); }
  h1 { margin: 0; font-family: var(--font-sans); font-size: 20px; font-weight: 500; text-wrap: balance; }
  p { margin: 0; font-family: var(--font-sans); font-size: 14px; font-weight: 400; color: var(--color-text-secondary); text-wrap: pretty; }
</style>
<main>
  <h1>Draugh is connected</h1>
  <p>Your agent can write to this board. New red-pen marks arrive as userFeedback on your next write.</p>
</main>
`;

const sinceFilter = (view: BoardListView, since: number | undefined): BoardListView =>
  since === undefined
    ? view
    : {
        ...view,
        cards: view.cards.filter((card) => card.seq > since),
        openMarks: view.openMarks.filter((mark) => mark.seq > since),
      };

/** Card metadata, edges, and open marks; bodies stay out because `/s/:id` serves its own bytes. */
export const getBoardSnapshot = Effect.fn(function* (query: typeof BoardSnapshotQuery.Type, caller: Caller) {
  yield* requireScope(caller, "read");
  const store = yield* GitBoardStore;
  const board = yield* store.snapshot();
  return sinceFilter(boardListView(board), query.since);
});

export const readCard = Effect.fn(function* (id: CardId, opts: typeof ReadCardOpts.Type, caller: Caller) {
  yield* requireScope(caller, "read");
  const store = yield* GitBoardStore;
  const card = yield* store.getCard(id);
  return card === null ? null : mcpCardDetailView(card, opts);
});

const requireCardSize = (content: string): Effect.Effect<void, PayloadTooLargeError> => {
  const bytes = Buffer.byteLength(content);
  return bytes <= MAX_CARD_BYTES
    ? Effect.void
    : Effect.fail(
        new PayloadTooLargeError({
          message: `Card content is ${bytes} bytes; the limit is ${MAX_CARD_BYTES}. Split it across cards.`,
        }),
      );
};

/**
 * Publishes `type` for a card a commit returned, unless it is an Idempotency-Key replay: a replayed card keeps its
 * original `seq`, at or below the board's, and re-publishing it would rewind the event log.
 */
const publishCommitted = Effect.fn(function* (
  type: "card.written" | "card.reverted",
  card: CardRecord,
  seqBefore: number,
  caller: Caller,
) {
  if (card.seq > seqBefore) yield* publishEvent(type, caller, { seq: card.seq, cardId: card.id, markId: null });
});

/** Git commit → `card.written` (fresh writes only) → piggybacked feedback. */
const commitWritten = Effect.fn(function* (input: CommitCardInput, caller: Caller) {
  const store = yield* GitBoardStore;
  const { seq } = yield* store.snapshot();
  const card = yield* store.commitCard(input);
  yield* publishCommitted("card.written", card, seq, caller);
  return cardWriteView(card, yield* drainUserFeedback(caller));
});

const requireTreeEdges = Effect.fn(function* (id: CardId, edges: ReadonlyArray<Edge> | undefined) {
  if (edges === undefined) return;
  const store = yield* GitBoardStore;
  const board = yield* store.snapshot();
  const base = board.edges.filter((e) => e.to !== id);
  const violation = validateTreeEdgeAdditions(base, edges);
  if (violation !== null) {
    return yield* new BadRequestError({ message: violation.message, issues: [violation.issue] });
  }
});

/** `size` placed in `parentId`'s fan-out column, or at the end of the top row when it has no parent on the board. */
const autoFrame = Effect.fn(function* (parentId: CardId | undefined, size: Frame) {
  const board = yield* (yield* GitBoardStore).snapshot();
  const parent = board.cards.find((card) => card.id === parentId)?.frame ?? null;
  const origin = autoCardOrigin(cardObstacles(board), parent, size);
  return { ...size, ...origin };
});

/** Size check → tree-edge check → git commit → event → piggybacked feedback. PNG capture stays lazy (`getCardPng`). */
export const writeCard = Effect.fn(function* (id: CardId, req: typeof PutCardRequest.Type, caller: Caller) {
  yield* requireScope(caller, "write");
  yield* requireCardSize(req.content);
  yield* requireTreeEdges(id, req.edges);
  const store = yield* GitBoardStore;
  const current = yield* store.getCard(id);
  const frame = req.frame === undefined ? undefined : resolveFrame(req.kind, req.content, req.frame);
  const parentId = req.edges?.find((edge) => edge.to === id)?.from;
  const placement =
    req.frame === undefined && current === null
      ? yield* autoFrame(parentId, resolveFrame(req.kind, req.content, undefined))
      : undefined;
  return yield* commitWritten(
    {
      id,
      kind: req.kind,
      title: req.title ?? current?.title ?? id,
      content: req.content,
      baseVersion: req.baseVersion,
      frame,
      placement,
      edges: req.edges,
      kits: req.kits,
      meta: req.meta,
      message: req.commitMessage ?? `write ${id}`,
      author: caller.instance,
      idempotencyKey: req.idempotencyKey,
    },
    caller,
  );
});

/** A browser's settled content height: `board.json` only, no git commit; an event only when the height moved. */
const syncAutoFit = Effect.fn(function* (id: CardId, h: number | undefined, caller: Caller) {
  const store = yield* GitBoardStore;
  const synced = yield* store.syncAutoFitHeight(id, h);
  if (synced === null) return null;
  if (synced.changed) yield* publishEvent("card.placed", caller, { seq: synced.card.seq, cardId: id, markId: null });
  return cardWriteView(synced.card);
});

export const placeCard = Effect.fn(function* (id: CardId, req: PatchFrameRequest, caller: Caller) {
  yield* requireScope(caller, "write");
  const { reason, ...patch } = req;
  if (reason === "autofit") return yield* syncAutoFit(id, patch.h, caller);
  yield* requireTreeEdges(id, patch.edges);
  const store = yield* GitBoardStore;
  const card = yield* store.placeCard(id, patch, caller.instance);
  if (card === null) return null;
  yield* publishEvent("card.placed", caller, { seq: card.seq, cardId: id, markId: null });
  return cardWriteView(card, yield* drainUserFeedback(caller));
});

const requireForkContent = Effect.fn(function* (source: CardRecord, content: string | undefined) {
  if (content === undefined) return source.content;
  yield* requireCardSize(content);
  return content;
});

/** Copies a card (or uses `content`) beside its source, links `source -> fork`, and commits once. */
export const forkCard = Effect.fn(function* (req: typeof ForkCardRequest.Type, caller: Caller) {
  yield* requireScope(caller, "write");
  const store = yield* GitBoardStore;
  const source = yield* store.getCard(req.sourceId);
  if (source === null) return yield* new NotFoundError({ message: `card ${req.sourceId} not found` });
  const id = req.id ?? forkCardId(source.id, caller.instance, req.idempotencyKey);
  const content = yield* requireForkContent(source, req.content);
  return yield* commitWritten(
    {
      id,
      kind: source.kind,
      title: req.title ?? `${source.title} variant`,
      content,
      baseVersion: null,
      frame: req.frame,
      placement: req.frame === undefined ? yield* autoFrame(source.id, source.frame) : undefined,
      edges: [{ from: source.id, to: id }],
      kits: req.kits ?? source.kits,
      meta: req.meta ?? source.meta,
      message: req.commitMessage ?? `fork ${source.id} -> ${id}`,
      author: caller.instance,
      idempotencyKey: req.idempotencyKey,
    },
    caller,
  );
});

export const getCardHistory = Effect.fn(function* (id: CardId, query: typeof CardHistoryQuery.Type) {
  const store = yield* GitBoardStore;
  return yield* store.history(id, query.limit ?? DEFAULT_HISTORY_LIMIT);
});

/** `sha` arrives from a sandbox URL, so it is checked before it reaches git. */
export const getCardContentAt = Effect.fn(function* (id: CardId, sha: string) {
  if (!isCommitSha(sha)) return null;
  const store = yield* GitBoardStore;
  return yield* store.contentAt(id, sha);
});

export const revertCard = Effect.fn(function* (req: typeof RevertCardRequest.Type, caller: Caller) {
  yield* requireScope(caller, "write");
  const store = yield* GitBoardStore;
  const { seq } = yield* store.snapshot();
  const card = yield* store.revertCard({
    cardId: req.cardId,
    targetSha: req.targetSha,
    author: caller.instance,
    idempotencyKey: req.idempotencyKey,
  });
  if (card === null) {
    return yield* new NotFoundError({
      message: `Card ${req.cardId} has no revision ${req.targetSha}. Call card_history first.`,
    });
  }
  yield* publishCommitted("card.reverted", card, seq, caller);
  return cardWriteView(card, yield* drainUserFeedback(caller));
});

/** Human-only: drops the card and its lineage edges; unknown ids fail with `NotFoundError` (404). */
export const deleteCard = Effect.fn(function* (id: CardId, caller: Caller) {
  yield* requireHuman(caller, "delete cards");
  const store = yield* GitBoardStore;
  const { deleted, seq } = yield* store.deleteCard(id, caller.instance);
  if (!deleted) return yield* new NotFoundError({ message: `card ${id} not found` });
  yield* publishEvent("card.deleted", caller, { seq, cardId: id, markId: null });
  return { deleted, seq };
});

/** Connection check: creates the `welcome` card once, then reuses it on every later call. */
export const sendTestCard = Effect.fn(function* (caller: Caller) {
  yield* requireScope(caller, "write");
  const store = yield* GitBoardStore;
  const existing = yield* store.getCard(WELCOME_CARD_ID);
  if (existing !== null) return cardWriteView(existing, yield* drainUserFeedback(caller));
  return yield* commitWritten(
    {
      id: WELCOME_CARD_ID,
      kind: "html",
      title: "Welcome",
      content: WELCOME_CARD_HTML,
      baseVersion: null,
      frame: undefined,
      placement: yield* autoFrame(undefined, resolveFrame("html", WELCOME_CARD_HTML, undefined)),
      edges: undefined,
      message: "send test card",
      author: caller.instance,
      idempotencyKey: WELCOME_CARD_ID,
    },
    caller,
  );
});

export const setPalette = Effect.fn(function* (req: typeof SetPaletteRequest.Type, caller: Caller) {
  yield* requireHuman(caller, "change the palette");
  const store = yield* GitBoardStore;
  const seq = yield* store.setPalette(req.palette, caller.instance);
  yield* publishEvent("palette.changed", caller, { seq, cardId: null, markId: null });
  return { palette: req.palette, seq };
});

/** Lazy 2x PNG in the active palette; `UnavailableError` (503) when the Chromium pool is offline. */
export const getCardPng = Effect.fn(function* (id: CardId) {
  const store = yield* GitBoardStore;
  const card = yield* store.getCard(id);
  if (card === null) return null;
  const { palette } = yield* store.snapshot();
  const capture = yield* CaptureService;
  return yield* capture.renderCard(card, palette);
});
