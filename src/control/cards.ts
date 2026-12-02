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
import type { DesignLintIssue } from "../domain/api.ts";
import {
  CardId,
  cardExtensionForKind,
  forkCardId,
  validateTreeEdgeAdditions,
  type CardKind,
  type CardRecord,
  type Edge,
  type Frame,
} from "../domain/board.ts";
import { MAX_CARD_BYTES } from "../domain/limits.ts";
import { resolveFrame } from "../domain/sizing.ts";
import { boardListView, cardWriteView, mcpCardDetailView, type BoardListView } from "../domain/views.ts";
import { CaptureService } from "../ports/capture.ts";
import { BadRequestError, DesignLintFailedError, NotFoundError, PayloadTooLargeError } from "../ports/errors.ts";
import { GitBoardStore, type CommitCardInput } from "../ports/git-store.ts";
import { DesignLinter } from "../ports/linter.ts";
import { drainUserFeedback, publishEvent, requireHuman, requireScope } from "./feedback.ts";

const DEFAULT_HISTORY_LIMIT = 20;

const WELCOME_CARD_ID = Schema.decodeSync(CardId)("welcome");

/** Passes `ds:validate` with zero issues: tokens only, 4px rhythm, 3px corners, serif 400. */
export const WELCOME_CARD_HTML = `<!doctype html>
<style>
  main { display: grid; gap: 12px; padding: 24px; margin: 0; max-width: 1120px; color: var(--ink); background: var(--screen); border: 1px solid var(--rule); border-radius: 3px; }
  h1 { margin: 0; font-family: "Geist Serif", "Newsreader", serif; font-weight: 400; text-wrap: balance; }
  p { margin: 0; font-family: "Instrument Sans", system-ui, sans-serif; font-weight: 400; color: var(--soft); text-wrap: pretty; }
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

interface ContractTarget {
  readonly kind: CardKind;
  readonly content: string;
  /** The frame the card lands in. */
  readonly frame: Frame;
}

/**
 * Silent card contract for agent writes (`ds:validate` for HTML, length and Mermaid checks for Markdown and
 * diffs): errors go back to the agent as `422`, warnings ride on the write view. Human writes (snippets pasted
 * in the browser) and agent uploads with `skipDesignLint: true` (e.g. T3 Code `html_render` artifacts) skip
 * the linter so they are never blocked.
 */
const requireCardContract = Effect.fn(function* (
  id: CardId,
  target: ContractTarget,
  caller: Caller,
  skipDesignLint = false,
) {
  if (caller.kind !== "agent" || skipDesignLint) return [];
  const linter = yield* DesignLinter;
  const report = yield* linter.lint({
    kind: target.kind,
    source: target.content,
    fileName: `${id}.${cardExtensionForKind(target.kind)}`,
    frameW: target.frame.w,
    heightMode: target.frame.heightMode ?? "fixed",
  });
  if (report.errorCount === 0) return report.issues;
  return yield* new DesignLintFailedError({ report });
});

/** Git commit → `card.written` → piggybacked feedback and contract warnings. */
const commitWritten = Effect.fn(function* (
  input: CommitCardInput,
  caller: Caller,
  warnings: ReadonlyArray<DesignLintIssue> = [],
) {
  const store = yield* GitBoardStore;
  const card = yield* store.commitCard(input);
  yield* publishEvent("card.written", caller, { seq: card.seq, cardId: card.id, markId: null });
  return cardWriteView(card, yield* drainUserFeedback(caller), warnings);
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

/** Size check → silent contract → git commit → event → piggybacked feedback. PNG capture stays lazy (`getCardPng`). */
export const writeCard = Effect.fn(function* (id: CardId, req: typeof PutCardRequest.Type, caller: Caller) {
  yield* requireScope(caller, "write");
  yield* requireCardSize(req.content);
  yield* requireTreeEdges(id, req.edges);
  const store = yield* GitBoardStore;
  const current = yield* store.getCard(id);
  // An explicit frame resolves to a full kind-aware one; without one the store keeps the current frame or
  // places a new card at the same kind default the contract checks against.
  const frame = req.frame === undefined ? undefined : resolveFrame(req.kind, req.content, req.frame);
  const landing = frame ?? current?.frame ?? resolveFrame(req.kind, req.content, undefined);
  const warnings = yield* requireCardContract(
    id,
    { kind: req.kind, content: req.content, frame: landing },
    caller,
    req.skipDesignLint,
  );
  return yield* commitWritten(
    {
      id,
      kind: req.kind,
      title: req.title ?? current?.title ?? id,
      content: req.content,
      baseVersion: req.baseVersion,
      frame,
      edges: req.edges,
      message: req.commitMessage ?? `write ${id}`,
      author: caller.instance,
      idempotencyKey: req.idempotencyKey,
    },
    caller,
    warnings,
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

/** Fork gap: variants land this far right of their source. */
const FORK_GAP = 32;

const forkFrame = (source: CardRecord): Frame => ({
  ...source.frame,
  x: source.frame.x + source.frame.w + FORK_GAP,
});

/** Overridden agent HTML goes through the same silent lint as `write_card` unless `skipDesignLint` is set. */
const requireForkContent = Effect.fn(function* (
  id: CardId,
  source: CardRecord,
  content: string | undefined,
  caller: Caller,
  skipDesignLint = false,
) {
  if (content === undefined) return source.content;
  yield* requireCardSize(content);
  yield* requireCardContract(id, { kind: source.kind, content, frame: source.frame }, caller, skipDesignLint);
  return content;
});

/** Copies a card (or uses `content`) beside its source, links `source -> fork`, and commits once. */
export const forkCard = Effect.fn(function* (req: typeof ForkCardRequest.Type, caller: Caller) {
  yield* requireScope(caller, "write");
  const store = yield* GitBoardStore;
  const source = yield* store.getCard(req.sourceId);
  if (source === null) return yield* new NotFoundError({ message: `card ${req.sourceId} not found` });
  const id = req.id ?? forkCardId(source.id, caller.instance, req.idempotencyKey);
  const content = yield* requireForkContent(id, source, req.content, caller, req.skipDesignLint);
  return yield* commitWritten(
    {
      id,
      kind: source.kind,
      title: req.title ?? `${source.title} variant`,
      content,
      baseVersion: null,
      frame: req.frame ?? forkFrame(source),
      edges: [{ from: source.id, to: id }],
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

export const revertCard = Effect.fn(function* (req: typeof RevertCardRequest.Type, caller: Caller) {
  yield* requireScope(caller, "write");
  const store = yield* GitBoardStore;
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
  yield* publishEvent("card.reverted", caller, { seq: card.seq, cardId: card.id, markId: null });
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
