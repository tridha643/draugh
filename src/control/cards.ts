import { Effect, Random, Schema } from "effect";
import { cardScope } from "../domain/permissions.ts";
import type {
  Caller,
  EditCardRequest,
  ForkCardRequest,
  PatchFrameRequest,
  PutCardRequest,
  RevertCardRequest,
  SetPaletteRequest,
} from "../domain/api.ts";
import { CardId } from "../domain/board-ids.ts";
import { forkCardId } from "../domain/card-meta.ts";
import type { CardRecord, CardSummary, Frame } from "../domain/board.ts";
import { editMarkdown } from "../domain/markdown-edit.ts";
import { cardMarkdown } from "../domain/markdown-export.ts";
import { DEFAULT_BOARD_ID } from "../domain/workspace.ts";
import { MAX_CARD_BYTES } from "../domain/limits.ts";
import { childOrigin, type Scene } from "../domain/placement.ts";
import { resolveFrame } from "../domain/sizing.ts";
import { cardWriteView } from "../domain/views.ts";
import { BadRequestError, ConflictError, NotFoundError, PayloadTooLargeError } from "../ports/errors.ts";
import { BoardStore, type CommitCardInput } from "../ports/board-store.ts";
import { drainUserFeedback, commitAndPublish, requireHuman, requireScope } from "./feedback.ts";

const WELCOME_CARD_ID = Schema.decodeSync(CardId)("welcome");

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

const cardSizeError = (content: string) => {
  const bytes = Buffer.byteLength(content);
  return bytes <= MAX_CARD_BYTES
    ? null
    : new PayloadTooLargeError({
        message: `Card content is ${bytes} bytes; the limit is ${MAX_CARD_BYTES}. Split it across cards.`,
      });
};

const cardEvent = (card: CardSummary | null) => card && { seq: card.seq, cardId: card.id, markId: null };

const commitWritten = Effect.fn(function* (input: CommitCardInput, caller: Caller) {
  const store = yield* BoardStore;
  const card = yield* commitAndPublish(store.commitCard, [input], "card.written", caller, cardEvent);
  return cardWriteView(card, yield* drainUserFeedback(caller));
});

const autoPlacement = (board: Scene, parentId: CardId | undefined, size: Frame): Frame => ({
  ...size,
  ...childOrigin(board, parentId, size),
});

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
    placement: (board) => autoPlacement(board, parentId, resolveFrame(req.kind, req.content, undefined)),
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
  yield* requireScope(caller, cardScope(req.baseVersion));
  const error = cardSizeError(req.content);
  if (error) return yield* error;
  return yield* commitWritten(writeInput(id, req, caller), caller);
});

function editedContent(source: CardRecord, edit: EditCardRequest["content"], copied: string | undefined) {
  if ("op" in edit) {
    if (source.kind !== "md") return { error: "Expected a Markdown card." };
    return editMarkdown(source.content, edit, copied);
  }
  const { oldText, newText } = edit;
  const start = source.content.indexOf(oldText);
  if (start < 0 || start !== source.content.lastIndexOf(oldText)) {
    return { error: "oldText must match exactly once. Include more context or read the card again." };
  }
  return { content: source.content.replace(oldText, () => newText) };
}

export const editCard = Effect.fn(function* (
  id: CardId,
  req: EditCardRequest,
  caller: Caller,
  boardId = DEFAULT_BOARD_ID,
) {
  yield* requireScope(caller, "edit");
  yield* requireScope(caller, "read");
  const store = yield* BoardStore;
  const copy = "cardId" in req.content ? yield* store.getCard(req.content.cardId) : null;
  const build = (source: CardRecord) => {
    if (source.baseVersion !== req.baseVersion) {
      return new ConflictError({ message: "stale baseVersion", currentBaseVersion: source.baseVersion });
    }
    if (source.kind !== req.kind) {
      return new BadRequestError({ message: "Send the full body to change card kind.", issues: [] });
    }
    const copied = copy ? cardMarkdown(copy, { liveUrl: `/s/${copy.id}?board=${boardId}` }).trimEnd() : undefined;
    const { content, error } = editedContent(source, req.content, copied);
    if (error !== undefined) return new BadRequestError({ message: error, issues: [] });
    return cardSizeError(content) ?? writeInput(id, { ...req, content }, caller);
  };
  const card = yield* commitAndPublish(
    store.deriveCard,
    [{ sourceId: id, ...req }, caller.instance, build],
    "card.written",
    caller,
    cardEvent,
  );
  return { view: cardWriteView(card, yield* drainUserFeedback(caller)), content: card.content };
});

const syncAutoFit = Effect.fn(function* (id: CardId, h: number | undefined, caller: Caller) {
  const store = yield* BoardStore;
  const synced = yield* commitAndPublish(store.syncAutoFitHeight, [id, h], "card.placed", caller, (s) =>
    s?.changed ? { seq: s.card.seq, cardId: id, markId: null } : null,
  );
  if (synced === null) return null;
  return cardWriteView(synced.card);
});

export const placeCard = Effect.fn(function* (id: CardId, req: PatchFrameRequest, caller: Caller) {
  yield* requireScope(caller, "edit");
  const { reason, ...patch } = req;
  if (reason === "autofit") return yield* syncAutoFit(id, patch.h, caller);
  const store = yield* BoardStore;
  const card = yield* commitAndPublish(store.placeCard, [id, patch, caller.instance], "card.placed", caller, cardEvent);
  if (card === null) return null;
  return cardWriteView(card, yield* drainUserFeedback(caller));
});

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
    placement: (board: Scene) => autoPlacement(board, sourceId, source.frame),
    edges: [{ from: sourceId, to: id }],
    kits: req.kits ?? source.kits,
    meta: req.meta ?? source.meta,
    message: req.commitMessage ?? `fork ${sourceId} -> ${id}`,
  });
  const store = yield* BoardStore;
  const card = yield* commitAndPublish(
    store.deriveCard,
    [req, caller.instance, build],
    "card.written",
    caller,
    cardEvent,
  );
  return cardWriteView(card, yield* drainUserFeedback(caller));
});

export const revertCard = Effect.fn(function* (req: typeof RevertCardRequest.Type, caller: Caller) {
  yield* requireScope(caller, "edit");
  const store = yield* BoardStore;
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
    cardEvent,
  );
  if (card === null) {
    return yield* new NotFoundError({
      message: `Card ${req.cardId} has no revision ${req.targetSha}. Call card_history first.`,
    });
  }
  return cardWriteView(card, yield* drainUserFeedback(caller));
});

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
        placement: (board) => autoPlacement(board, undefined, resolveFrame("html", WELCOME_CARD_HTML, undefined)),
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
