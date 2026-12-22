import { sameCanvasFrame, sameInkShape } from "./inkEquality";
import { sameCardMeta, sameFrame } from "./cardEquality";
import { sameNoteData, sameTargetRef } from "./markEquality";
import { changedIncomingEdges } from "./boardRefresh";
import type { Canvas } from "./canvasChanges";
import type { Board, Card, Mark } from "../../types";

export interface RemoteRebaseState {
  readonly cardAdded: ReadonlyMap<string, number>;
  readonly cardMeta: ReadonlyMap<string, number>;
  readonly cardFrame: ReadonlyMap<string, number>;
  readonly cardOrderEpoch: number;
  readonly edgesTo: ReadonlyMap<string, number>;
  readonly ink: ReadonlyMap<string, number>;
  readonly frames: ReadonlyMap<string, number>;
  readonly markFull: ReadonlyMap<string, number>;
  readonly markMeta: ReadonlyMap<string, number>;
  readonly primitivesEpoch: number;
  readonly seqEpoch: number;
}

const EMPTY_EPOCH_MAP: ReadonlyMap<string, number> = new Map();

export const EMPTY_REMOTE_REBASE: RemoteRebaseState = {
  cardAdded: EMPTY_EPOCH_MAP,
  cardMeta: EMPTY_EPOCH_MAP,
  cardFrame: EMPTY_EPOCH_MAP,
  cardOrderEpoch: 0,
  edgesTo: EMPTY_EPOCH_MAP,
  ink: EMPTY_EPOCH_MAP,
  frames: EMPTY_EPOCH_MAP,
  markFull: EMPTY_EPOCH_MAP,
  markMeta: EMPTY_EPOCH_MAP,
  primitivesEpoch: 0,
  seqEpoch: 0,
};

function touch(epochs: ReadonlyMap<string, number>, ids: readonly string[], version: number): ReadonlyMap<string, number> {
  if (ids.length === 0) return epochs;
  const next = new Map(epochs);
  for (const id of ids) next.set(id, version);
  return next;
}

function sameMarkLocalFields(left: Mark, right: Mark): boolean {
  return (
    left.cardId === right.cardId &&
    sameTargetRef(left.targetRef, right.targetRef) &&
    sameNoteData(left.note, right.note)
  );
}

function recordCollectionChanges<T extends { readonly id: string }>(
  base: readonly T[],
  incoming: readonly T[],
  equal: (left: T, right: T) => boolean,
  existing: ReadonlyMap<string, number>,
  version: number,
): ReadonlyMap<string, number> {
  if (base === incoming) return existing;
  const before = new Map(base.map((item) => [item.id, item]));
  const written = incoming.filter((item) => {
    const old = before.get(item.id);
    return !old || (old !== item && !equal(old, item));
  });
  for (const item of incoming) before.delete(item.id);
  return touch(existing, [...written.map((item) => item.id), ...before.keys()], version);
}

function recordCardChanges(
  remote: RemoteRebaseState,
  version: number,
  before: readonly Card[],
  after: readonly Card[],
): Pick<RemoteRebaseState, "cardAdded" | "cardMeta" | "cardFrame" | "cardOrderEpoch"> {
  if (before === after) return remote;
  const beforeById = new Map(before.map((card) => [card.id, card]));
  const pairs = after.map((card) => ({ card, prev: beforeById.get(card.id) })).filter(({ card, prev }) => card !== prev);
  const idsWhere = (changed: (prev: Card, card: Card) => boolean): string[] =>
    pairs.filter(({ card, prev }) => !prev || changed(prev, card)).map(({ card }) => card.id);
  return {
    cardAdded: touch(remote.cardAdded, idsWhere(() => false), version),
    cardMeta: touch(remote.cardMeta, idsWhere((prev, card) => !sameCardMeta(prev, card)), version),
    cardFrame: touch(remote.cardFrame, idsWhere((prev, card) => !sameFrame(prev.frame, card.frame)), version),
    cardOrderEpoch: pairs.some(({ card, prev }) => prev && prev.order !== card.order) ? version : remote.cardOrderEpoch,
  };
}

function recordMarkChanges(
  remote: RemoteRebaseState,
  version: number,
  before: readonly Mark[],
  after: readonly Mark[],
  pendingNotes: ReadonlySet<string>,
): Pick<RemoteRebaseState, "markFull" | "markMeta"> {
  if (before === after) return remote;
  const unseen = new Map(before.map((mark) => [mark.id, mark]));
  const full: string[] = [];
  const meta: string[] = [];
  for (const mark of after) {
    const prev = unseen.get(mark.id);
    unseen.delete(mark.id);
    if (prev === mark) continue;
    const keepsLocalFields = prev && (pendingNotes.has(mark.id) || sameMarkLocalFields(prev, mark));
    (keepsLocalFields ? meta : full).push(mark.id);
  }
  return {
    markFull: touch(remote.markFull, [...full, ...unseen.keys()], version),
    markMeta: touch(remote.markMeta, meta, version),
  };
}

function recordBoardCoreDiff(
  remote: RemoteRebaseState,
  version: number,
  before: Board,
  after: Board,
  pendingNotes: ReadonlySet<string>,
  changedEdgeTargets: readonly string[],
  canvasDiff: { readonly synced: Canvas; readonly server: Canvas },
): RemoteRebaseState {
  const { synced, server } = canvasDiff;
  const cards = recordCardChanges(remote, version, before.cards, after.cards);
  const marks = recordMarkChanges(remote, version, before.marks, after.marks, pendingNotes);
  const next: RemoteRebaseState = {
    cardAdded: cards.cardAdded,
    cardMeta: cards.cardMeta,
    cardFrame: cards.cardFrame,
    cardOrderEpoch: cards.cardOrderEpoch,
    edgesTo: touch(remote.edgesTo, changedEdgeTargets, version),
    ink: recordCollectionChanges(synced.ink, server.ink, sameInkShape, remote.ink, version),
    frames: recordCollectionChanges(synced.frames, server.frames, sameCanvasFrame, remote.frames, version),
    markFull: marks.markFull,
    markMeta: marks.markMeta,
    primitivesEpoch: before.primitives !== after.primitives ? version : remote.primitivesEpoch,
    seqEpoch: before.seq !== after.seq ? version : remote.seqEpoch,
  };
  const parts = Object.keys(next) as (keyof RemoteRebaseState)[];
  return parts.every((part) => next[part] === remote[part]) ? remote : next;
}

export function recordRemoteBoardDiff(
  remote: RemoteRebaseState,
  version: number,
  before: Board,
  after: Board,
  pendingNotes: ReadonlySet<string>,
): RemoteRebaseState {
  return recordBoardCoreDiff(remote, version, before, after, pendingNotes, [], { synced: before, server: after });
}

export function recordRemoteRefresh(
  remote: RemoteRebaseState,
  version: number,
  before: Board,
  synced: Canvas,
  server: Board,
  after: Board,
  keepCanvas: boolean,
  pendingNotes: ReadonlySet<string>,
): RemoteRebaseState {
  const edgeTargets = [...changedIncomingEdges(before, after).keys()];
  const canvasDiff = keepCanvas ? { synced: before, server: after } : { synced, server };
  const diff = recordBoardCoreDiff(remote, version, before, after, pendingNotes, edgeTargets, canvasDiff);
  if (!server.marks.length) return diff;
  const markFull = new Map(diff.markFull);
  for (const mark of server.marks) if (!pendingNotes.has(mark.id)) markFull.set(mark.id, version);
  return { ...diff, markFull };
}
