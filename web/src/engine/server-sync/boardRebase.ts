import { sameCanvasFrame, sameCard, sameCardMeta, sameFrame, sameInkShape, sameMark, sameNoteData, sameTargetRef } from "./boardEquality";
import { changedIncomingEdges, reuseBoard, type Canvas } from "./boardMerge";
import { isObj } from "../loose";
import { detachOrphanNotes } from "../notes";
import { resolveBindingsFrom } from "../snap";
import { CARD_EVENTS, FRAME_EVENTS, type DeskEvent } from "./deskEvents";
import type { Board, Card, Edge, Mark } from "../../types";

function lostIds(before: readonly { id: string }[], after: readonly { id: string }[]): boolean {
  if (before === after || before.length === 0) return false;
  if (before.length > after.length) return true;
  if (before.every((item, i) => item.id === after[i]?.id)) return false;
  const live = new Set(after.map(item => item.id));
  return before.some(item => !live.has(item.id));
}

const isNumber = (v: unknown): boolean => typeof v === "number";

/** Partial frame events must preserve the unspecified axes of each local undo step. */
function movesPartially(ev: DeskEvent, dragging?: ReadonlySet<string>): boolean {
  if (!FRAME_EVENTS.has(ev.type) && !CARD_EVENTS.has(ev.type)) return false;
  const card = ev.data.card ?? ev.data;
  if (!isObj(card)) return false;
  const frame = isObj(card.frame) ? card.frame : card;
  const fields = [frame.x, frame.y, frame.w, frame.h];
  return fields.some(isNumber) && (!fields.every(isNumber) || Boolean(dragging?.size));
}

// Detaching a note or arrow depends on where its target was just before removal.
// Reconcile older snapshots while that position is still available.
export function needsFullRebase(before: Board, after: Board, ev?: DeskEvent, dragging?: ReadonlySet<string>): boolean {
  if (ev && movesPartially(ev, dragging)) return true;
  const parts = ["cards", "ink", "frames", "edges", "primitives", "marks"] as const;
  return parts.some((part) => lostIds(before[part] ?? [], after[part] ?? []));
}

/**
 * Pure-data remote rebase index: tracks the latest history version at which remote updates touched
 * each entity id (bounded by current board size, never growing with event count or storing closures).
 */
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

function hasEpochAfter(map: ReadonlyMap<string, number>, version: number): boolean {
  for (const v of map.values()) if (v > version) return true;
  return false;
}

const touchedSince = (epochs: ReadonlyMap<string, number>, id: string, version: number): boolean =>
  (epochs.get(id) ?? 0) > version;

/** `epochs` with `ids` touched at `version`; the same map when there are none. */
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

/** Record an event or transient card addition after checking for removals with `needsFullRebase`. */
export function recordRemoteBoardDiff(
  remote: RemoteRebaseState,
  version: number,
  before: Board,
  after: Board,
  pendingNotes: ReadonlySet<string>,
): RemoteRebaseState {
  return recordBoardCoreDiff(remote, version, before, after, pendingNotes, [], { synced: before, server: after });
}

/** Record remote changes applied to `present` by a full server refresh without touching dormant snapshots. */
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
  // A refresh also confirms server notes that already match the present. Older
  // snapshots may still have different text, anchors or detachment positions.
  if (!server.marks.length) return diff;
  const markFull = new Map(diff.markFull);
  for (const mark of server.marks) if (!pendingNotes.has(mark.id)) markFull.set(mark.id, version);
  return { ...diff, markFull };
}

/** Swap in the reference's version of every changed item, dropping items it no longer has and adding new ones on top. */
function reconcileItems<T extends { readonly id: string }>(
  items: readonly T[],
  reference: readonly T[],
  changed: (id: string) => boolean,
  merge: (item: T, current: T) => T,
): readonly T[] {
  const refById = new Map(reference.map((item) => [item.id, item]));
  const kept = items.flatMap((item) => {
    if (!changed(item.id)) return [item];
    const current = refById.get(item.id);
    return current ? [merge(item, current)] : [];
  });
  const held = new Set(items.map((item) => item.id));
  const next = kept.concat(reference.filter((item) => changed(item.id) && !held.has(item.id)));
  return sameItems(items, next) ? items : next;
}

const sameItems = <T>(left: readonly T[], right: readonly T[]): boolean =>
  left.length === right.length && left.every((item, i) => item === right[i]);

function reconcileByEpoch<T extends { readonly id: string }>(
  items: readonly T[],
  reference: readonly T[],
  epochs: ReadonlyMap<string, number>,
  snapshotVersion: number,
): readonly T[] {
  if (!hasEpochAfter(epochs, snapshotVersion)) return items;
  return reconcileItems(items, reference, (id) => touchedSince(epochs, id, snapshotVersion), (_item, current) => current);
}

