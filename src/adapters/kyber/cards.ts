import { baseVersionOf } from "../../domain/board-ids.ts";
import { resolveCardKits, resolveCardMeta, resolveCardTitle, resolveComponent } from "../../domain/card-meta.ts";
import { toggledEdges } from "../../domain/card-edges.ts";
import type { CardRecord } from "../../domain/board.ts";
import { edgeTargetId } from "../../domain/mark-targets.ts";
import { resolveFrame } from "../../domain/sizing.ts";
import { AUTOFIT_HYSTERESIS_PX, clampAutoHeight } from "../../domain/card-sizing.ts";
import type { BoardStoreShape, CommitCardInput, EdgeUpdate, MutationEvent } from "../../ports/board-store.ts";
import { BadRequestError, ConflictError, NotFoundError, type PayloadTooLargeError } from "../../ports/errors.ts";
import {
  contentAt,
  lockBoard,
  saveEvent,
  Refusal,
  isRefusal,
  type Mutate,
  type Mutation,
  type Replay,
} from "./history.ts";
import { cardSummary, versionedCard, writeVersionOf } from "./card-version.ts";
import { loadCard, loadCards, saveBody, type ReplayedCards, type StoredCard } from "./records.ts";
import { dropOrphanReservations } from "./reservations.ts";
import { deleteCardRow, readRevisionNumbers, readCardIdSet, readCardRow, upsertCardRow } from "./card-rows.ts";
import { deleteEdgeRow, deleteTouchingEdgeRows, readEdgeRows, upsertEdgeRow } from "./edge-rows.ts";
import { detachMarkTargets } from "./mark-rows.ts";
import { withReplay, withReplayedCards } from "./replay.ts";
import { readScene } from "./tables.ts";
import { prepareIncomingEdges, checkTree } from "./incoming-edges.ts";

const revisionFrame = async (m: Mutation, input: CommitCardInput, current?: StoredCard) => {
  const known = input.frame ?? current?.frame;
  if (known !== undefined) return known;
  if (input.placement === undefined) return resolveFrame(input.kind, input.content, undefined);
  return input.placement(await readScene(m.tx, m.key));
};

const createRevision = async (m: Mutation, input: CommitCardInput, current?: StoredCard): Promise<StoredCard> => {
  const { id, kind, content, author } = input;
  const kits = resolveCardKits(kind, input.kits, current?.kits);
  const meta = resolveCardMeta(kind, input.meta, current?.meta);
  const component = resolveComponent(kind, content);
  const nextRev = await readRevisionNumbers(m.tx, m.key, [id]);
  return versionedCard(current, {
    id,
    kind,
    title: resolveCardTitle(id, input.title, current?.title),
    seq: m.seq,
    author,
    baseVersion: baseVersionOf(content),
    rev: nextRev(id, current),
    updatedAt: new Date().toISOString(),
    frame: await revisionFrame(m, input, current),
    ...(kits === undefined ? {} : { kits }),
    ...(meta === undefined ? {} : { meta }),
    ...(component === undefined ? {} : { component }),
  });
};

const writeCard = async (
  m: Mutation,
  input: CommitCardInput,
  replay: Replay,
): Promise<CardRecord | Refusal<BadRequestError | ConflictError>> => {
  const { key, tx } = m;
  const current = (await readCardRow(tx, key, input.id)) ?? undefined;
  const currentBaseVersion = writeVersionOf(current);
  if (currentBaseVersion !== input.baseVersion) {
    return new Refusal(
      new ConflictError({
        message: input.baseVersion === null ? "card already exists" : "stale baseVersion",
        currentBaseVersion,
      }),
    );
  }
  const applyEdges = await prepareIncomingEdges(m, input.id, input.edges);
  if (isRefusal(applyEdges)) return applyEdges;
  const card = await createRevision(m, input, current);
  await saveBody(tx, key, card.baseVersion, input.content);
  await upsertCardRow(tx, key, card);
  await m.commit(
    { upsertCards: [card], ...(await applyEdges()) },
    input.message.replace(/\s+/g, " ").trim() || "update",
    input.author,
    { revision: { replay, card } },
  );
  return { ...cardSummary(card), content: input.content };
};

const writeCards = async (
  m: Mutation,
  inputs: ReadonlyArray<CommitCardInput>,
  replay: Replay,
  eventOf: MutationEvent<CardRecord>,
) => {
  const written: CardRecord[] = [];
  for (const input of inputs) {
    const step = await lockBoard(m.tx, m.key);
    const card = await writeCard(step, input, replay);
    if (isRefusal(card)) return card;
    await saveEvent(step, eventOf(card, step.seq));
    written.push(card);
  }
  return written;
};

export const cardWrites = (
  mutate: Mutate,
): Pick<
  BoardStoreShape,
  | "commitCard"
  | "deriveCard"
  | "deriveCards"
  | "revertCard"
  | "placeCard"
  | "syncAutoFitHeight"
  | "deleteCard"
  | "setEdge"
