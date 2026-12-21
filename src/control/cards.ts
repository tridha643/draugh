import { Effect, Random, Schema } from "effect";
import type {
  BatchCardsView,
  BoardSnapshotQuery,
  Caller,
  CardHistoryQuery,
  EditCardRequest,
  ForkCardRequest,
  PatchFrameRequest,
  PutCardRequest,
  ReadCardOpts,
  RevertCardRequest,
  SetPaletteRequest,
} from "../domain/api.ts";
import { isCommitSha } from "../domain/api.ts";
import { CardId, forkCardId, type CardRecord, type Frame } from "../domain/board.ts";
import { MAX_CARD_BYTES } from "../domain/limits.ts";
import { autoCardOrigin, cardObstacles, type Scene } from "../domain/placement.ts";
import { resolveFrame } from "../domain/sizing.ts";
import { boardListView, cardWriteView, mcpCardDetailView, type BoardListView } from "../domain/views.ts";
import { CaptureService } from "../ports/capture.ts";
import { BadRequestError, ConflictError, NotFoundError, PayloadTooLargeError } from "../ports/errors.ts";
import { BoardStore, readBoardMeta, type CommitCardInput } from "../ports/board-store.ts";
import { drainUserFeedback, commitAndPublish, requireHuman, requireScope } from "./feedback.ts";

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
  const store = yield* BoardStore;
  const board = yield* readBoardMeta(store);
  return sinceFilter(boardListView(board), query.since);
});

export const readCard = Effect.fn(function* (id: CardId, opts: typeof ReadCardOpts.Type, caller: Caller) {
  yield* requireScope(caller, "read");
  const store = yield* BoardStore;
  const card = yield* store.getCard(id);
  return card === null ? null : mcpCardDetailView(card, opts);
});

/** Reads multiple cards in a single board snapshot, preserving requested order (deduplicated) and reporting missing ids. */
export const readCards = Effect.fn(function* (
  ids: ReadonlyArray<CardId>,
  opts: typeof ReadCardOpts.Type,
  caller: Caller,
) {
  yield* requireScope(caller, "read");
  const store = yield* BoardStore;
  const cards = yield* store.getCards === undefined
    ? Effect.map(store.snapshot(), (board) => board.cards)
    : store.getCards(ids);
  const byId = new Map(cards.map((card) => [card.id, card]));
  const items: Array<ReturnType<typeof mcpCardDetailView>> = [];
  const missing: Array<CardId> = [];
  for (const id of new Set(ids)) {
    const card = byId.get(id);
    if (card === undefined) missing.push(id);
    else items.push(mcpCardDetailView(card, opts));
  }
  return { items, missing } satisfies BatchCardsView;
});

const cardSizeError = (content: string) => {
  const bytes = Buffer.byteLength(content);
  return bytes <= MAX_CARD_BYTES
    ? null
    : new PayloadTooLargeError({
        message: `Card content is ${bytes} bytes; the limit is ${MAX_CARD_BYTES}. Split it across cards.`,
      });
};

const freshCard = (before: number) => (card: CardRecord | null) =>
  card && card.seq > before ? { seq: card.seq, cardId: card.id, markId: null } : null;

/** Commit → `card.written` (fresh writes only) → piggybacked feedback. */
const commitWritten = Effect.fn(function* (input: CommitCardInput, caller: Caller) {
  const store = yield* BoardStore;
  const { seq } = yield* readBoardMeta(store);
  const card = yield* commitAndPublish(store.commitCard, [input], "card.written", caller, freshCard(seq));
  return cardWriteView(card, yield* drainUserFeedback(caller));
});

/** Puts `size` in `parentId`'s fan-out column, or at the end of the top row when it has no parent on the board. */
const autoPlacement =
  (parentId: CardId | undefined, size: Frame) =>
  (board: Scene): Frame => {
    const parent = board.cards.find((card) => card.id === parentId)?.frame ?? null;
    return { ...size, ...autoCardOrigin(cardObstacles(board), parent, size) };
  };

