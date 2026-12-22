import { sameCard } from "./cardEquality";
import { sameMark } from "./markEquality";
import { reuseBoard } from "./boardReuse";
import { isObj } from "../loose";
import { detachOrphanNotes } from "../noteFollowing";
import { resolveBindingsFrom } from "../followBindings";
import { CARD_EVENTS, FRAME_EVENTS, type DeskEvent } from "./deskEvents";
import type { Board, Card, Edge, Mark } from "../../types";
import type { RemoteRebaseState } from "./remoteEpochs";

function lostIds(before: readonly { id: string }[], after: readonly { id: string }[]): boolean {
  if (before === after || before.length === 0) return false;
  if (before.length > after.length) return true;
  if (before.every((item, i) => item.id === after[i]?.id)) return false;
  const live = new Set(after.map(item => item.id));
  return before.some(item => !live.has(item.id));
}

const isNumber = (v: unknown): boolean => typeof v === "number";

function movesPartially(ev: DeskEvent, dragging?: ReadonlySet<string>): boolean {
  if (!FRAME_EVENTS.has(ev.type) && !CARD_EVENTS.has(ev.type)) return false;
  const card = ev.data.card ?? ev.data;
  if (!isObj(card)) return false;
  const frame = isObj(card.frame) ? card.frame : card;
  const fields = [frame.x, frame.y, frame.w, frame.h];
  return fields.some(isNumber) && (!fields.every(isNumber) || Boolean(dragging?.size));
}

export function needsFullRebase(before: Board, after: Board, ev?: DeskEvent, dragging?: ReadonlySet<string>): boolean {
  if (ev && movesPartially(ev, dragging)) return true;
  const parts = ["cards", "ink", "frames", "edges", "primitives", "marks"] as const;
  return parts.some((part) => lostIds(before[part] ?? [], after[part] ?? []));
}

function hasEpochAfter(map: ReadonlyMap<string, number>, version: number): boolean {
  for (const v of map.values()) if (v > version) return true;
  return false;
}

const touchedSince = (epochs: ReadonlyMap<string, number>, id: string, version: number): boolean =>
  (epochs.get(id) ?? 0) > version;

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