> => ({
  commitCard: (input, eventOf) =>
    mutate<CardRecord, BadRequestError | ConflictError>((m) => {
      const { author, idempotencyKey, placement: _placement, request, ...payload } = input;
      return withReplay(m, author, idempotencyKey, ["commit", request ?? payload], (replay) =>
        writeCard(m, input, replay),
      );
    }, eventOf),
  deriveCard: (request, author, build, eventOf) =>
    mutate<CardRecord, BadRequestError | ConflictError | NotFoundError | PayloadTooLargeError>((m) => {
      const { sourceId, idempotencyKey } = request;
      return withReplay(m, author, idempotencyKey, ["kind" in request ? "edit" : "fork", request], async (replay) => {
        const stored = await readCardRow(m.tx, m.key, sourceId);
        if (!stored) return new Refusal(new NotFoundError({ message: `card ${sourceId} not found` }));
        const input = build(await loadCard(m.tx, m.key, stored));
        if (input instanceof Error) return new Refusal(input);
        return writeCard(m, { ...input, author, idempotencyKey }, replay);
      });
    }, eventOf),
  deriveCards: (request, author, build, eventOf) =>
    mutate<ReadonlyArray<CardRecord>, BadRequestError | ConflictError | NotFoundError>((m) => {
      const { sourceId, idempotencyKey } = request;
      const load = (cards: ReplayedCards) => loadCards(m.tx, m.key, cards);
      return withReplayedCards(m, author, idempotencyKey, ["instances", request], load, async (replay) => {
        const stored = await readCardRow(m.tx, m.key, sourceId);
        if (!stored) return new Refusal(new NotFoundError({ message: `card ${sourceId} not found` }));
        const built = build(await loadCard(m.tx, m.key, stored), await readScene(m.tx, m.key));
        if (built instanceof Error) return new Refusal(built);
        const inputs = built.map((input) => ({ ...input, author, idempotencyKey }));
        return writeCards(m, inputs, replay, eventOf);
      });
    }),
  revertCard: ({ cardId, targetSha, author, idempotencyKey }, eventOf) =>
    mutate<CardRecord | null, BadRequestError | ConflictError>(
      (m) =>
        withReplay(m, author, idempotencyKey, ["revert", cardId, targetSha], async (replay) => {
          const current = await readCardRow(m.tx, m.key, cardId);
          if (!current) return null;
          const content = await contentAt(m.tx, m.key, current, targetSha);
          if (content === null) return null;
          return writeCard(
            m,
            {
              ...cardSummary(current),
              content,
              frame: undefined,
              edges: undefined,
              author,
              idempotencyKey,
              message: `revert ${cardId} to ${targetSha}`,
            },
            replay,
          );
        }),
      eventOf,
    ),
  placeCard: (id, patch, author, eventOf) =>
    mutate(async (m) => {
      const current = await readCardRow(m.tx, m.key, id);
      if (!current) return null;
      const { edges, ...framePatch } = patch;
      const applyEdges = await prepareIncomingEdges(m, id, edges);
      if (isRefusal(applyEdges)) return applyEdges;
      const lock =
        framePatch.h !== undefined && framePatch.heightMode === undefined ? { heightMode: "fixed" as const } : {};
      const card = { ...current, frame: { ...current.frame, ...framePatch, ...lock }, seq: m.seq, author };
      await upsertCardRow(m.tx, m.key, card);
      await m.commit({ upsertCards: [card], ...(await applyEdges()) }, `place ${id}`, author);
      return cardSummary(card);
    }, eventOf),
  syncAutoFitHeight: (id, height, eventOf) =>
    mutate(async ({ seq, tx, key }) => {
      const current = await readCardRow(tx, key, id);
      if (!current) return null;
      const h = height === undefined ? current.frame.h : clampAutoHeight(current.kind, height);
      const changed = current.frame.heightMode === "auto" && Math.abs(h - current.frame.h) >= AUTOFIT_HYSTERESIS_PX;
      const next = changed ? { ...current, frame: { ...current.frame, h }, seq } : current;
      if (changed) {
        await upsertCardRow(tx, key, next);
        await tx`update draugh_boards set seq=${seq},
            uncommitted_cards=array_append(array_remove(uncommitted_cards, ${id}), ${id}) where board=${key}`;
      }
      return { card: cardSummary(next), changed };
    }, eventOf),
  deleteCard: (id, author, eventOf) =>
    mutate(async ({ currentSeq, seq, tx, key, commit }) => {
      const current = await readCardRow(tx, key, id);
      if (!current) return { deleted: false, seq: currentSeq };
      await deleteCardRow(tx, key, id);
      await dropOrphanReservations(tx, key);
      const edgeTargets = await deleteTouchingEdgeRows(tx, key, id);
      const freed = await detachMarkTargets(tx, key, seq, [{ kind: "card", id }, ...edgeTargets]);
      await commit({ deleteCardIds: [id], ...freed }, `delete ${id}`, author);
      return { deleted: true, seq };
    }, eventOf),
  setEdge: (edge, connect, author, eventOf) =>
    mutate<EdgeUpdate, BadRequestError | NotFoundError>(async ({ commit, currentSeq, seq, tx, key }) => {
      const present = await readCardIdSet(tx, key, [edge.from, edge.to]);
      const missing = [edge.from, edge.to].find((id) => !present.has(id));
      if (missing) return new Refusal(new NotFoundError({ message: `card ${missing} not found` }));
      const existingRows = await readEdgeRows(tx, key);
      const existing = existingRows.map((r) => r.edge);
      const broken = connect && checkTree(existing, [edge]);
      if (broken) return broken;
      const edges = toggledEdges(existing, edge, connect);
      if (!edges) return { edges: existing, seq: currentSeq, changed: false };
      if (connect) {
        const saved = edges.find((e) => e.from === edge.from && e.to === edge.to);
        if (!saved) throw new Error("Missing toggled edge");
        await upsertEdgeRow(tx, key, saved, existingRows);
        await commit({ upsertEdge: saved }, `connect ${edge.from} -> ${edge.to}`, author);
      } else {
        await deleteEdgeRow(tx, key, edge.from, edge.to);
        const freed = await detachMarkTargets(tx, key, seq, [{ kind: "edge", id: edgeTargetId(edge) }]);
        await commit(
          { removeEdge: { from: edge.from, to: edge.to }, ...freed },
          `disconnect ${edge.from} -> ${edge.to}`,
          author,
        );
      }
      return { edges, seq, changed: true };
    }, eventOf),
});