/** Take only the parts of `current` that remote updates touched; the rest stays as the snapshot had it. */
function reconcileCard(card: Card, current: Card, remote: RemoteRebaseState, snapshotVersion: number): Card {
  const base = touchedSince(remote.cardMeta, card.id, snapshotVersion) ? current : card;
  const frame = touchedSince(remote.cardFrame, card.id, snapshotVersion) ? current.frame : card.frame;
  const order = remote.cardOrderEpoch > snapshotVersion ? current.order : card.order;
  const candidate = frame === base.frame && order === base.order ? base : { ...base, frame, order };
  if (sameCard(card, candidate)) return card;
  return sameCard(current, candidate) ? current : candidate;
}

function reconcileCards(
  cards: readonly Card[],
  reference: readonly Card[],
  remote: RemoteRebaseState,
  snapshotVersion: number,
): readonly Card[] {
  const touched =
    remote.cardOrderEpoch > snapshotVersion ||
    [remote.cardAdded, remote.cardMeta, remote.cardFrame].some((epochs) => hasEpochAfter(epochs, snapshotVersion));
  if (!touched) return cards;
  const refById = new Map(reference.map((card) => [card.id, card]));
  const kept = cards.map((card) => {
    const current = refById.get(card.id);
    return current ? reconcileCard(card, current, remote, snapshotVersion) : card;
  });
  const held = new Set(cards.map((card) => card.id));
  const next = kept.concat(
    reference.filter((card) => !held.has(card.id) && touchedSince(remote.cardAdded, card.id, snapshotVersion)),
  );
  return sameItems(cards, next) ? cards : next;
}

function reconcileEdges(
  edges: readonly Edge[],
  reference: readonly Edge[],
  edgesTo: ReadonlyMap<string, number>,
  snapshotVersion: number,
): readonly Edge[] {
  if (!hasEpochAfter(edgesTo, snapshotVersion)) return edges;
  const changed = (edge: Edge) => touchedSince(edgesTo, edge.to, snapshotVersion);
  return [...edges.filter((edge) => !changed(edge)), ...reference.filter(changed)];
}

function reconcileMarks(
  marks: readonly Mark[],
  reference: readonly Mark[],
  { markFull, markMeta }: RemoteRebaseState,
  snapshotVersion: number,
): readonly Mark[] {
  if (!hasEpochAfter(markFull, snapshotVersion) && !hasEpochAfter(markMeta, snapshotVersion)) return marks;
  const full = (id: string) => touchedSince(markFull, id, snapshotVersion);
  const changed = (id: string) => full(id) || touchedSince(markMeta, id, snapshotVersion);
  return reconcileItems(marks, reference, changed, (mark, current) => {
    const candidate = full(mark.id) ? withFallbackKey(current, mark) : withLocalNote(current, mark);
    return sameMark(mark, candidate) ? mark : candidate;
  });
}

const withFallbackKey = (current: Mark, mark: Mark): Mark =>
  mark.clientKey && !current.clientKey ? { ...current, clientKey: mark.clientKey } : current;

const withLocalNote = (current: Mark, mark: Mark): Mark => ({
  ...current,
  ...(mark.clientKey ? { clientKey: mark.clientKey } : {}),
  ...(mark.note ? { note: mark.note, cardId: mark.cardId, targetRef: mark.targetRef } : {}),
});

/**
 * Bring one dormant undo/redo snapshot up to date with all remote changes since `snapshotVersion`,
 * preserving the snapshot's own local edits and settling orphan notes and arrow bindings once.
 */
export function reconcileBoard(
  snapshot: Board,
  snapshotVersion: number,
  reference: Board,
  remote: RemoteRebaseState,
): Board {
  const primitives = remote.primitivesEpoch > snapshotVersion ? reference.primitives : snapshot.primitives;
  const merged = reuseBoard(snapshot, {
    cards: reconcileCards(snapshot.cards, reference.cards, remote, snapshotVersion),
    frames: reconcileByEpoch(snapshot.frames, reference.frames, remote.frames, snapshotVersion),
    edges: reconcileEdges(snapshot.edges, reference.edges, remote.edgesTo, snapshotVersion),
    marks: reconcileMarks(snapshot.marks, reference.marks, remote, snapshotVersion),
    ink: reconcileByEpoch(snapshot.ink, reference.ink, remote.ink, snapshotVersion),
    ...(primitives !== undefined ? { primitives } : {}),
    seq: remote.seqEpoch > snapshotVersion ? Math.max(snapshot.seq, reference.seq) : snapshot.seq,
  });
  if (merged === snapshot) return snapshot;
  return resolveBindingsFrom(snapshot, detachOrphanNotes(snapshot, merged));
}