const writeInput = (
  id: CardId,
  req: typeof PutCardRequest.Type & { content: string },
  caller: Caller,
): CommitCardInput => {
  const frame = req.frame === undefined ? undefined : resolveFrame(req.kind, req.content, req.frame);
  const parentId = req.edges?.find((edge) => edge.to === id)?.from;
  return {
    id,
    kind: req.kind,
    title: req.title,
    content: req.content,
    baseVersion: req.baseVersion,
    frame,
    placement: autoPlacement(parentId, resolveFrame(req.kind, req.content, undefined)),
    edges: req.edges,
    kits: req.kits,
    meta: req.meta,
    message: req.commitMessage ?? `write ${id}`,
    author: caller.instance,
    idempotencyKey: req.idempotencyKey,
  };
};

export const writeCard = Effect.fn(function* (
  id: CardId,
  req: typeof PutCardRequest.Type & { content: string },
  caller: Caller,
) {
  yield* requireScope(caller, "write");
  const error = cardSizeError(req.content);
  if (error) return yield* error;
  return yield* commitWritten(writeInput(id, req, caller), caller);
});

/** Match under the board lock, after replay lookup. Count overlapping matches too. */
export const editCard = Effect.fn(function* (id: CardId, req: EditCardRequest, caller: Caller) {
  yield* requireScope(caller, "write");
  yield* requireScope(caller, "read");
  const build = (source: CardRecord) => {
    if (source.baseVersion !== req.baseVersion) {
      return new ConflictError({ message: "stale baseVersion", currentBaseVersion: source.baseVersion });
    }
    if (source.kind !== req.kind) {
      return new BadRequestError({ message: "Send the full body to change card kind.", issues: [] });
    }
    const { oldText, newText } = req.content;
    const start = source.content.indexOf(oldText);
    if (start < 0 || start !== source.content.lastIndexOf(oldText)) {
      return new BadRequestError({
        message: "oldText must match exactly once. Include more context or read the card again.",
        issues: [],
      });
    }
    const content = source.content.replace(oldText, () => newText);
    return cardSizeError(content) ?? writeInput(id, { ...req, content }, caller);
  };
  const store = yield* BoardStore;
  const { seq } = yield* readBoardMeta(store);
  const card = yield* commitAndPublish(
    store.deriveCard,
    [{ sourceId: id, ...req }, caller.instance, build],
    "card.written",
    caller,
    freshCard(seq),
  );
  return { view: cardWriteView(card, yield* drainUserFeedback(caller)), content: card.content };
});

/** A browser's settled content height: no Activity entry; an event only when the height moved. */
const syncAutoFit = Effect.fn(function* (id: CardId, h: number | undefined, caller: Caller) {
  const store = yield* BoardStore;
  const synced = yield* commitAndPublish(store.syncAutoFitHeight, [id, h], "card.placed", caller, (s) =>
    s?.changed ? { seq: s.card.seq, cardId: id, markId: null } : null,
  );
  if (synced === null) return null;
  return cardWriteView(synced.card);
});

export const placeCard = Effect.fn(function* (id: CardId, req: PatchFrameRequest, caller: Caller) {
  yield* requireScope(caller, "write");
  const { reason, ...patch } = req;
  if (reason === "autofit") return yield* syncAutoFit(id, patch.h, caller);
  const store = yield* BoardStore;
  const card = yield* commitAndPublish(
    store.placeCard,
    [id, patch, caller.instance],
    "card.placed",
    caller,
    (card) => card && { seq: card.seq, cardId: id, markId: null },
  );
  if (card === null) return null;
  return cardWriteView(card, yield* drainUserFeedback(caller));
});

