import { Effect } from "effect";
import type { BatchCardsView, BoardSnapshotQuery, Caller, CardHistoryQuery, ReadCardOpts } from "../domain/api.ts";
import { markdownPage } from "../domain/markdown-edit.ts";
import { BadRequestError } from "../ports/errors.ts";
import { isCommitSha } from "../domain/identifiers.ts";
import { CardId } from "../domain/board-ids.ts";
import type { LayoutOptions } from "../domain/card-layout.ts";
import type { SnapshotView } from "../domain/snapshot-scale.ts";
import { boardListView, mcpCardDetailView, type BoardListView } from "../domain/views.ts";
import { CaptureService } from "../ports/capture.ts";
import { BoardStore, readBoardMeta } from "../ports/board-store.ts";
import { requireScope } from "./feedback.ts";
import { renderedCard } from "./instances.ts";

const DEFAULT_HISTORY_LIMIT = 20;

const sinceFilter = (view: BoardListView, since: number | undefined): BoardListView =>
  since === undefined
    ? view
    : {
        ...view,
        cards: view.cards.filter((card) => card.seq > since),
        openMarks: view.openMarks.filter((mark) => mark.seq > since),
      };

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

export const readMarkdownBlocks = Effect.fn(function* (id: CardId, start: number, caller: Caller) {
  const card = yield* readCard(id, { raw: true }, caller);
  if (card === null) return null;
  if (card.kind !== "md") return yield* new BadRequestError({ message: "Expected a Markdown card.", issues: [] });
  return markdownPage(card, start);
});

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

export const getCardHistory = Effect.fn(function* (id: CardId, query: typeof CardHistoryQuery.Type) {
  const store = yield* BoardStore;
  return yield* store.history(id, query.limit ?? DEFAULT_HISTORY_LIMIT);
});

export const getCardContentAt = Effect.fn(function* (id: CardId, sha: string) {
  if (!isCommitSha(sha)) return null;
  const store = yield* BoardStore;
  return yield* store.contentAt(id, sha);
});

const cardPngJob = Effect.fn(function* (id: CardId, view: SnapshotView) {
  const store = yield* BoardStore;
  const card = yield* store.getCard(id);
  if (card === null) return null;
  const palette = view.palette ?? (yield* readBoardMeta(store)).palette;
  const rendered = yield* renderedCard(card);
  return [{ ...rendered, frame: { ...card.frame, ...view.size } }, palette, view.scale] as const;
});

// why: everything the picture is drawn from, so an unchanged picture can be answered without Chromium.
export const getCardPngInputs = (id: CardId, view: SnapshotView) =>
  Effect.map(cardPngJob(id, view), (job) => job && JSON.stringify(job));

export const getCardPng = Effect.fn(function* (id: CardId, view: SnapshotView = {}) {
  const job = yield* cardPngJob(id, view);
  if (job === null) return null;
  return yield* (yield* CaptureService).renderCard(...job);
});

export const inspectCardLayout = Effect.fn(function* (id: CardId, options: LayoutOptions, caller: Caller) {
  yield* requireScope(caller, "read");
  const job = yield* cardPngJob(id, {});
  if (job === null) return null;
  const [card, palette] = job;
  const layout = yield* (yield* CaptureService).inspectLayout(card, palette, options);
  return { id, rev: card.rev, ...layout };
});