/** Copies a card (or uses `content`) beside its source, links `source -> fork`, and commits once. */
export const forkCard = Effect.fn(function* (req: typeof ForkCardRequest.Type, caller: Caller) {
  yield* requireScope(caller, "write");
  if (req.content !== undefined) {
    const error = cardSizeError(req.content);
    if (error) return yield* error;
  }
  const { sourceId } = req;
  const id = req.id ?? forkCardId(sourceId, caller.instance, req.idempotencyKey);
  const build = (source: CardRecord) => ({
    id,
    kind: source.kind,
    title: req.title ?? `${source.title} variant`,
    content: req.content ?? source.content,
    baseVersion: null,
    frame: req.frame,
    placement: autoPlacement(sourceId, source.frame),
    edges: [{ from: sourceId, to: id }],
    kits: req.kits ?? source.kits,
    meta: req.meta ?? source.meta,
    message: req.commitMessage ?? `fork ${sourceId} -> ${id}`,
  });
  const store = yield* BoardStore;
  const { seq } = yield* readBoardMeta(store);
  const card = yield* commitAndPublish(
    store.deriveCard,
    [req, caller.instance, build],
    "card.written",
    caller,
    freshCard(seq),
  );
  return cardWriteView(card, yield* drainUserFeedback(caller));
});

export const getCardHistory = Effect.fn(function* (id: CardId, query: typeof CardHistoryQuery.Type) {
  const store = yield* BoardStore;
  return yield* store.history(id, query.limit ?? DEFAULT_HISTORY_LIMIT);
});

/** `sha` arrives from a sandbox URL, so it is checked before the revision lookup. */
export const getCardContentAt = Effect.fn(function* (id: CardId, sha: string) {
  if (!isCommitSha(sha)) return null;
  const store = yield* BoardStore;
  return yield* store.contentAt(id, sha);
});

export const revertCard = Effect.fn(function* (req: typeof RevertCardRequest.Type, caller: Caller) {
  yield* requireScope(caller, "write");
  const store = yield* BoardStore;
  const { seq } = yield* readBoardMeta(store);
  const card = yield* commitAndPublish(
    store.revertCard,
    [
      {
        cardId: req.cardId,
        targetSha: req.targetSha,
        author: caller.instance,
        idempotencyKey: req.idempotencyKey,
      },
    ],
    "card.reverted",
    caller,
    freshCard(seq),
  );
  if (card === null) {
    return yield* new NotFoundError({
      message: `Card ${req.cardId} has no revision ${req.targetSha}. Call card_history first.`,
    });
  }
  return cardWriteView(card, yield* drainUserFeedback(caller));
});

/** Human-only: drops the card and its lineage edges; unknown ids fail with `NotFoundError` (404). */
export const deleteCard = Effect.fn(function* (id: CardId, caller: Caller) {
  yield* requireHuman(caller, "delete cards");
  const store = yield* BoardStore;
  const { deleted, seq } = yield* commitAndPublish(
    store.deleteCard,
    [id, caller.instance],
    "card.deleted",
    caller,
    (r) => (r.deleted ? { seq: r.seq, cardId: id, markId: null } : null),
  );
  if (!deleted) return yield* new NotFoundError({ message: `card ${id} not found` });
  return { deleted, seq };
});

/** Connection check: returns the `welcome` card, or creates it. Looks again if another agent created it first. */
export const sendTestCard = Effect.fn(
  function* (caller: Caller) {
    yield* requireScope(caller, "write");
    const store = yield* BoardStore;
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
        placement: autoPlacement(undefined, resolveFrame("html", WELCOME_CARD_HTML, undefined)),
        edges: undefined,
        message: "send test card",
        author: caller.instance,
        idempotencyKey: `${WELCOME_CARD_ID}/${yield* Random.nextInt}`,
      },
      caller,
    );
  },
  Effect.retry({ while: (error) => error._tag === "ConflictError" }),
);

export const setPalette = Effect.fn(function* (req: typeof SetPaletteRequest.Type, caller: Caller) {
  yield* requireHuman(caller, "change the palette");
  const store = yield* BoardStore;
  const seq = yield* commitAndPublish(
    store.setPalette,
    [req.palette, caller.instance],
    "palette.changed",
    caller,
    (seq) => ({ seq, cardId: null, markId: null }),
  );
  return { palette: req.palette, seq };
});

/** Lazy 2x PNG in the active palette; `UnavailableError` (503) when the Chromium pool is offline. */
export const getCardPng = Effect.fn(function* (id: CardId) {
  const store = yield* BoardStore;
  const card = yield* store.getCard(id);
  if (card === null) return null;
  const { palette } = yield* readBoardMeta(store);
  const capture = yield* CaptureService;
  return yield* capture.renderCard(card, palette);
});
